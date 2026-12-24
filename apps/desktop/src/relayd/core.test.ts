import { mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withDb } from "./db.js";
import { dispatch, startUnixServer } from "./server.js";

const tempDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "relay-node-core-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("TS relayd core", () => {
  it("lists 6 built-in roles, supports 3 prompt modes, legacy alias, and custom roles", async () => {
    const data = makeTmp();
    const rolesRes = (await dispatch(data, "role.list", {})) as {
      roles: Array<{ id: string; promptMode: string; effectivePrompt: string }>;
    };
    expect(rolesRes.roles.map((r) => r.id)).toEqual([
      "architect",
      "design_reviewer",
      "developer",
      "code_reviewer",
      "tester",
      "general",
    ]);

    const appended = (await dispatch(data, "role.configure", {
      id: "developer",
      promptMode: "append",
      promptText: "禁止跳过测试",
    })) as { role: { promptMode: string; effectivePrompt: string } };
    expect(appended.role.promptMode).toBe("append");
    expect(appended.role.effectivePrompt).toContain("禁止跳过测试");

    const custom = (await dispatch(data, "role.createCustom", {
      name: "安全审计员",
      description: "检查越权",
      accessMode: "read_only",
      promptText: "扫描敏感凭据",
      structuredVerdict: true,
    })) as { role: { id: string; name: string } };
    expect(custom.role.id.startsWith("custom_")).toBe(true);

    const updated = (await dispatch(data, "role.updateCustom", {
      id: custom.role.id,
      name: "安全专家",
      description: "更新描述",
      accessMode: "read_only",
      promptText: "检查注入与越权",
      structuredVerdict: true,
    })) as { role: { name: string } };
    expect(updated.role.name).toBe("安全专家");

    const reset = (await dispatch(data, "role.reset", { id: "developer" })) as {
      role: { promptMode: string };
    };
    expect(reset.role.promptMode).toBe("default");
  });

  it("creates groups transactionally, keeps scoped prompts isolated, and removes orphans", async () => {
    const data = makeTmp();
    withDb(data, (db) => {
      db.prepare(
        `INSERT INTO agent_connections
         (id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at)
         VALUES ('a1', 'Codex', 'codex_cli', 'codex', '', 0, 'available', 'ok', '2026-01-01', '2026-01-01')`,
      ).run();
    });

    const created = (await dispatch(data, "group.create", {
      name: "Repair Crew",
      members: [
        {
          displayName: "开发",
          role: "developer",
          agentId: "a1",
          promptMode: "override",
          promptText: "仅本群专属规则",
        },
        {
          displayName: "评审",
          role: "reviewer",
          agentId: "a1",
        },
      ],
    })) as {
      group: {
        id: string;
        members: Array<{
          role: string;
          roleName: string;
          promptMode: string;
          promptText: string;
        }>;
      };
    };
    expect(created.group.members[0]?.promptMode).toBe("override");
    expect(created.group.members[1]?.role).toBe("code_reviewer");
    expect(created.group.members[1]?.roleName).toBe("代码评审者");

    // Global developer stays default
    const roles = (await dispatch(data, "role.list", {})) as {
      roles: Array<{ id: string; promptMode: string }>;
    };
    expect(roles.roles.find((r) => r.id === "developer")?.promptMode).toBe(
      "default",
    );

    // Seed an orphan message & run and ensure group.remove cleans both
    withDb(data, (db) => {
      db.prepare(
        `INSERT INTO group_messages
         (id, group_id, sender_kind, content, created_at, updated_at)
         VALUES ('m1', ?, 'user', 'hi', '2026-01-01', '2026-01-01')`,
      ).run(created.group.id);
      db.prepare(
        `INSERT INTO group_runs
         (id, group_id, state, mode, requirement, created_at, updated_at)
         VALUES ('r1', ?, 'stopped', 'chat', 'hi', '2026-01-01', '2026-01-01')`,
      ).run(created.group.id);
    });

    await dispatch(data, "group.remove", { id: created.group.id });
    withDb(data, (db) => {
      const m = db
        .prepare("SELECT count(*) AS cnt FROM group_messages")
        .get() as { cnt: number };
      const r = db
        .prepare("SELECT count(*) AS cnt FROM group_runs")
        .get() as { cnt: number };
      expect(m.cnt).toBe(0);
      expect(r.cnt).toBe(0);
    });
  });

  it("supports local copy workflow and idempotent commandId", async () => {
    const data = makeTmp();
    const first = (await dispatch(data, "local.create", {
      commandId: "cmd-1",
      title: "Fix JSON",
      name: "settings.json",
      mode: "repair_review",
      requirement: "Normalize whitespace",
      source: '{"a": 1  }',
    })) as { id: string; revision: number; state: string; versions: string[]; current: { digest: string } };
    expect(first.versions.length).toBe(2);
    expect(first.state).toBe("pending");

    // Same commandId returns identical snapshot
    const replay = (await dispatch(data, "local.create", {
      commandId: "cmd-1",
      title: "Fix JSON",
      name: "settings.json",
      mode: "repair_review",
      requirement: "Normalize whitespace",
      source: '{"a": 1  }',
    })) as { id: string };
    expect(replay.id).toBe(first.id);

    const accepted = (await dispatch(data, "local.update", {
      commandId: "cmd-2",
      id: first.id,
      revision: first.revision,
      action: "accept",
      digest: first.current.digest,
    })) as { state: string };
    expect(accepted.state).toBe("accepted");
  });

  it("serves JSON-RPC 2.0 over a private Unix Domain Socket", async () => {
    const data = makeTmp();
    const srv = await startUnixServer(data);
    try {
      const response = await new Promise<{
        result?: { transport?: string; mode?: string };
      }>((resolve, reject) => {
        const client = createConnection(srv.socketPath);
        let buf = "";
        client.setEncoding("utf8");
        client.on("connect", () => {
          client.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "system.status",
              params: {},
            }) + "\n",
          );
        });
        client.on("data", (chunk: string) => {
          buf += chunk;
          if (buf.includes("\n")) {
            client.end();
            resolve(JSON.parse(buf.trim()));
          }
        });
        client.on("error", reject);
      });
      expect(response.result?.transport).toBe("unix-socket");
      expect(response.result?.mode).toBe("local");
    } finally {
      await srv.close();
    }
  });
});
