import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { nowIso, validText, withDb, withTx, type Data } from "./db.js";
import {
  BUILTIN_ROLE_MAP,
  VALID_PROMPT_MODES,
  canonicalRoleId,
  roleExists,
} from "./roles.js";

interface ValidatedMember {
  id: string;
  displayName: string;
  role: string;
  agentId: string;
  promptMode: string;
  promptText: string;
  sessionId: string;
  sortOrder: number;
}

function normalizeWorkspacePath(raw: unknown): string {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (value.includes("\0")) {
    throw new Error("项目路径无效");
  }
  const resolved = resolve(value);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error(`项目目录不存在：${value}`);
  }
  return resolved;
}

function validateMembers(db: DatabaseSync, rawMembers: unknown): ValidatedMember[] {
  if (!Array.isArray(rawMembers) || rawMembers.length === 0) {
    throw new Error("请至少添加一名 AI 成员");
  }
  if (rawMembers.length > 12) {
    throw new Error("每个群聊最多支持 12 名 AI 成员");
  }
  const seen = new Set<string>();
  const validated: ValidatedMember[] = [];
  for (let idx = 0; idx < rawMembers.length; idx++) {
    const item = rawMembers[idx] as Data;
    if (!item || typeof item !== "object") {
      throw new Error("成员配置格式错误");
    }
    const displayName = validText(item.displayName, 64).trim();
    const key = displayName.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`成员显示名重复：${displayName}`);
    }
    seen.add(key);

    const role = canonicalRoleId(String(item.role ?? ""));
    if (!role || !roleExists(db, role)) {
      throw new Error(`成员「${displayName}」缺少有效角色`);
    }
    const agentId = String(item.agentId ?? "").trim();
    if (!agentId) {
      throw new Error(`成员「${displayName}」未绑定 Agent 连接`);
    }
    const agentRow = db
      .prepare("SELECT id FROM agent_connections WHERE id = ?")
      .get(agentId) as { id: string } | undefined;
    if (!agentRow) {
      throw new Error(`成员「${displayName}」绑定的 Agent 不存在`);
    }
    let promptMode = String(item.promptMode ?? "").trim();
    if (promptMode === "inherit") promptMode = "";
    if (promptMode && !VALID_PROMPT_MODES.has(promptMode)) {
      throw new Error(`成员「${displayName}」的提示词模式无效`);
    }
    const rawPrompt = String(item.promptText ?? "");
    if (rawPrompt.includes("\0")) {
      throw new Error(`成员「${displayName}」的提示词包含无效字符`);
    }
    let promptText = rawPrompt.trim();
    if (Buffer.byteLength(promptText, "utf8") > 16000) {
      throw new Error(`成员「${displayName}」的提示词超过 16000 字节`);
    }
    if ((promptMode === "append" || promptMode === "override") && !promptText) {
      throw new Error(`成员「${displayName}」的自定义提示词不能为空`);
    }
    if (promptMode === "" || promptMode === "default") {
      promptText = "";
    }
    const id =
      String(item.id ?? "").trim() || randomUUID().replaceAll("-", "");
    validated.push({
      id,
      displayName,
      role,
      agentId,
      promptMode,
      promptText,
      sessionId: String(item.sessionId ?? "").trim(),
      sortOrder: idx,
    });
  }
  return validated;
}

export function loadGroupFromDb(db: DatabaseSync, groupId: string): Data {
  const row = db
    .prepare(
      `SELECT id, name, workspace_path, description, revision, created_at
       FROM groups WHERE id = ?`,
    )
    .get(groupId) as
    | {
        id: string;
        name: string;
        workspace_path: string;
        description: string;
        revision: number;
        created_at: string;
      }
    | undefined;
  if (!row) {
    throw new Error("找不到该群聊");
  }

  const cfgRows = db
    .prepare("SELECT role_id, prompt_mode FROM role_configs")
    .all() as Array<{ role_id: string; prompt_mode: string }>;
  const roleConfigs = new Map(cfgRows.map((c) => [c.role_id, c.prompt_mode]));

  const customRows = db
    .prepare(
      "SELECT id, name, access_mode, structured_verdict FROM custom_roles",
    )
    .all() as Array<{
    id: string;
    name: string;
    access_mode: string;
    structured_verdict: number;
  }>;
  const customMap = new Map(customRows.map((c) => [c.id, c]));

  const memberRows = db
    .prepare(
      `SELECT m.id, m.display_name, m.role, m.agent_id, m.sort_order, m.created_at,
              m.prompt_mode, m.prompt_text, m.session_id,
              a.name AS agent_name, a.kind AS agent_kind, a.model AS agent_model,
              a.status AS agent_status, a.detail AS agent_detail
       FROM group_members m
       LEFT JOIN agent_connections a ON a.id = m.agent_id
       WHERE m.group_id = ?
       ORDER BY m.sort_order ASC, m.created_at ASC`,
    )
    .all(groupId) as Array<{
    id: string;
    display_name: string;
    role: string;
    agent_id: string;
    sort_order: number;
    created_at: string;
    prompt_mode: string;
    prompt_text: string;
    session_id: string;
    agent_name: string | null;
    agent_kind: string | null;
    agent_model: string | null;
    agent_status: string | null;
    agent_detail: string | null;
  }>;

  const members = memberRows.map((r) => {
    const cid = canonicalRoleId(r.role);
    const builtin = BUILTIN_ROLE_MAP.get(cid);
    const custom = customMap.get(cid);
    return {
      id: r.id,
      displayName: r.display_name,
      role: cid,
      roleName: builtin?.name ?? custom?.name ?? r.role,
      roleSource: builtin ? "builtin" : custom ? "custom" : "builtin",
      roleAccessMode: builtin?.accessMode ?? custom?.access_mode ?? "read_only",
      rolePromptMode: builtin
        ? (roleConfigs.get(cid) ?? "default")
        : "override",
      promptMode: r.prompt_mode || "",
      promptText: r.prompt_text || "",
      sessionId: r.session_id || "",
      structuredVerdict: builtin
        ? builtin.structuredVerdict
        : Boolean(custom?.structured_verdict),
      agentId: r.agent_id,
      sortOrder: r.sort_order,
      createdAt: r.created_at,
      agentName: r.agent_name || "未找到连接",
      agentKind: r.agent_kind || "",
      agentModel: r.agent_model || "",
      agentStatus: r.agent_status || "unavailable",
      agentDetail: r.agent_detail || "",
    };
  });

  return {
    id: row.id,
    name: row.name,
    workspacePath: row.workspace_path,
    description: row.description,
    revision: row.revision,
    createdAt: row.created_at,
    members,
  };
}

