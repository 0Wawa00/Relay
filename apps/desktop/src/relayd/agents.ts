import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { nowIso, validText, withDb, withTx, type Data } from "./db.js";
import { bindConversation, inspectAntigravityDesktop } from "./nativeAntigravity.js";
import {
  defaultCodexSocket,
  findBinary,
  inspectCodexDesktop,
  startCodexDaemon,
} from "./nativeCodex.js";

const VALID_KINDS = new Set([
  "codex_desktop",
  "codex_cli",
  "antigravity_desktop",
  "antigravity_cli",
  "openai_compat",
]);

const iconCache = new Map<string, string>();

function extractAppIconDataUrl(appPath: string): string {
  if (!existsSync(appPath)) return "";
  if (iconCache.has(appPath)) return iconCache.get(appPath) ?? "";
  try {
    const plist = join(appPath, "Contents/Info.plist");
    let iconName = execFileSync("defaults", ["read", plist, "CFBundleIconFile"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    if (!iconName) {
      iconCache.set(appPath, "");
      return "";
    }
    if (!iconName.endsWith(".icns")) iconName += ".icns";
    const icns = join(appPath, "Contents/Resources", iconName);
    if (!existsSync(icns)) {
      iconCache.set(appPath, "");
      return "";
    }
    const dir = mkdtempSync(join(tmpdir(), "relay-icon-"));
    try {
      const out = join(dir, "icon.png");
      spawnSync("sips", ["-s", "format", "png", "-z", "64", "64", icns, "--out", out], {
        stdio: ["ignore", "ignore", "ignore"],
        timeout: 5000,
      });
      if (!existsSync(out)) {
        iconCache.set(appPath, "");
        return "";
      }
      const url = `data:image/png;base64,${readFileSync(out).toString("base64")}`;
      iconCache.set(appPath, url);
      return url;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    iconCache.set(appPath, "");
    return "";
  }
}

function iconForKind(kind: string): string {
  const candidates =
    kind === "codex_desktop" || kind === "codex_cli"
      ? [
          "/Applications/ChatGPT.app",
          "/Applications/Codex.app",
          join(homedir(), "Applications/ChatGPT.app"),
        ]
      : kind === "antigravity_desktop" || kind === "antigravity_cli"
        ? ["/Applications/Antigravity.app", join(homedir(), "Applications/Antigravity.app")]
        : [];
  for (const app of candidates) {
    if (existsSync(app)) return extractAppIconDataUrl(app);
  }
  return "";
}

function probeCodexCli(binary: string): { status: string; detail: string } {
  const ver = spawnSync(binary, ["--version"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 8000,
  });
  const verLine = (ver.stdout || ver.stderr || "codex").trim().split("\n")[0] ?? "codex";
  if (ver.status !== 0) return { status: "unavailable", detail: `无法运行：${verLine}` };
  const login = spawnSync(binary, ["login", "status"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 8000,
  });
  const loginOut = `${login.stdout ?? ""} ${login.stderr ?? ""}`.trim();
  if (login.status === 0 && loginOut.toLowerCase().includes("logged in")) {
    return { status: "available", detail: `${verLine} · ${loginOut}` };
  }
  return { status: "needs_login", detail: `${verLine} · 请执行 codex login` };
}

function probeAgyCli(binary: string): { status: string; detail: string } {
  const ver = spawnSync(binary, ["--version"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 8000,
  });
  const verLine = (ver.stdout || ver.stderr || "agy").trim().split("\n")[0] ?? "agy";
  if (ver.status !== 0) return { status: "unavailable", detail: `无法运行：${verLine}` };
  return { status: "available", detail: `${verLine} · 已检测到 agy` };
}

export async function detectLocalAgents(): Promise<Data[]> {
  const cxInfo = await inspectCodexDesktop();
  const codexBin = findBinary("codex");
  const cxCli = codexBin
    ? probeCodexCli(codexBin)
    : { status: "unavailable", detail: "未在 PATH 找到 codex" };
  const agInfo = inspectAntigravityDesktop();
  const agyBin = findBinary("agy");
  const agyCli = agyBin
    ? probeAgyCli(agyBin)
    : { status: "unavailable", detail: "未在 PATH 找到 agy" };

  return [
    {
      kind: "codex_desktop",
      mode: "native",
      name: "Codex 原生应用",
      endpoint: cxInfo.endpoint,
      model: "",
      status: cxInfo.status,
      detail: cxInfo.detail,
      found: cxInfo.status === "available" || Boolean((cxInfo.diagnostics as Data)?.appInstalled),
      iconDataUrl: iconForKind("codex_desktop"),
      diagnostics: cxInfo.diagnostics,
    },
    {
      kind: "codex_cli",
      mode: "cli",
      name: "Codex CLI",
      endpoint: codexBin ?? "codex",
      model: "",
      status: cxCli.status,
      detail: cxCli.detail,
      found: Boolean(codexBin),
      iconDataUrl: iconForKind("codex_cli"),
    },
    {
      kind: "antigravity_desktop",
      mode: "native",
      name: "Antigravity 原生应用",
      endpoint: agInfo.endpoint,
      model: "",
      status: agInfo.status,
      detail: agInfo.detail,
      found: agInfo.status === "available" || Boolean((agInfo.diagnostics as Data)?.appInstalled),
      iconDataUrl: iconForKind("antigravity_desktop"),
      diagnostics: agInfo.diagnostics,
    },
    {
      kind: "antigravity_cli",
      mode: "cli",
      name: "Antigravity CLI",
      endpoint: agyBin ?? "agy",
      model: "",
      status: agyCli.status,
      detail: agyCli.detail,
      found: Boolean(agyBin),
      iconDataUrl: iconForKind("antigravity_cli"),
    },
  ];
}

function rowToAgent(r: {
  id: string;
  name: string;
  kind: string;
  endpoint: string;
  model: string;
  has_secret: number;
  status: string;
  detail: string;
  checked_at: string;
  created_at: string;
}): Data {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    endpoint: r.endpoint,
    model: r.model,
    hasSecret: Boolean(r.has_secret),
    status: r.status,
    detail: r.detail,
    checkedAt: r.checked_at,
    createdAt: r.created_at,
    iconDataUrl: iconForKind(r.kind),
  };
}

export function listAgents(dataDir: string): Data[] {
  return withDb(dataDir, (db) => {
    const rows = db
      .prepare(
        `SELECT id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at
         FROM agent_connections ORDER BY created_at ASC`,
      )
      .all() as Array<Parameters<typeof rowToAgent>[0]>;
    return rows.map(rowToAgent);
  });
}

export async function saveAgent(dataDir: string, params: Data): Promise<Data> {
  const kind = String(params.kind ?? "").trim();
  if (!VALID_KINDS.has(kind)) throw new Error("不支持的 Agent 类型");
  const name = validText(params.name, 120).trim();
  let endpoint = String(params.endpoint ?? "").trim();
  const model = String(params.model ?? "").trim().slice(0, 160);
  const id = String(params.id ?? "").trim() || randomUUID().replaceAll("-", "");
  let status = "unverified";
  let detail = "已保存配置，请点击测试验证";

  if (kind === "openai_compat") {
    if (!endpoint.startsWith("http://") && !endpoint.startsWith("https://")) {
      throw new Error("API 地址必须以 http:// 或 https:// 开头");
    }
    endpoint = endpoint.replace(/\/+$/, "");
    if (!model) throw new Error("请填写模型名称");
  } else if (kind === "codex_desktop") {
    const info = await inspectCodexDesktop(endpoint || defaultCodexSocket());
    endpoint = String(info.endpoint);
    status = String(info.status);
    detail = String(info.detail);
  } else if (kind === "antigravity_desktop") {
    const info = inspectAntigravityDesktop();
    endpoint = endpoint || String(info.endpoint);
    status = String(info.status);
    detail = String(info.detail);
  } else if (kind === "codex_cli") {
    const bin = findBinary(endpoint || "codex");
    if (bin) {
      endpoint = bin;
      ({ status, detail } = probeCodexCli(bin));
    } else {
      status = "unavailable";
      detail = `未找到 ${endpoint || "codex"}`;
    }
  } else {
    const bin = findBinary(endpoint || "agy");
    if (bin) {
      endpoint = bin;
      ({ status, detail } = probeAgyCli(bin));
    } else {
      status = "unavailable";
      detail = `未找到 ${endpoint || "agy"}`;
    }
  }

  const now = nowIso();
  return withTx(dataDir, (db) => {
    const existing = db
      .prepare("SELECT created_at, has_secret FROM agent_connections WHERE id = ?")
      .get(id) as { created_at: string; has_secret: number } | undefined;
    const hasSecret =
      "hasSecret" in params ? (params.hasSecret ? 1 : 0) : (existing?.has_secret ?? 0);
    db.prepare(
      `INSERT OR REPLACE INTO agent_connections
       (id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, name, kind, endpoint, model, hasSecret, status, detail, now, existing?.created_at ?? now);
    const saved = db
      .prepare(
        `SELECT id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at
         FROM agent_connections WHERE id = ?`,
      )
      .get(id) as Parameters<typeof rowToAgent>[0];
    return rowToAgent(saved);
  });
}

export function removeAgent(dataDir: string, params: Data): Data {
  const id = validText(params.id, 128).trim();
  withTx(dataDir, (db) => {
    const used = db
      .prepare("SELECT count(*) AS cnt FROM group_members WHERE agent_id = ?")
      .get(id) as { cnt: number };
    if (used.cnt > 0) {
      throw new Error(`该 Agent 正被 ${used.cnt} 个群成员使用，请先解除绑定`);
    }
    const info = db.prepare("DELETE FROM agent_connections WHERE id = ?").run(id);
    if (info.changes === 0) throw new Error("找不到该 Agent 连接");
  });
  return { removed: true, id };
}

async function testOpenAiCompat(
  endpoint: string,
  model: string,
  apiKey: string,
): Promise<{ status: string; detail: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(`${endpoint.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with OK only." }],
        max_tokens: 16,
        temperature: 0,
      }),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      if (res.status === 401) return { status: "needs_login", detail: `HTTP 401 · 认证失败` };
      if (res.status === 429) return { status: "error", detail: `HTTP 429 · 限流或额度不足` };
      return { status: "error", detail: `HTTP ${res.status} · ${text.slice(0, 160)}` };
    }
    return { status: "available", detail: `HTTP ${res.status} · ${model} 响应正常` };
  } catch (err) {
    return {
      status: "unavailable",
      detail: `连接失败：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testAgent(dataDir: string, params: Data): Promise<Data> {
  const id = validText(params.id, 128).trim();
  const secret = String(params._secret ?? "").trim();
  const row = withDb(dataDir, (db) =>
    db
      .prepare(
        `SELECT id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at
         FROM agent_connections WHERE id = ?`,
      )
      .get(id),
  ) as Parameters<typeof rowToAgent>[0] | undefined;
  if (!row) throw new Error("找不到该 Agent 连接");

  let status = "unavailable";
  let detail = "";
  if (row.kind === "codex_desktop") {
    const info = await inspectCodexDesktop(row.endpoint);
    status = String(info.status);
    detail = String(info.detail);
  } else if (row.kind === "antigravity_desktop") {
    const info = inspectAntigravityDesktop();
    status = String(info.status);
    detail = String(info.detail);
  } else if (row.kind === "codex_cli") {
    const bin = findBinary(row.endpoint || "codex");
    ({ status, detail } = bin
      ? probeCodexCli(bin)
      : { status: "unavailable", detail: "未找到 codex" });
  } else if (row.kind === "antigravity_cli") {
    const bin = findBinary(row.endpoint || "agy");
    ({ status, detail } = bin
      ? probeAgyCli(bin)
      : { status: "unavailable", detail: "未找到 agy" });
  } else {
    ({ status, detail } = await testOpenAiCompat(row.endpoint, row.model, secret));
  }

  return withDb(dataDir, (db) => {
    db.prepare(
      "UPDATE agent_connections SET status = ?, detail = ?, checked_at = ? WHERE id = ?",
    ).run(status, detail, nowIso(), id);
    const updated = db
      .prepare(
        `SELECT id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at
         FROM agent_connections WHERE id = ?`,
      )
      .get(id) as Parameters<typeof rowToAgent>[0];
    return rowToAgent(updated);
  });
}

export async function agentDispatch(
  dataDir: string,
  method: string,
  params: Data,
): Promise<Data> {
  if (method === "agent.detect") return { detected: await detectLocalAgents() };
  if (method === "agent.list") return { agents: listAgents(dataDir) };
  if (method === "agent.save") return { agent: await saveAgent(dataDir, params) };
  if (method === "agent.remove") return removeAgent(dataDir, params);
  if (method === "agent.test") return { agent: await testAgent(dataDir, params) };
  if (method === "agent.startCodexDaemon") return { probe: await startCodexDaemon() };
  if (method === "agent.bindAntigravitySession") {
    return {
      binding: bindConversation(
        String(params.conversationId ?? ""),
        String(params.workspacePath ?? ""),
      ),
    };
  }
  throw new Error("不支持的 Agent 操作");
}
