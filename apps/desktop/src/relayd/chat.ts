import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { nowIso, validText, withDb, withTx, type Data } from "./db.js";
import { getGroup, updateMemberSession } from "./groups.js";
import { runAntigravityDesktopTurn, setCancelMarker } from "./nativeAntigravity.js";
import { findBinary, resolveCodexSocket, runCodexDesktopTurn } from "./nativeCodex.js";
import {
  buildExecutionPrompt,
  resolvePrompt,
  resolveRole,
  type RoleSpec,
} from "./roles.js";

const MAX_AUTO_ROUNDS = 2;
const DEFAULT_TIMEOUT_MS = 180_000;

interface ActiveRunCtx {
  controller: AbortController;
  proc?: ChildProcess;
  agSession?: { sessionId: string; promptText: string };
  paused: boolean;
}

const activeRuns = new Map<string, ActiveRunCtx>();

export function ensureChatTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS group_messages (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      sender_kind TEXT NOT NULL,
      member_id TEXT NOT NULL DEFAULT '',
      member_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sent',
      run_id TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT 'chat',
      verdict TEXT NOT NULL DEFAULT '',
      diff_text TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_runs (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      control_epoch INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL,
      mode TEXT NOT NULL,
      requirement TEXT NOT NULL,
      round INTEGER NOT NULL DEFAULT 0,
      max_rounds INTEGER NOT NULL DEFAULT 2,
      active_member_id TEXT NOT NULL DEFAULT '',
      latest_diff TEXT NOT NULL DEFAULT '',
      latest_verdict TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseMentions(content: string, members: Data[]): Data[] {
  const ordered = [...members].sort(
    (a, b) => String(b.displayName ?? "").length - String(a.displayName ?? "").length,
  );
  const matched: Data[] = [];
  const seen = new Set<string>();
  const occupied: Array<[number, number]> = [];
  for (const member of ordered) {
    const name = String(member.displayName ?? "");
    if (!name) continue;
    const re = new RegExp(`(?<!\\S)@${escapeRegExp(name)}(?=\\s|$|[，。,.!！?？:：;；])`, "g");
    for (const m of content.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (occupied.some(([s, e]) => !(end <= s || start >= e))) continue;
      occupied.push([start, end]);
      const id = String(member.id ?? "");
      if (!seen.has(id)) {
        seen.add(id);
        matched.push(member);
      }
    }
  }
  return matched;
}

export function parseReviewVerdict(output: string): {
  verdict: string;
  blocking: string[];
  summary: string;
} {
  const blocks: string[] = [];
  const re = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/g;
  for (const m of output.matchAll(re)) {
    if (m[1]) blocks.push(m[1]);
  }
  const candidates = blocks.reverse();
  const stripped = output.trim();
  if (stripped.startsWith("{") && stripped.endsWith("}")) {
    candidates.push(stripped);
  }
  for (const raw of candidates) {
    let obj: unknown;
    try {
      obj = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
    const rec = obj as Record<string, unknown>;
    const verdict = String(rec.verdict ?? "").trim().toLowerCase();
    if (
      verdict !== "approved" &&
      verdict !== "changes_required" &&
      verdict !== "needs_info"
    ) {
      continue;
    }
    const blocking = Array.isArray(rec.blocking)
      ? rec.blocking.map((i) => String(i ?? "").trim()).filter(Boolean)
      : [];
    const summary = String(rec.summary ?? "").trim();
    if (verdict === "approved" && blocking.length > 0) {
      return { verdict: "changes_required", blocking, summary };
    }
    return { verdict, blocking, summary };
  }
  return { verdict: "", blocking: [], summary: "" };
}

export function captureWorkspaceDiff(workspacePath: string): string {
  if (!workspacePath || !existsSync(workspacePath)) return "";
  try {
    if (!statSync(workspacePath).isDirectory()) return "";
  } catch {
    return "";
  }
  const status = spawnSync("git", ["status", "--short"], {
    cwd: workspacePath,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 10_000,
  });
  if (status.status !== 0) return "";
  const diff = spawnSync("git", ["diff", "HEAD"], {
    cwd: workspacePath,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 10_000,
  });
  const parts: string[] = [];
  const statusOut = (status.stdout ?? "").trim();
  const diffOut = (diff.stdout ?? "").trim();
  if (statusOut) parts.push(`# git status --short\n${statusOut}`);
  if (diffOut) parts.push(diffOut);
  for (const line of statusOut.split("\n")) {
    if (!line.startsWith("?? ")) continue;
    const rel = line.slice(3).trim();
    const target = join(workspacePath, rel);
    try {
      const st = statSync(target);
      if (st.isFile() && st.size <= 16_384) {
        parts.push(`# untracked: ${rel}\n${readFileSync(target, "utf8")}`);
      }
    } catch {
      /* skip unreadable untracked file */
    }
  }
  return parts.join("\n\n").slice(0, 12_000);
}

interface MessageRow {
  id: string;
  group_id: string;
  sender_kind: string;
  member_id: string;
  member_name: string;
  role: string;
  content: string;
  status: string;
  run_id: string;
  mode: string;
  verdict: string;
  diff_text: string;
  error: string;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  group_id: string;
  control_epoch: number;
  state: string;
  mode: string;
  requirement: string;
  round: number;
  max_rounds: number;
  active_member_id: string;
  latest_diff: string;
  latest_verdict: string;
  created_at: string;
  updated_at: string;
}

function rowToMessage(r: MessageRow): Data {
  return {
    id: r.id,
    groupId: r.group_id,
    senderKind: r.sender_kind,
    memberId: r.member_id,
    memberName: r.member_name,
    role: r.role,
    content: r.content,
    status: r.status,
    runId: r.run_id,
    mode: r.mode,
    verdict: r.verdict,
    diffText: r.diff_text,
    error: r.error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToRun(r: RunRow): Data {
  return {
    id: r.id,
    groupId: r.group_id,
    controlEpoch: r.control_epoch,
    state: r.state,
    mode: r.mode,
    requirement: r.requirement,
    round: r.round,
    maxRounds: r.max_rounds,
    activeMemberId: r.active_member_id,
    latestDiff: r.latest_diff,
    latestVerdict: r.latest_verdict,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function insertMessage(
  dataDir: string,
  input: {
    groupId: string;
    senderKind: string;
    content: string;
    memberId?: string;
    memberName?: string;
    role?: string;
    status?: string;
    runId?: string;
    mode?: string;
    verdict?: string;
    diffText?: string;
    error?: string;
  },
): Data {
  const id = randomUUID().replaceAll("-", "");
  const now = nowIso();
  return withTx(dataDir, (db) => {
    ensureChatTables(db);
    db.prepare(
      `INSERT INTO group_messages
       (id, group_id, sender_kind, member_id, member_name, role, content, status,
        run_id, mode, verdict, diff_text, error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.groupId,
      input.senderKind,
      input.memberId ?? "",
      input.memberName ?? "",
      input.role ?? "",
      input.content,
      input.status ?? "sent",
      input.runId ?? "",
      input.mode ?? "chat",
      input.verdict ?? "",
      input.diffText ?? "",
      input.error ?? "",
      now,
      now,
    );
    return {
      id,
      groupId: input.groupId,
      senderKind: input.senderKind,
      memberId: input.memberId ?? "",
      memberName: input.memberName ?? "",
      role: input.role ?? "",
      content: input.content,
      status: input.status ?? "sent",
      runId: input.runId ?? "",
      mode: input.mode ?? "chat",
      verdict: input.verdict ?? "",
      diffText: input.diffText ?? "",
      error: input.error ?? "",
      createdAt: now,
      updatedAt: now,
    };
  });
}

function updateMessage(
  dataDir: string,
  msgId: string,
  fields: Partial<{
    content: string;
    status: string;
    verdict: string;
    diffText: string;
    error: string;
  }>,
): void {
  const mapping: Record<string, string> = {
    content: "content",
    status: "status",
    verdict: "verdict",
    diffText: "diff_text",
    error: "error",
  };
  const sets = ["updated_at = ?"];
  const values: Array<string | number> = [nowIso()];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    sets.push(`${mapping[k]} = ?`);
    values.push(v);
  }
  values.push(msgId);
  withTx(dataDir, (db) => {
    ensureChatTables(db);
    db.prepare(`UPDATE group_messages SET ${sets.join(", ")} WHERE id = ?`).run(
      ...values,
    );
  });
}

function updateRun(
  dataDir: string,
  runId: string,
  fields: Partial<{
    state: string;
    round: number;
    activeMemberId: string;
    latestDiff: string;
    latestVerdict: string;
    controlEpoch: number;
  }>,
): void {
  const mapping: Record<string, string> = {
    state: "state",
    round: "round",
    activeMemberId: "active_member_id",
    latestDiff: "latest_diff",
    latestVerdict: "latest_verdict",
    controlEpoch: "control_epoch",
  };
  const sets = ["updated_at = ?"];
  const values: Array<string | number> = [nowIso()];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    sets.push(`${mapping[k]} = ?`);
    values.push(v);
  }
  values.push(runId);
  withTx(dataDir, (db) => {
    ensureChatTables(db);
    db.prepare(`UPDATE group_runs SET ${sets.join(", ")} WHERE id = ?`).run(
      ...values,
    );
  });
}

function getRun(dataDir: string, runId: string): Data | null {
  return withDb(dataDir, (db) => {
    ensureChatTables(db);
    const row = db
      .prepare(
        `SELECT id, group_id, control_epoch, state, mode, requirement, round,
                max_rounds, active_member_id, latest_diff, latest_verdict,
                created_at, updated_at
         FROM group_runs WHERE id = ?`,
      )
      .get(runId) as RunRow | undefined;
    return row ? rowToRun(row) : null;
  });
}

export function recoverStaleRuns(dataDir: string): {
  runsRecovered: number;
  messagesRecovered: number;
} {
  return withTx(dataDir, (db) => {
    ensureChatTables(db);
    const now = nowIso();
    const runInfo = db
      .prepare(
        `UPDATE group_runs
         SET state = 'stopped', active_member_id = '', updated_at = ?
         WHERE state = 'running'`,
      )
      .run(now);
    const msgInfo = db
      .prepare(
        `UPDATE group_messages
         SET status = 'cancelled',
             error = CASE WHEN error = '' THEN '应用重启，上次执行已中断' ELSE error END,
             updated_at = ?
         WHERE status = 'running'`,
      )
      .run(now);
    return {
      runsRecovered: Number(runInfo.changes),
      messagesRecovered: Number(msgInfo.changes),
    };
  });
}

function killProcessGroup(proc: ChildProcess): void {
  if (!proc.pid) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    try {
      proc.kill("SIGTERM");
    } catch {
      return;
    }
  }
  const timer = setTimeout(() => {
    try {
      if (proc.pid) process.kill(-proc.pid, "SIGKILL");
    } catch {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already exited */
      }
    }
  }, 3000);
  timer.unref?.();
}

function spawnCollected(
  ctx: ActiveRunCtx,
  binary: string,
  args: string[],
  opts: {
    cwd?: string;
    timeoutMs: number;
    outputFile?: string;
    emptyMessage: string;
    startErrorPrefix: string;
  },
): Promise<{ ok: boolean; reply: string; error: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (res: { ok: boolean; reply: string; error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.controller.signal.removeEventListener("abort", onAbort);
      ctx.proc = undefined;
      if (opts.outputFile) {
        try {
          if (existsSync(opts.outputFile)) unlinkSync(opts.outputFile);
        } catch {
          /* ignore */
        }
      }
      resolve(res);
    };

    let proc: ChildProcess;
    try {
      proc = spawn(binary, args, {
        cwd: opts.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
        env: { ...process.env },
      });
    } catch (err) {
      finish({
        ok: false,
        reply: "",
        error: `${opts.startErrorPrefix}：${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }
    ctx.proc = proc;

    const onAbort = () => {
      killProcessGroup(proc);
      finish({ ok: false, reply: "", error: "任务已被用户终止" });
    };
    if (ctx.controller.signal.aborted) {
      onAbort();
      return;
    }
    ctx.controller.signal.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      killProcessGroup(proc);
      finish({
        ok: false,
        reply: "",
        error: `执行超时（超过 ${Math.round(opts.timeoutMs / 1000)} 秒）`,
      });
    }, opts.timeoutMs);

    proc.stdout?.setEncoding("utf8");
    proc.stderr?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    proc.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    proc.on("error", (err) => {
      finish({
        ok: false,
        reply: "",
        error: `${opts.startErrorPrefix}：${err.message}`,
      });
    });
    proc.on("close", (code) => {
      if (ctx.controller.signal.aborted) {
        finish({ ok: false, reply: "", error: "任务已被用户终止" });
        return;
      }
      let finalText = "";
      if (opts.outputFile && existsSync(opts.outputFile)) {
        try {
          finalText = readFileSync(opts.outputFile, "utf8").trim();
        } catch {
          /* ignore */
        }
      }
      if (code !== 0) {
        const err = (stderr || stdout || `退出码 ${code ?? "unknown"}`).trim();
        finish({ ok: false, reply: finalText, error: err.slice(-600) });
        return;
      }
      if (!finalText) finalText = stdout.trim();
      if (!finalText) {
        finish({ ok: false, reply: "", error: opts.emptyMessage });
        return;
      }
      finish({ ok: true, reply: finalText, error: "" });
    });
  });
}

async function runOpenAiCompat(opts: {
  endpoint: string;
  model: string;
  apiKey: string;
  prompt: string;
  systemPrompt: string;
  signal: AbortSignal;
  timeoutMs?: number;
}): Promise<{ ok: boolean; reply: string; error: string }> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  opts.signal.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 90_000);
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
    const res = await fetch(
      `${opts.endpoint.replace(/\/+$/, "")}/chat/completions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: opts.model,
          messages: [
            { role: "system", content: opts.systemPrompt },
            { role: "user", content: opts.prompt },
          ],
          temperature: 0.2,
        }),
        signal: controller.signal,
      },
    );
    const rawText = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        reply: "",
        error: `HTTP ${res.status}：${rawText.slice(0, 300)}`,
      };
    }
    const body = JSON.parse(rawText) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = String(body.choices?.[0]?.message?.content ?? "").trim();
    if (!content) {
      return { ok: false, reply: "", error: "API 响应缺少有效内容" };
    }
    return { ok: true, reply: content, error: "" };
  } catch (err) {
    if (opts.signal.aborted) {
      return { ok: false, reply: "", error: "任务已被用户终止" };
    }
    return {
      ok: false,
      reply: "",
      error: `API 请求失败：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener("abort", onParentAbort);
  }
}

function loadAgentForMember(dataDir: string, agentId: string): Data {
  const row = withDb(dataDir, (db) =>
    db
      .prepare(
        "SELECT id, name, kind, endpoint, model, status FROM agent_connections WHERE id = ?",
      )
      .get(agentId),
  ) as
    | {
        id: string;
        name: string;
        kind: string;
        endpoint: string;
        model: string;
        status: string;
      }
    | undefined;
  if (!row) throw new Error("绑定的 Agent 连接不存在");
  return row;
}

async function executeMember(opts: {
  dataDir: string;
  runId: string;
  ctx: ActiveRunCtx;
  member: Data;
  workspacePath: string;
  prompt: string;
  systemPrompt: string;
  readOnly: boolean;
  ephemeral: boolean;
  secrets: Record<string, string>;
}): Promise<{ ok: boolean; reply: string; error: string }> {
  const agent = loadAgentForMember(opts.dataDir, String(opts.member.agentId));
  const kind = String(agent.kind);
  if (kind === "codex_desktop") {
    const sock = resolveCodexSocket(String(agent.endpoint));
    if (!sock) {
      return {
        ok: false,
        reply: "",
        error: `未找到 Codex 原生控制套接字：${agent.endpoint}`,
      };
    }
    const res = await runCodexDesktopTurn({
      socketPath: sock,
      workspacePath: opts.workspacePath,
      prompt: `${opts.systemPrompt}\n\n${opts.prompt}`,
      readOnly: opts.readOnly,
      ephemeral: opts.ephemeral,
      threadTitle: `Relay · ${String(opts.member.displayName ?? "成员")}`,
      signal: opts.ctx.controller.signal,
      timeoutMs: DEFAULT_TIMEOUT_MS,
    });
    return { ok: res.ok, reply: res.reply, error: res.error };
  }
  if (kind === "antigravity_desktop") {
    const sessionId = String(opts.member.sessionId ?? "").trim();
    const fullPrompt = `${opts.systemPrompt}\n\n${opts.prompt}`;
    if (sessionId) {
      opts.ctx.agSession = { sessionId, promptText: fullPrompt };
    }
    try {
      const res = await runAntigravityDesktopTurn({
        dataDir: opts.dataDir,
        runId: opts.runId,
        conversationId: sessionId,
        workspacePath: opts.workspacePath,
        title: `Relay · ${String(opts.member.displayName ?? "成员")}`,
        prompt: fullPrompt,
        signal: opts.ctx.controller.signal,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        onConversationCreated: (newSid) => {
          opts.ctx.agSession = { sessionId: newSid, promptText: fullPrompt };
          updateMemberSession(opts.dataDir, String(opts.member.id), newSid);
        },
      });
      return { ok: res.ok, reply: res.reply, error: res.error };
    } finally {
      opts.ctx.agSession = undefined;
    }
  }
  if (kind === "codex_cli") {
    const bin = findBinary(String(agent.endpoint) || "codex");
    if (!bin) {
      return {
        ok: false,
        reply: "",
        error: `未找到 codex 可执行文件：${agent.endpoint}`,
      };
    }
    const outputFile = join(tmpdir(), `relay-codex-${randomUUID()}.txt`);
    const args = [
      "exec",
      "--sandbox",
      opts.readOnly ? "read-only" : "workspace-write",
      "--skip-git-repo-check",
      "-o",
      outputFile,
    ];
    if (opts.ephemeral) args.push("--ephemeral");
    if (opts.workspacePath && existsSync(opts.workspacePath)) {
      args.push("-C", opts.workspacePath);
    }
    args.push(`${opts.systemPrompt}\n\n${opts.prompt}`);
    return spawnCollected(opts.ctx, bin, args, {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      outputFile,
      emptyMessage: "Codex 未返回有效文本结果",
      startErrorPrefix: "启动 Codex 失败",
    });
  }
  if (kind === "antigravity_cli") {
    const bin = findBinary(String(agent.endpoint) || "agy");
    if (!bin) {
      return {
        ok: false,
        reply: "",
        error: `未找到 Antigravity CLI（agy）：${agent.endpoint}`,
      };
    }
    const cwd =
      opts.workspacePath && existsSync(opts.workspacePath)
        ? opts.workspacePath
        : undefined;
    return spawnCollected(opts.ctx, bin, [`${opts.systemPrompt}\n\n${opts.prompt}`], {
      cwd,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      emptyMessage: "Antigravity CLI 未返回有效文本结果",
      startErrorPrefix: "启动 Antigravity CLI 失败",
    });
  }
  return runOpenAiCompat({
    endpoint: String(agent.endpoint),
    model: String(agent.model),
    apiKey: opts.secrets[String(agent.id)] ?? "",
    prompt: opts.prompt,
    systemPrompt: opts.systemPrompt,
    signal: opts.ctx.controller.signal,
  });
}

function memberRoleSpec(dataDir: string, member: Data): RoleSpec {
  const base = resolveRole(dataDir, String(member.role ?? ""));
  const overrideMode = String(member.promptMode ?? "").trim();
  const overrideText = String(member.promptText ?? "").trim();
  if (
    overrideMode === "default" ||
    overrideMode === "append" ||
    overrideMode === "override"
  ) {
    const defaultPrompt = base.defaultPrompt || base.effectivePrompt || "";
    return {
      ...base,
      promptMode: overrideMode,
      promptText: overrideText,
      effectivePrompt: resolvePrompt(defaultPrompt, overrideMode, overrideText),
    };
  }
  return base;
}

function isReviewerMember(member: Data): boolean {
  const role = String(member.role ?? "");
  return (
    role === "code_reviewer" ||
    role === "reviewer" ||
    role === "design_reviewer" ||
    Boolean(member.structuredVerdict)
  );
}

async function runPipeline(opts: {
  dataDir: string;
  groupId: string;
  runId: string;
  mode: string;
  requirement: string;
  targets: Data[];
  workspacePath: string;
  secrets: Record<string, string>;
  ctx: ActiveRunCtx;
  startRound?: number;
}): Promise<void> {
  const { dataDir, groupId, runId, mode, requirement, workspacePath, secrets, ctx } =
    opts;
  const startRound = opts.startRound ?? 1;
  try {
    const group = getGroup(dataDir, { id: groupId });
    const members = group.members as Data[];
    const reviewer =
      members.find((m) => m.role === "code_reviewer" || m.role === "reviewer") ??
      members.find((m) => isReviewerMember(m)) ??
      null;

    if (mode === "chat") {
      for (const member of opts.targets) {
        if (ctx.controller.signal.aborted) {
          updateRun(dataDir, runId, { state: "stopped", activeMemberId: "" });
          return;
        }
        updateRun(dataDir, runId, { activeMemberId: String(member.id) });
        const roleSpec = memberRoleSpec(dataDir, member);
        const readOnly = roleSpec.accessMode !== "workspace_write";
        const msg = insertMessage(dataDir, {
          groupId,
          senderKind: "agent",
          memberId: String(member.id),
          memberName: String(member.displayName),
          role: String(member.role),
          content: "正在执行…",
          status: "running",
          runId,
          mode,
        });
        const res = await executeMember({
          dataDir,
          runId,
          ctx,
          member,
          workspacePath,
          prompt: requirement,
          systemPrompt: buildExecutionPrompt(roleSpec),
          readOnly,
          ephemeral: Boolean(roleSpec.structuredVerdict),
          secrets,
        });
        const diff = readOnly ? "" : captureWorkspaceDiff(workspacePath);
        if (res.ok) {
          const verdict = roleSpec.structuredVerdict
            ? parseReviewVerdict(res.reply).verdict
            : "";
          updateMessage(dataDir, String(msg.id), {
            content: res.reply,
            status: "succeeded",
            verdict,
            diffText: diff,
          });
        } else {
          const cancelled = ctx.controller.signal.aborted;
          updateMessage(dataDir, String(msg.id), {
            content: cancelled ? "已终止" : "执行失败",
            status: cancelled ? "cancelled" : "failed",
            error: res.error,
          });
          updateRun(dataDir, runId, {
            state: cancelled ? "stopped" : "failed",
            activeMemberId: "",
          });
          return;
        }
      }
      updateRun(dataDir, runId, { state: "accepted", activeMemberId: "" });
      return;
    }

    if (mode === "review_once") {
      const target =
        opts.targets.find((m) => isReviewerMember(m)) ??
        reviewer ??
        opts.targets[0];
      const roleSpec = memberRoleSpec(dataDir, target);
      const diff = captureWorkspaceDiff(workspacePath);
      updateRun(dataDir, runId, {
        round: 1,
        activeMemberId: String(target.id),
        latestDiff: diff,
      });
      const msg = insertMessage(dataDir, {
        groupId,
        senderKind: "agent",
        memberId: String(target.id),
        memberName: String(target.displayName),
        role: String(target.role),
        content: "正在独立只读审查…",
        status: "running",
        runId,
        mode,
      });
      const reviewPrompt =
        `用户要求（只审一次，严禁修改代码）：\n${requirement}\n\n` +
        `当前工作区差异快照：\n${diff || "（无 git 差异或未绑定 git 目录）"}`;
      const res = await executeMember({
        dataDir,
        runId,
        ctx,
        member: target,
        workspacePath,
        prompt: reviewPrompt,
        systemPrompt: buildExecutionPrompt(roleSpec),
        readOnly: true,
        ephemeral: true,
        secrets,
      });
      if (!res.ok) {
        const cancelled = ctx.controller.signal.aborted;
        updateMessage(dataDir, String(msg.id), {
          content: cancelled ? "已终止" : "审查失败",
          status: cancelled ? "cancelled" : "failed",
          error: res.error,
        });
        updateRun(dataDir, runId, {
          state: cancelled ? "stopped" : "failed",
          activeMemberId: "",
        });
        return;
      }
      const { verdict } = parseReviewVerdict(res.reply);
      updateMessage(dataDir, String(msg.id), {
        content: res.reply,
        status: "succeeded",
        verdict: verdict || "needs_info",
        diffText: diff,
      });
      updateRun(dataDir, runId, {
        state: "awaiting_accept",
        latestVerdict: verdict || "needs_info",
        activeMemberId: "",
      });
      return;
    }

    // repair_review mode
    const dev =
      opts.targets.find((m) => m.role === "developer" || m.role === "tester") ??
      members.find((m) => m.role === "developer") ??
      opts.targets[0];
    let blockingFeedback: string[] = [];

    for (let roundNum = startRound; roundNum <= MAX_AUTO_ROUNDS; roundNum++) {
      if (ctx.controller.signal.aborted) {
        updateRun(dataDir, runId, { state: "stopped", activeMemberId: "" });
        return;
      }
      if (ctx.paused) {
        updateRun(dataDir, runId, { state: "paused", activeMemberId: "" });
        insertMessage(dataDir, {
          groupId,
          senderKind: "system",
          content: `已暂停后续自动交接（准备进入第 ${roundNum} 轮开发）`,
          runId,
          mode,
        });
        return;
      }
      updateRun(dataDir, runId, {
        round: roundNum,
        activeMemberId: String(dev.id),
      });
      const devMsg = insertMessage(dataDir, {
        groupId,
        senderKind: "agent",
        memberId: String(dev.id),
        memberName: String(dev.displayName),
        role: String(dev.role),
        content: `第 ${roundNum} 轮 · 正在开发与自测…`,
        status: "running",
        runId,
        mode,
      });
      const devPrompt =
        blockingFeedback.length > 0
          ? `原始需求：\n${requirement}\n\n第 ${roundNum - 1} 轮独立审查提出的阻塞项，请逐项修复并重新测试：\n${blockingFeedback.map((i) => `- ${i}`).join("\n")}`
          : `用户需求：\n${requirement}`;
      const devRoleSpec = memberRoleSpec(dataDir, dev);
      const devRes = await executeMember({
        dataDir,
        runId,
        ctx,
        member: dev,
        workspacePath,
        prompt: devPrompt,
        systemPrompt: buildExecutionPrompt(devRoleSpec),
        readOnly: devRoleSpec.accessMode !== "workspace_write",
        ephemeral: false,
        secrets,
      });
      const diff = captureWorkspaceDiff(workspacePath);
      if (!devRes.ok) {
        const cancelled = ctx.controller.signal.aborted;
        updateMessage(dataDir, String(devMsg.id), {
          content: cancelled ? "已终止" : "开发执行失败",
          status: cancelled ? "cancelled" : "failed",
          error: devRes.error,
          diffText: diff,
        });
        updateRun(dataDir, runId, {
          state: cancelled ? "stopped" : "failed",
          activeMemberId: "",
          latestDiff: diff,
        });
        return;
      }
      updateMessage(dataDir, String(devMsg.id), {
        content: devRes.reply,
        status: "succeeded",
        diffText: diff,
      });
      updateRun(dataDir, runId, { latestDiff: diff });

      if (!reviewer || reviewer.id === dev.id) {
        insertMessage(dataDir, {
          groupId,
          senderKind: "system",
          content: "未配置独立的审查者成员，开发阶段已完成，等待人工验收。",
          runId,
          mode,
        });
        updateRun(dataDir, runId, {
          state: "awaiting_accept",
          activeMemberId: "",
        });
        return;
      }
      if (ctx.controller.signal.aborted) {
        updateRun(dataDir, runId, { state: "stopped", activeMemberId: "" });
        return;
      }
      if (ctx.paused) {
        updateRun(dataDir, runId, { state: "paused", activeMemberId: "" });
        insertMessage(dataDir, {
          groupId,
          senderKind: "system",
          content: `已暂停自动交接（第 ${roundNum} 轮代码已交付，待恢复后送审）`,
          runId,
          mode,
        });
        return;
      }

      insertMessage(dataDir, {
        groupId,
        senderKind: "system",
        content: `自动交接：已将第 ${roundNum} 轮交付快照交给 @${String(reviewer.displayName)} 进行独立只读复核`,
        runId,
        mode,
      });
      updateRun(dataDir, runId, { activeMemberId: String(reviewer.id) });
      const revMsg = insertMessage(dataDir, {
        groupId,
        senderKind: "agent",
        memberId: String(reviewer.id),
        memberName: String(reviewer.displayName),
        role: String(reviewer.role),
        content: `第 ${roundNum} 轮 · 正在独立只读审查…`,
        status: "running",
        runId,
        mode,
      });
      const revPrompt =
        `用户原始需求：\n${requirement}\n\n` +
        `第 ${roundNum} 轮代码差异快照：\n${diff || "（无 git 差异）"}\n\n` +
        `开发者交付说明（仅供参考，请以代码与测试证据为准）：\n${devRes.reply.slice(0, 2000)}`;
      const revRoleSpec = memberRoleSpec(dataDir, reviewer);
      const revRes = await executeMember({
        dataDir,
        runId,
        ctx,
        member: reviewer,
        workspacePath,
        prompt: revPrompt,
        systemPrompt: buildExecutionPrompt(revRoleSpec),
        readOnly: true,
        ephemeral: true,
        secrets,
      });
      if (!revRes.ok) {
        const cancelled = ctx.controller.signal.aborted;
        updateMessage(dataDir, String(revMsg.id), {
          content: cancelled ? "已终止" : "审查执行失败",
          status: cancelled ? "cancelled" : "failed",
          error: revRes.error,
        });
        updateRun(dataDir, runId, {
          state: cancelled ? "stopped" : "failed",
          activeMemberId: "",
        });
        return;
      }
      const { verdict, blocking, summary } = parseReviewVerdict(revRes.reply);
      if (!verdict) {
        updateMessage(dataDir, String(revMsg.id), {
          content: revRes.reply,
          status: "succeeded",
          verdict: "needs_info",
          diffText: diff,
        });
        insertMessage(dataDir, {
          groupId,
          senderKind: "system",
          content: "审查报告缺少结构化结论块，已暂停自动放行，等待人工核对。",
          runId,
          mode,
        });
        updateRun(dataDir, runId, {
          state: "awaiting_accept",
          latestVerdict: "needs_info",
          activeMemberId: "",
        });
        return;
      }
      updateMessage(dataDir, String(revMsg.id), {
        content: revRes.reply,
        status: "succeeded",
        verdict,
        diffText: diff,
      });
      updateRun(dataDir, runId, { latestVerdict: verdict });

      if (verdict === "approved") {
        insertMessage(dataDir, {
          groupId,
          senderKind: "system",
          content: `第 ${roundNum} 轮复核通过：${summary || "无阻塞项"}。已停止自动执行，请验收当前版本。`,
          runId,
          mode,
        });
        updateRun(dataDir, runId, {
          state: "awaiting_accept",
          activeMemberId: "",
        });
        return;
      }
      if (verdict === "needs_info") {
        insertMessage(dataDir, {
          groupId,
          senderKind: "system",
          content: `审查需要补充信息：${summary || "请查看审查意见"}，已暂停自动返修。`,
          runId,
          mode,
        });
        updateRun(dataDir, runId, {
          state: "awaiting_accept",
          activeMemberId: "",
        });
        return;
      }

      blockingFeedback =
        blocking.length > 0 ? blocking : [summary || "审查提出需要修改"];
      if (roundNum < MAX_AUTO_ROUNDS) {
        insertMessage(dataDir, {
          groupId,
          senderKind: "system",
          content: `第 ${roundNum} 轮存在 ${blockingFeedback.length} 个阻塞项，自动交回 @${String(dev.displayName)} 进入第 ${roundNum + 1} 轮返修。`,
          runId,
          mode,
        });
      } else {
        insertMessage(dataDir, {
          groupId,
          senderKind: "system",
          content: `已达自动返修上限（${MAX_AUTO_ROUNDS} 轮），仍有阻塞项。已暂停自动执行，等待人工决定。`,
          runId,
          mode,
        });
        updateRun(dataDir, runId, {
          state: "awaiting_accept",
          activeMemberId: "",
        });
        return;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    updateRun(dataDir, runId, { state: "failed", activeMemberId: "" });
    insertMessage(dataDir, {
      groupId,
      senderKind: "system",
      content: `后台执行异常：${message}`,
      runId,
      mode,
      error: message,
    });
  } finally {
    activeRuns.delete(runId);
  }
}

export function getChatState(dataDir: string, params: Data): Data {
  const groupId = validText(params.groupId, 128).trim();
  const group = getGroup(dataDir, { id: groupId });
  return withDb(dataDir, (db) => {
    ensureChatTables(db);
    const msgRows = db
      .prepare(
        `SELECT id, group_id, sender_kind, member_id, member_name, role, content,
                status, run_id, mode, verdict, diff_text, error, created_at, updated_at
         FROM group_messages WHERE group_id = ? ORDER BY created_at ASC`,
      )
      .all(groupId) as unknown as MessageRow[];
    const runRow = db
      .prepare(
        `SELECT id, group_id, control_epoch, state, mode, requirement, round,
                max_rounds, active_member_id, latest_diff, latest_verdict,
                created_at, updated_at
         FROM group_runs WHERE group_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(groupId) as RunRow | undefined;
    return {
      group,
      messages: msgRows.map(rowToMessage),
      activeRun: runRow ? rowToRun(runRow) : null,
    };
  });
}

export function sendChat(dataDir: string, params: Data): Data {
  const groupId = validText(params.groupId, 128).trim();
  const content = validText(params.content, 8000).trim();
  const mode = String(params.mode ?? "chat").trim();
  if (mode !== "chat" && mode !== "repair_review" && mode !== "review_once") {
    throw new Error("不支持的协作模式");
  }
  const rawSecrets = params._secrets;
  const secrets: Record<string, string> = {};
  if (rawSecrets && typeof rawSecrets === "object" && !Array.isArray(rawSecrets)) {
    for (const [k, v] of Object.entries(rawSecrets as Record<string, unknown>)) {
      secrets[k] = String(v ?? "");
    }
  }
  const group = getGroup(dataDir, { id: groupId });
  const members = group.members as Data[];
  let targets = parseMentions(content, members);

  const userMsg = insertMessage(dataDir, {
    groupId,
    senderKind: "user",
    memberName: "你",
    content,
    status: "sent",
    mode,
  });

  if (mode === "chat" && targets.length === 0) {
    return { message: userMsg, run: null, targets: [] };
  }

  if ((mode === "repair_review" || mode === "review_once") && targets.length === 0) {
    if (mode === "review_once") {
      const rev = members.find((m) => isReviewerMember(m));
      targets = [rev ?? members[0]];
    } else {
      const dev = members.find((m) => m.role === "developer");
      targets = [dev ?? members[0]];
    }
  }

  const runId = randomUUID().replaceAll("-", "");
  const now = nowIso();
  withTx(dataDir, (db) => {
    ensureChatTables(db);
    db.prepare(
      `INSERT INTO group_runs
       (id, group_id, control_epoch, state, mode, requirement, round, max_rounds,
        active_member_id, latest_diff, latest_verdict, created_at, updated_at)
       VALUES (?, ?, 1, 'running', ?, ?, 0, ?, '', '', '', ?, ?)`,
    ).run(runId, groupId, mode, content, MAX_AUTO_ROUNDS, now, now);
  });

  const ctx: ActiveRunCtx = { controller: new AbortController(), paused: false };
  activeRuns.set(runId, ctx);
  void runPipeline({
    dataDir,
    groupId,
    runId,
    mode,
    requirement: content,
    targets,
    workspacePath: String(group.workspacePath ?? ""),
    secrets,
    ctx,
  });

  return {
    message: userMsg,
    run: getRun(dataDir, runId),
    targets: targets.map((m) => String(m.displayName)),
  };
}

export function stopRun(dataDir: string, params: Data): Data {
  const runId = validText(params.runId, 128).trim();
  const run = getRun(dataDir, runId);
  if (!run) throw new Error("找不到该执行记录");
  const ctx = activeRuns.get(runId);
  if (ctx) {
    ctx.controller.abort();
    if (ctx.proc) killProcessGroup(ctx.proc);
    if (ctx.agSession) {
      setCancelMarker(
        dataDir,
        ctx.agSession.sessionId,
        runId,
        "Relay 已终止本轮任务",
        ctx.agSession.promptText,
      );
    }
  }
  updateRun(dataDir, runId, {
    state: "stopped",
    activeMemberId: "",
    controlEpoch: Number(run.controlEpoch) + 1,
  });
  insertMessage(dataDir, {
    groupId: String(run.groupId),
    senderKind: "system",
    content: "已请求终止执行并冻结后续自动交接。",
    runId,
    mode: String(run.mode),
  });
  return { run: getRun(dataDir, runId) };
}

export function pauseRun(dataDir: string, params: Data): Data {
  const runId = validText(params.runId, 128).trim();
  const run = getRun(dataDir, runId);
  if (!run) throw new Error("找不到该执行记录");
  const ctx = activeRuns.get(runId);
  if (ctx) ctx.paused = true;
  updateRun(dataDir, runId, {
    state: "paused",
    controlEpoch: Number(run.controlEpoch) + 1,
  });
  return { run: getRun(dataDir, runId) };
}

export function resumeRun(dataDir: string, params: Data): Data {
  const runId = validText(params.runId, 128).trim();
  const run = getRun(dataDir, runId);
  if (!run) throw new Error("找不到该执行记录");
  if (run.state !== "paused") {
    throw new Error("当前状态不可恢复");
  }
  const active = activeRuns.get(runId);
  if (active) {
    active.paused = false;
    updateRun(dataDir, runId, {
      state: "running",
      controlEpoch: Number(run.controlEpoch) + 1,
    });
    insertMessage(dataDir, {
      groupId: String(run.groupId),
      senderKind: "system",
      content: "已恢复自动交接。",
      runId,
      mode: String(run.mode),
    });
    return { run: getRun(dataDir, runId) };
  }

  const rawSecrets = params._secrets;
  const secrets: Record<string, string> = {};
  if (rawSecrets && typeof rawSecrets === "object" && !Array.isArray(rawSecrets)) {
    for (const [k, v] of Object.entries(rawSecrets as Record<string, unknown>)) {
      secrets[k] = String(v ?? "");
    }
  }
  const group = getGroup(dataDir, { id: String(run.groupId) });
  const members = group.members as Data[];
  const nextRound = Math.min(Math.max(Number(run.round) + 1, 1), MAX_AUTO_ROUNDS);
  updateRun(dataDir, runId, {
    state: "running",
    controlEpoch: Number(run.controlEpoch) + 1,
  });
  insertMessage(dataDir, {
    groupId: String(run.groupId),
    senderKind: "system",
    content: `已从暂停状态恢复，继续执行第 ${nextRound} 轮协作。`,
    runId,
    mode: String(run.mode),
  });
  const ctx: ActiveRunCtx = { controller: new AbortController(), paused: false };
  activeRuns.set(runId, ctx);
  const dev = members.find((m) => m.role === "developer") ?? members[0];
  void runPipeline({
    dataDir,
    groupId: String(run.groupId),
    runId,
    mode: String(run.mode),
    requirement: String(run.requirement),
    targets: [dev],
    workspacePath: String(group.workspacePath ?? ""),
    secrets,
    ctx,
    startRound: nextRound,
  });
  return { run: getRun(dataDir, runId) };
}

export function acceptRun(dataDir: string, params: Data): Data {
  const runId = validText(params.runId, 128).trim();
  const run = getRun(dataDir, runId);
  if (!run) throw new Error("找不到该执行记录");
  if (run.state !== "awaiting_accept") {
    throw new Error("当前状态不可验收");
  }
  updateRun(dataDir, runId, { state: "accepted", activeMemberId: "" });
  insertMessage(dataDir, {
    groupId: String(run.groupId),
    senderKind: "system",
    content: "用户已验收本轮交付结果。",
    runId,
    mode: String(run.mode),
  });
  return { run: getRun(dataDir, runId) };
}

export function chatDispatch(dataDir: string, method: string, params: Data): Data {
  if (method === "chat.state") return getChatState(dataDir, params);
  if (method === "chat.send") return sendChat(dataDir, params);
  if (method === "chat.stop") return stopRun(dataDir, params);
  if (method === "chat.pause") return pauseRun(dataDir, params);
  if (method === "chat.resume") return resumeRun(dataDir, params);
  if (method === "chat.accept") return acceptRun(dataDir, params);
  throw new Error("不支持的群聊消息操作");
}
