import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ensureDataDir, type Data } from "./db.js";
import { findBinary, readPlistVersion } from "./nativeCodex.js";

const UUID_RE = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i;
const CANCEL_REGISTRY_NAME = "antigravity_cancel.json";

export function findAntigravityApp(): { path: string | null; version: string } {
  for (const candidate of [
    "/Applications/Antigravity.app",
    join(homedir(), "Applications/Antigravity.app"),
  ]) {
    if (existsSync(candidate)) {
      return { path: candidate, version: readPlistVersion(candidate) };
    }
  }
  return { path: null, version: "" };
}

export function resolveAgentApi(): string | null {
  return findBinary("agentapi", [join(homedir(), ".gemini/antigravity/bin")]);
}

export function transcriptPath(conversationId: string): string {
  return join(
    homedir(),
    ".gemini/antigravity/brain",
    conversationId.trim(),
    ".system_generated/logs/transcript.jsonl",
  );
}

export function setCancelMarker(
  dataDir: string,
  conversationId: string,
  runId: string,
  reason = "Relay 已终止本轮任务",
  promptText = "",
): void {
  ensureDataDir(dataDir);
  const path = join(dataDir, CANCEL_REGISTRY_NAME);
  let registry: { cancelled: Record<string, unknown> } = { cancelled: {} };
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as {
        cancelled?: Record<string, unknown>;
      };
      if (parsed.cancelled && typeof parsed.cancelled === "object") {
        registry = { cancelled: parsed.cancelled };
      }
    } catch {
      /* reset corrupt file */
    }
  }
  registry.cancelled[conversationId.trim().toLowerCase()] = {
    runId,
    reason,
    prompt: promptText.trim(),
    updatedAt: Date.now() / 1000,
  };
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(registry, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export function clearCancelMarker(
  dataDir: string,
  conversationId: string,
  runId = "",
): void {
  const path = join(dataDir, CANCEL_REGISTRY_NAME);
  if (!existsSync(path)) return;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      cancelled?: Record<string, Data>;
    };
    const key = conversationId.trim().toLowerCase();
    const entry = parsed.cancelled?.[key];
    if (!entry) return;
    if (runId && entry.runId !== runId) return;
    delete parsed.cancelled![key];
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(parsed, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    /* ignore */
  }
}

export function inspectAntigravityDesktop(): Data {
  const { path: appPath, version: appVersion } = findAntigravityApp();
  const agentapi = resolveAgentApi();
  const lsAddress = Boolean((process.env.ANTIGRAVITY_LS_ADDRESS ?? "").trim());
  const diagnostics: Data = {
    appInstalled: appPath !== null,
    appPath: appPath ?? "",
    appVersion,
    appRunning: lsAddress,
    socketState: agentapi && lsAddress ? "present" : "missing",
    handshakeOk: Boolean(agentapi && lsAddress),
    agentapiFound: Boolean(agentapi),
    agentapiPath: agentapi ?? "",
    lsAddressPresent: lsAddress,
  };
  if (!appPath && !agentapi) {
    return {
      status: "unavailable",
      detail: "未检测到 Antigravity.app 或 agentapi",
      endpoint: "/Applications/Antigravity.app",
      diagnostics,
    };
  }
  const label = appVersion ? `Antigravity ${appVersion}` : "Antigravity.app";
  if (!agentapi) {
    return {
      status: "unavailable",
      detail: `${label} 已安装，未找到 agentapi`,
      endpoint: appPath ?? "/Applications/Antigravity.app",
      diagnostics,
    };
  }
  if (!lsAddress) {
    return {
      status: "needs_login",
      detail: `${label} · 需在 Sidecar 环境中提供 ANTIGRAVITY_LS_ADDRESS`,
      endpoint: appPath ?? agentapi,
      diagnostics,
    };
  }
  return {
    status: "available",
    detail: `${label} · Sidecar agentapi 就绪`,
    endpoint: appPath ?? agentapi,
    diagnostics,
  };
}