export function listGroups(dataDir: string): Data[] {
  return withDb(dataDir, (db) => {
    const ids = db
      .prepare("SELECT id FROM groups ORDER BY created_at DESC")
      .all() as Array<{ id: string }>;
    return ids.map((r) => loadGroupFromDb(db, r.id));
  });
}

export function getGroup(dataDir: string, params: Data): Data {
  const groupId = validText(params.id, 128).trim();
  return withDb(dataDir, (db) => loadGroupFromDb(db, groupId));
}

export function createGroup(dataDir: string, params: Data): Data {
  const name = validText(params.name, 120).trim();
  const workspacePath = normalizeWorkspacePath(params.workspacePath);
  const description = String(params.description ?? "").trim().slice(0, 500);
  const groupId = randomUUID().replaceAll("-", "");
  const now = nowIso();

  return withTx(dataDir, (db) => {
    const members = validateMembers(db, params.members);
    db.prepare(
      `INSERT INTO groups (id, name, workspace_path, description, revision, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`,
    ).run(groupId, name, workspacePath, description, now);
    const stmt = db.prepare(
      `INSERT INTO group_members
       (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const m of members) {
      stmt.run(
        m.id,
        groupId,
        m.displayName,
        m.role,
        m.agentId,
        m.promptMode,
        m.promptText,
        m.sessionId,
        m.sortOrder,
        now,
      );
    }
    return loadGroupFromDb(db, groupId);
  });
}

export function updateGroup(dataDir: string, params: Data): Data {
  const groupId = validText(params.id, 128).trim();
  const expectedRev = params.revision;
  const name = validText(params.name, 120).trim();
  const workspacePath = normalizeWorkspacePath(params.workspacePath);
  const description = String(params.description ?? "").trim().slice(0, 500);
  const now = nowIso();

  return withTx(dataDir, (db) => {
    const row = db
      .prepare("SELECT revision FROM groups WHERE id = ?")
      .get(groupId) as { revision: number } | undefined;
    if (!row) {
      throw new Error("找不到该群聊");
    }
    if (expectedRev !== undefined && row.revision !== expectedRev) {
      throw new Error("群聊已更新，请刷新后重试");
    }
    const members = validateMembers(db, params.members);
    db.prepare(
      `UPDATE groups
       SET name = ?, workspace_path = ?, description = ?, revision = revision + 1
       WHERE id = ?`,
    ).run(name, workspacePath, description, groupId);
    db.prepare("DELETE FROM group_members WHERE group_id = ?").run(groupId);
    const stmt = db.prepare(
      `INSERT INTO group_members
       (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const m of members) {
      stmt.run(
        m.id,
        groupId,
        m.displayName,
        m.role,
        m.agentId,
        m.promptMode,
        m.promptText,
        m.sessionId,
        m.sortOrder,
        now,
      );
    }
    return loadGroupFromDb(db, groupId);
  });
}

export function removeGroup(
  dataDir: string,
  params: Data,
): { removed: boolean; id: string } {
  const groupId = validText(params.id, 128).trim();
  withTx(dataDir, (db) => {
    db.prepare("DELETE FROM group_messages WHERE group_id = ?").run(groupId);
    db.prepare("DELETE FROM group_runs WHERE group_id = ?").run(groupId);
    db.prepare("DELETE FROM group_members WHERE group_id = ?").run(groupId);
    const info = db.prepare("DELETE FROM groups WHERE id = ?").run(groupId);
    if (info.changes === 0) {
      throw new Error("找不到该群聊");
    }
  });
  return { removed: true, id: groupId };
}

export function updateMemberSession(
  dataDir: string,
  memberId: string,
  sessionId: string,
): void {
  withDb(dataDir, (db) => {
    db.prepare("UPDATE group_members SET session_id = ? WHERE id = ?").run(
      sessionId.trim(),
      memberId,
    );
  });
}

export function groupDispatch(
  dataDir: string,
  method: string,
  params: Data,
): Data {
  if (method === "group.list") return { groups: listGroups(dataDir) };
  if (method === "group.get") return { group: getGroup(dataDir, params) };
  if (method === "group.create") return { group: createGroup(dataDir, params) };
  if (method === "group.update") return { group: updateGroup(dataDir, params) };
  if (method === "group.remove") return removeGroup(dataDir, params);
  throw new Error("不支持的群聊操作");
}
