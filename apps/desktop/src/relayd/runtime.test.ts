import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  captureWorkspaceDiff,
  chatDispatch,
  ensureChatTables,
  parseMentions,
  parseReviewVerdict,
  recoverStaleRuns,
} from "./chat.js";
import { nowIso, withTx } from "./db.js";
import {
  clearCancelMarker,
  countCompleteLines,
  readTranscriptSteps,
  setCancelMarker,
} from "./nativeAntigravity.js";
import {
  encodeWsFrame,
  extractLastAssistantText,
  inspectSocketState,
} from "./nativeCodex.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-ts-runtime-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("relayd runtime helpers", () => {
  it("parses @mentions longest-first without duplicates", () => {
    const members = [
      { id: "1", displayName: "Dev" },
      { id: "2", displayName: "Dev Senior" },
      { id: "3", displayName: "Reviewer" },
    ];
    const matched = parseMentions("@Dev Senior 请修复，顺便问 @Reviewer 和 @Dev Senior", members);
    expect(matched.map((m) => m.id)).toEqual(["2", "3"]);
  });

  it("strictly parses review verdict JSON and rejects contradictory approved", () => {
    const ok = parseReviewVerdict('looks good\n```json\n{"verdict":"approved","blocking":[],"summary":"all clear"}\n```');
    expect(ok).toEqual({ verdict: "approved", blocking: [], summary: "all clear" });

    const contradictory = parseReviewVerdict(
      '```json\n{"verdict":"approved","blocking":["missing test"],"summary":"bad"}\n```',
    );
    expect(contradictory.verdict).toBe("changes_required");
    expect(contradictory.blocking).toEqual(["missing test"]);

    const proseOnly = parseReviewVerdict("approved! looks great!");
    expect(proseOnly.verdict).toBe("");
  });

  it("captures git diff and untracked files", () => {
    const repo = makeTempDir();
    execFileSync("git", ["init"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(join(repo, "a.txt"), "hello\n");
    execFileSync("git", ["add", "a.txt"], { cwd: repo });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repo });
    writeFileSync(join(repo, "a.txt"), "hello world\n");
    writeFileSync(join(repo, "b.txt"), "new file\n");

    const diff = captureWorkspaceDiff(repo);
    expect(diff).toContain("hello world");
    expect(diff).toContain("# untracked: b.txt");
    expect(diff).toContain("new file");
  });

  it("recovers stale running runs and messages on startup", () => {
    const dir = makeTempDir();
    const now = nowIso();
    withTx(dir, (db) => {
      ensureChatTables(db);
      db.prepare(
        `INSERT INTO group_runs
         (id, group_id, control_epoch, state, mode, requirement, round, max_rounds,
          active_member_id, latest_diff, latest_verdict, created_at, updated_at)
         VALUES ('r1', 'g1', 1, 'running', 'repair_review', 'fix bug', 1, 2, 'm1', '', '', ?, ?)`,
      ).run(now, now);
      db.prepare(
        `INSERT INTO group_messages
         (id, group_id, sender_kind, member_id, member_name, role, content, status,
          run_id, mode, verdict, diff_text, error, created_at, updated_at)
         VALUES ('msg1', 'g1', 'agent', 'm1', 'Dev', 'developer', 'running...', 'running',
                 'r1', 'repair_review', '', '', '', ?, ?)`,
      ).run(now, now);
    });
    const result = recoverStaleRuns(dir);
    expect(result.runsRecovered).toBe(1);
    expect(result.messagesRecovered).toBe(1);
  });

  it("supports chat.pause and chat.resume state transitions", () => {
    const dir = makeTempDir();
    const now = nowIso();
    withTx(dir, (db) => {
      db.prepare(
        `INSERT INTO agent_connections
         (id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at)
         VALUES ('a1', 'Test', 'openai_compat', 'http://127.0.0.1:9', 'm', 0, 'available', '', ?, ?)`,
      ).run(now, now);
      db.prepare(
        `INSERT INTO groups (id, name, workspace_path, description, revision, created_at)
         VALUES ('g1', 'Demo', '', '', 1, ?)`,
      ).run(now);
      db.prepare(
        `INSERT INTO group_members
         (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
         VALUES ('m1', 'g1', 'Dev', 'developer', 'a1', '', '', '', 0, ?)`,
      ).run(now);
      ensureChatTables(db);
      db.prepare(
        `INSERT INTO group_runs
         (id, group_id, control_epoch, state, mode, requirement, round, max_rounds,
          active_member_id, latest_diff, latest_verdict, created_at, updated_at)
         VALUES ('r1', 'g1', 1, 'running', 'repair_review', 'test', 0, 2, 'm1', '', '', ?, ?)`,
      ).run(now, now);
    });

    const paused = chatDispatch(dir, "chat.pause", { runId: "r1" });
    expect((paused.run as { state: string }).state).toBe("paused");

    const resumed = chatDispatch(dir, "chat.resume", { runId: "r1" });
    expect((resumed.run as { state: string }).state).toBe("running");

    const stopped = chatDispatch(dir, "chat.stop", { runId: "r1" });
    expect((stopped.run as { state: string }).state).toBe("stopped");
  });

  it("encodes websocket frames, extracts assistant text, and inspects socket states", () => {
    const frame = encodeWsFrame(Buffer.from("hi"));
    expect(frame[0]).toBe(0x81);
    expect(frame[1]).toBe(0x82); // masked + len 2
    expect(frame.length).toBe(2 + 4 + 2);

    const text = extractLastAssistantText({
      turns: [
        {
          items: [
            { type: "userMessage", content: [{ text: "hello" }] },
            { type: "agentMessage", text: "RELAY_NATIVE_E2E_OK" },
          ],
        },
      ],
    });
    expect(text).toBe("RELAY_NATIVE_E2E_OK");

    const missing = inspectSocketState(join(makeTempDir(), "nope.sock"));
    expect(missing).toBe("missing");
  });

  it("handles antigravity transcript cursor and cancel marker registry", () => {
    const dir = makeTempDir();
    const transcript = join(dir, "transcript.jsonl");
    writeFileSync(
      transcript,
      '{"step":1,"role":"user"}\n{"step":2,"role":"assistant","text":"done"}\n{"partial',
    );
    expect(countCompleteLines(transcript)).toBe(2);
    const steps = readTranscriptSteps(transcript, 1);
    expect(steps).toHaveLength(1);
    expect(steps[0].text).toBe("done");

    setCancelMarker(dir, "sid-123", "run-1", "stop", "prompt");
    clearCancelMarker(dir, "sid-123");
  });

  it("runs a full multi-round repair_review rework loop via real HTTP", async () => {
    const dir = makeTempDir();
    let devCalls = 0;
    let revCalls = 0;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString();
      });
      req.on("end", () => {
        const parsed = JSON.parse(body) as {
          messages?: Array<{ role: string; content: string }>;
        };
        const sys = parsed.messages?.[0]?.content ?? "";
        let reply: string;
        if (sys.includes("代码评审者")) {
          revCalls += 1;
          reply =
            revCalls === 1
              ? '发现遗漏边界条件\n```json\n{"verdict":"changes_required","blocking":["补充除零测试"],"summary":"缺少除零保护"}\n```'
              : '已核对修复与测试\n```json\n{"verdict":"approved","blocking":[],"summary":"全部阻塞项已解决"}\n```';
        } else {
          devCalls += 1;
          reply =
            devCalls === 1
              ? "第 1 轮已提交初稿"
              : "第 2 轮已补充除零保护与测试";
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const now = nowIso();
      withTx(dir, (db) => {
        db.prepare(
          `INSERT INTO agent_connections
           (id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at)
           VALUES ('a1', 'MockOAI', 'openai_compat', ?, 'test-model', 0, 'available', '', ?, ?)`,
        ).run(`http://127.0.0.1:${port}`, now, now);
        db.prepare(
          `INSERT INTO groups (id, name, workspace_path, description, revision, created_at)
           VALUES ('g1', 'Rework Crew', '', '', 1, ?)`,
        ).run(now);
        db.prepare(
          `INSERT INTO group_members
           (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
           VALUES ('m1', 'g1', '开发', 'developer', 'a1', '', '', '', 0, ?),
                  ('m2', 'g1', '审查', 'code_reviewer', 'a1', '', '', '', 1, ?)`,
        ).run(now, now);
      });

      const sent = chatDispatch(dir, "chat.send", {
        groupId: "g1",
        mode: "repair_review",
        content: "@开发 实现安全除法",
      });
      const runId = (sent.run as { id: string }).id;

      let state = "running";
      let round = 0;
      let verdict = "";
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const st = chatDispatch(dir, "chat.state", { groupId: "g1" });
        const run = st.activeRun as { state: string; round: number; latestVerdict: string };
        state = run.state;
        round = run.round;
        verdict = run.latestVerdict;
        if (state !== "running") break;
      }

      expect(devCalls).toBe(2);
      expect(revCalls).toBe(2);
      expect(round).toBe(2);
      expect(verdict).toBe("approved");
      expect(state).toBe("awaiting_accept");

      const accepted = chatDispatch(dir, "chat.accept", { runId });
      expect((accepted.run as { state: string }).state).toBe("accepted");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