function runAgentApi(
  agentapi: string,
  args: string[],
  timeoutMs = 40000,
): { ok: boolean; stdout: string; error: string } {
  const res = spawnSync(agentapi, args, {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: timeoutMs,
  });
  if (res.error) {
    return { ok: false, stdout: "", error: res.error.message };
  }
  if (res.status !== 0) {
    return {
      ok: false,
      stdout: res.stdout ?? "",
      error: (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(-500),
    };
  }
  return { ok: true, stdout: res.stdout ?? "", error: "" };
}

export function bindConversation(
  conversationId: string,
  workspacePath = "",
): Data {
  const match = UUID_RE.exec(conversationId.trim());
  if (!match || match[0].toLowerCase() !== conversationId.trim().toLowerCase()) {
    throw new Error("Antigravity 会话 ID 格式无效（需为 UUID）");
  }
  const sid = match[0].toLowerCase();
  const agentapi = resolveAgentApi();
  if (!agentapi) throw new Error("未找到 agentapi 可执行文件");
  if (!(process.env.ANTIGRAVITY_LS_ADDRESS ?? "").trim()) {
    throw new Error("缺少 ANTIGRAVITY_LS_ADDRESS");
  }
  const api = runAgentApi(agentapi, ["get-conversation-metadata", sid]);
  if (!api.ok) throw new Error(`无法读取会话元数据：${api.error}`);
  const parsed = JSON.parse(api.stdout) as {
    response?: {
      conversationMetadata?: {
        metadata?: { rootConversationId?: string; workspaceUris?: string[] };
      };
    };
  };
  const meta = parsed.response?.conversationMetadata?.metadata;
  if (!meta) throw new Error("会话元数据格式异常");
  if (String(meta.rootConversationId ?? "").toLowerCase() !== sid) {
    throw new Error("会话 ID 不匹配");
  }
  const workspaceUris = Array.isArray(meta.workspaceUris)
    ? meta.workspaceUris.map(String)
    : [];
  if (workspacePath.trim()) {
    const uri = pathToFileURL(resolve(workspacePath.trim())).href;
    if (workspaceUris.length > 0 && !workspaceUris.includes(uri)) {
      throw new Error(`会话所属项目与当前群聊目录不一致（会话：${workspaceUris[0]}）`);
    }
  }
  return {
    conversationId: sid,
    workspaceUris,
    transcriptPath: transcriptPath(sid),
  };
}

export function readTranscriptSteps(path: string, startLine = 0): Data[] {
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, "utf8");
  const lines = raw.split(/\r?\n/);
  if (raw && !raw.endsWith("\n")) lines.pop();
  const out: Data[] = [];
  for (const line of lines.slice(startLine)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as unknown;
      if (obj && typeof obj === "object") out.push(obj as Data);
    } catch {
      /* skip invalid */
    }
  }
  return out;
}

export function countCompleteLines(path: string): number {
  if (!existsSync(path)) return 0;
  const raw = readFileSync(path, "utf8");
  const lines = raw.split(/\r?\n/);
  if (raw && !raw.endsWith("\n")) lines.pop();
  return lines.filter(Boolean).length;
}

export async function runAntigravityDesktopTurn(opts: {
  dataDir: string;
  runId: string;
  conversationId: string;
  workspacePath: string;
  title: string;
  prompt: string;
  signal: AbortSignal;
  onConversationCreated?: (sid: string) => void;
  timeoutMs?: number;
}): Promise<{ ok: boolean; reply: string; error: string; conversationId: string }> {
  const agentapi = resolveAgentApi();
  if (!agentapi) {
    return { ok: false, reply: "", error: "未找到 agentapi", conversationId: opts.conversationId };
  }
  if (!(process.env.ANTIGRAVITY_LS_ADDRESS ?? "").trim()) {
    return {
      ok: false,
      reply: "",
      error: "缺少 ANTIGRAVITY_LS_ADDRESS（请在 Sidecar 环境中运行）",
      conversationId: opts.conversationId,
    };
  }
  let sid = opts.conversationId.trim();
  let startLine = 0;
  if (sid) {
    try {
      const bound = bindConversation(sid, opts.workspacePath);
      sid = String(bound.conversationId);
    } catch (err) {
      return {
        ok: false,
        reply: "",
        error: err instanceof Error ? err.message : String(err),
        conversationId: sid,
      };
    }
    startLine = countCompleteLines(transcriptPath(sid));
    clearCancelMarker(opts.dataDir, sid);
    const sent = runAgentApi(agentapi, [
      "send-message",
      `--title=${opts.title}`,
      sid,
      opts.prompt,
    ]);
    if (!sent.ok) {
      return { ok: false, reply: "", error: `send-message 失败：${sent.error}`, conversationId: sid };
    }
  } else {
    const created = runAgentApi(agentapi, [
      "new-conversation",
      `--title=${opts.title}`,
      opts.prompt,
    ]);
    if (!created.ok) {
      return { ok: false, reply: "", error: `new-conversation 失败：${created.error}`, conversationId: "" };
    }
    const match = UUID_RE.exec(created.stdout);
    if (!match) {
      return { ok: false, reply: "", error: "未返回有效会话 UUID", conversationId: "" };
    }
    sid = match[0].toLowerCase();
    opts.onConversationCreated?.(sid);
  }

  const tpath = transcriptPath(sid);
  const deadline = Date.now() + (opts.timeoutMs ?? 180000);
  while (Date.now() < deadline) {
    if (opts.signal.aborted) {
      setCancelMarker(opts.dataDir, sid, opts.runId, "Relay 已终止本轮任务", opts.prompt);
      return { ok: false, reply: "", error: "任务已被用户终止", conversationId: sid };
    }
    const steps = readTranscriptSteps(tpath, startLine);
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      if (String(step?.type ?? "").toUpperCase() === "PLANNER_RESPONSE") {
        const content = String(step?.content ?? "").trim();
        if (content) return { ok: true, reply: content, error: "", conversationId: sid };
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { ok: false, reply: "", error: "等待 Antigravity 回复超时", conversationId: sid };
}
