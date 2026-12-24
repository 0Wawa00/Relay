import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { nowIso, validText, withTx, type Data } from "./db.js";

interface Finding {
  line: number;
  message: string;
  blocking: boolean;
  code: string;
}

interface VersionEntry {
  source: string;
  digest: string;
  findings: Finding[];
}

interface IssueEntry {
  id: number;
  message: string;
  version: number;
  evidence: string;
}

interface TaskEvent {
  actor: string;
  message: string;
  at: string;
  version: number;
}

interface TaskRecord {
  id: string;
  revision: number;
  title: string;
  name: string;
  mode: "repair_review" | "review_once";
  requirement: string;
  state: string;
  previousState?: string;
  events: TaskEvent[];
  issues: IssueEntry[];
  versions: VersionEntry[];
}

function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function inspectCopy(name: string, source: string): Finding[] {
  const findings: Finding[] = [];
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^(<{7}|={7}|>{7})/.test(line)) {
      findings.push({
        line: i + 1,
        message: "发现未解决的合并冲突标记",
        blocking: true,
        code: "conflict_marker",
      });
    } else if (/[ \t]+$/.test(line)) {
      findings.push({
        line: i + 1,
        message: "行尾存在多余空白",
        blocking: false,
        code: "trailing_whitespace",
      });
    }
  }
  if (source.length > 0 && !source.endsWith("\n")) {
    findings.push({
      line: lines.length,
      message: "文件末尾缺少换行符",
      blocking: false,
      code: "missing_eof_newline",
    });
  }
  if (name.toLowerCase().endsWith(".json")) {
    try {
      JSON.parse(source);
    } catch (err) {
      findings.push({
        line: 1,
        message: `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
        blocking: true,
        code: "invalid_json",
      });
    }
  } else if (name.toLowerCase().endsWith(".py")) {
    const check = spawnSync(
      "python3",
      [
        "-c",
        "import ast,json,sys\ntry:\n ast.parse(sys.stdin.read())\nexcept SyntaxError as e:\n print(json.dumps({'line':e.lineno or 1,'msg':e.msg}))\n sys.exit(1)",
      ],
      {
        input: source,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 5000,
      },
    );
    if (check.status === 1 && check.stdout.trim()) {
      try {
        const parsed = JSON.parse(check.stdout.trim()) as {
          line?: number;
          msg?: string;
        };
        findings.push({
          line: Number(parsed.line ?? 1),
          message: `Python 语法错误：${parsed.msg ?? "invalid syntax"}`,
          blocking: true,
          code: "invalid_python",
        });
      } catch {
        findings.push({
          line: 1,
          message: "Python 语法错误",
          blocking: true,
          code: "invalid_python",
        });
      }
    }
  }
  return findings;
}

export function normalizeCopy(name: string, source: string): string {
  const lower = name.toLowerCase();
  let out = source;
  if (lower.endsWith(".txt") || lower.endsWith(".json")) {
    out = out
      .split("\n")
      .map((line) => line.replace(/[ \t]+$/, ""))
      .join("\n");
  }
  if (out.length > 0 && !out.endsWith("\n")) {
    out += "\n";
  }
  return out;
}

function unifiedLineDiff(baseline: string, current: string): string[] {
  if (baseline === current) return [];
  const a = baseline.split("\n");
  const b = current.split("\n");
  const out: string[] = ["--- A1", "+++ current"];
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const la = a[i];
    const lb = b[i];
    if (la === lb) {
      out.push(` ${la ?? ""}`);
    } else {
      if (la !== undefined) out.push(`-${la}`);
      if (lb !== undefined) out.push(`+${lb}`);
    }
  }
  return out;
}

function pushEvent(task: TaskRecord, actor: string, message: string): void {
  task.events.push({
    actor,
    message,
    at: nowIso(),
    version: task.versions.length,
  });
}

function pushVersion(task: TaskRecord, rawSource: unknown, actor: string): void {
  const source = validText(rawSource, 65536);
  const last = task.versions[task.versions.length - 1];
  if (last && source === last.source) {
    throw new Error("内容没有变化，请修改后再提交");
  }
  if (task.versions.length >= 30) {
    throw new Error("已达 30 个版本，请另建任务");
  }
  const findings = inspectCopy(task.name, source);
  task.versions.push({
    source,
    digest: sha256(source),
    findings,
  });
  for (const issue of task.issues) {
    issue.evidence = "";
  }
  pushEvent(task, actor, `已保存 ${task.name} · A${task.versions.length}`);
  const blockingCount = findings.filter((f) => f.blocking).length;
  task.state =
    blockingCount > 0 || task.issues.length > 0 ? "blocked" : "pending";
  pushEvent(
    task,
    "review",
    `本地检查完成 · ${blockingCount} 项阻塞，${findings.length - blockingCount} 条建议`,
  );
}

function createTask(params: Data): TaskRecord {
  const mode = String(params.mode ?? "");
  if (mode !== "repair_review" && mode !== "review_once") {
    throw new Error("不支持的任务模式");
  }
  const task: TaskRecord = {
    id: randomUUID().replaceAll("-", ""),
    revision: 1,
    title: validText(params.title, 240),
    name: validText(params.name, 255),
    mode,
    requirement: validText(params.requirement),
    state: "pending",
    events: [],
    issues: [],
    versions: [],
  };
  const source = validText(params.source, 65536);
  pushEvent(task, "user", task.requirement);
  pushVersion(task, source, "source");
  if (mode === "repair_review") {
    const fixed = normalizeCopy(task.name, source);
    if (fixed !== source) {
      pushVersion(task, fixed, "format");
    }
  }
  return task;
}

function updateTask(task: TaskRecord, p: Data): void {
  if (p.revision !== task.revision) {
    throw new Error("任务已更新，请刷新后重试");
  }
  if (task.state === "accepted" || task.state === "cancelled") {
    throw new Error("任务已结束");
  }
  const action = String(p.action ?? "");
  if (task.state === "paused" && action !== "resume" && action !== "cancel") {
    throw new Error("请先恢复任务");
  }
  if (action === "pause") {
    task.previousState = task.state;
    task.state = "paused";
    pushEvent(task, "user", "已暂停本地任务");
  } else if (action === "resume" && task.state === "paused") {
    task.state = task.previousState ?? "pending";
    delete task.previousState;
    pushEvent(task, "user", "已恢复本地任务");
  } else if (action === "issue" && task.mode === "repair_review") {
    const number = task.issues.length + 1;
    const message = validText(p.message);
    task.issues.push({
      id: number,
      message,
      version: task.versions.length,
      evidence: "",
    });
    if (task.state !== "returned") {
      task.state = "blocked";
    }
    pushEvent(task, "issue", `F${number} · ${message}`);
  } else if (action === "resolve") {
    const issue = task.issues.find((i) => i.id === p.issueId);
    const latest = task.versions[task.versions.length - 1];
    if (
      !issue ||
      issue.evidence ||
      issue.version >= task.versions.length ||
      !latest ||
      p.digest !== latest.digest
    ) {
      throw new Error("请在新版本上逐项复核");
    }
    issue.evidence = validText(p.message);
    pushEvent(task, "resolve", `F${issue.id} · ${issue.evidence}`);
    if (
      task.state === "blocked" &&
      task.issues.every((i) => Boolean(i.evidence)) &&
      !latest.findings.some((f) => f.blocking)
    ) {
      task.state = "pending";
    }
  } else if (action === "comment") {
    pushEvent(task, "note", validText(p.message));
  } else if (action === "cancel") {
    task.state = "cancelled";
    pushEvent(task, "user", "已终止任务");
  } else if (action === "accept") {
    const latest = task.versions[task.versions.length - 1];
    if (task.state !== "pending" || !latest || p.digest !== latest.digest) {
      throw new Error("有未解决的阻塞或版本已变化");
    }
    task.state = "accepted";
    pushEvent(task, "user", "已确认当前版本");
  } else if (action === "return" && task.mode === "repair_review") {
    task.state = "returned";
    pushEvent(task, "return", validText(p.message));
  } else if (action === "submit" && task.mode === "repair_review") {
    pushVersion(task, p.source, "user");
  } else {
    throw new Error("当前任务不支持此操作");
  }
  task.revision += 1;
}

function loadTask(db: DatabaseSync, id: string): TaskRecord {
  const row = db.prepare("SELECT body FROM tasks WHERE id = ?").get(id) as
    | { body: string }
    | undefined;
  if (!row) {
    throw new Error("找不到任务");
  }
  const task = JSON.parse(row.body) as TaskRecord;
  if (!Array.isArray(task.issues)) task.issues = [];
  return task;
}

function formatView(task: TaskRecord, index = -1): Data {
  const pos = index < 0 ? task.versions.length - 1 : index;
  const current = task.versions[pos];
  const baseline = task.versions[0];
  if (!current || !baseline) {
    throw new Error("任务版本不存在");
  }
  return {
    ...task,
    versions: task.versions.map((v) => v.digest),
    current,
    diff: unifiedLineDiff(baseline.source, current.source),
  };
}

export function workspaceDispatch(
  dataDir: string,
  method: string,
  p: Data,
): Data {
  return withTx(dataDir, (db) => {
    if (method === "local.list") {
      const rows = db
        .prepare(
          `SELECT id,
                  json_extract(body, '$.title') AS title,
                  json_extract(body, '$.state') AS state,
                  json_extract(body, '$.name') AS name
           FROM tasks ORDER BY modified DESC`,
        )
        .all() as Array<{
        id: string;
        title: string;
        state: string;
        name: string;
      }>;
      return { tasks: rows };
    }
    if (method === "local.get") {
      const idx = typeof p.index === "number" ? p.index : -1;
      return formatView(loadTask(db, String(p.id ?? "")), idx);
    }
    if (method === "local.remove") {
      const task = loadTask(db, String(p.id ?? ""));
      if (task.revision !== p.revision) {
        throw new Error("任务已变化，请刷新");
      }
      db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);
      db.prepare("DELETE FROM commands WHERE task = ?").run(task.id);
      return { removed: true };
    }
    if (method !== "local.create" && method !== "local.update") {
      throw new Error("不支持的操作");
    }
    const commandId = validText(p.commandId, 128);
    const digest = sha256(JSON.stringify([method, p]));
    const prior = db
      .prepare("SELECT digest, task FROM commands WHERE id = ?")
      .get(commandId) as { digest: string; task: string } | undefined;
    if (prior) {
      if (digest !== prior.digest) {
        throw new Error("命令标识重复");
      }
      return formatView(loadTask(db, prior.task));
    }
    let task: TaskRecord;
    if (method === "local.create") {
      task = createTask(p);
    } else {
      task = loadTask(db, String(p.id ?? ""));
      updateTask(task, p);
    }
    db.prepare(
      `INSERT OR REPLACE INTO tasks (id, body, modified)
       VALUES (?, ?, (SELECT coalesce(max(modified), 0) + 1 FROM tasks))`,
    ).run(task.id, JSON.stringify(task));
    db.prepare("INSERT INTO commands (id, digest, task) VALUES (?, ?, ?)").run(
      commandId,
      digest,
      task.id,
    );
    return formatView(task);
  });
}
