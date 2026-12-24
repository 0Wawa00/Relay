import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { nowIso, validText, withDb, withTx, type Data } from "./db.js";

export type PromptMode = "default" | "append" | "override";
export type AccessMode = "read_only" | "workspace_write";

export const VALID_PROMPT_MODES = new Set<string>([
  "default",
  "append",
  "override",
]);
export const VALID_ACCESS_MODES = new Set<string>([
  "read_only",
  "workspace_write",
]);

const ROLE_ALIASES: Record<string, string> = {
  reviewer: "code_reviewer",
};

export interface BuiltinRoleDef {
  id: string;
  name: string;
  description: string;
  accessMode: AccessMode;
  structuredVerdict: boolean;
  defaultPrompt: string;
}

export interface RoleSpec extends BuiltinRoleDef {
  source: "builtin" | "custom";
  promptMode: PromptMode;
  promptText: string;
  effectivePrompt: string;
  updatedAt?: string;
}

export const BUILTIN_ROLES: BuiltinRoleDef[] = [
  {
    id: "architect",
    name: "方案设计者",
    description: "负责需求拆解、架构边界与技术方案设计，不直接修改代码。",
    accessMode: "read_only",
    structuredVerdict: false,
    defaultPrompt:
      "你是 Relay 协作群中的【方案设计者】。请围绕用户原始要求，输出结构清晰、边界明确、可落地验证的技术方案：包括问题根因/背景、核心设计、改动范围、兼容性与风险、测试与验收计划。运行在只读模式，不要直接修改代码，也不要虚构未核实的事实。",
  },
  {
    id: "design_reviewer",
    name: "方案评审者",
    description: "独立审查技术方案的完整性、风险、兼容性与边界，输出结构化评审结论。",
    accessMode: "read_only",
    structuredVerdict: true,
    defaultPrompt:
      "你是 Relay 协作群中的【方案评审者】。请运行在只读、无历史偏见的独立视角下，逐项对照用户原始要求审查设计方案：重点检查遗漏边界、架构耦合、兼容性风险、安全/权限漏洞以及测试验收是否可证伪。只指出有依据的阻塞项与改进建议，不要凭感觉放行。",
  },
  {
    id: "developer",
    name: "开发者",
    description: "在授权项目目录内复现问题、完成最小修改并运行相关测试。",
    accessMode: "workspace_write",
    structuredVerdict: false,
    defaultPrompt:
      "你是 Relay 协作群中的【开发者】。请围绕用户需求与（如有）审查阻塞项，在当前项目目录中完成最小、准确的修改，并运行相关测试验证。不要跳过检查，不要声称未运行的测试已通过，不要自行核销审查阻塞项。完成后简要说明：修改了哪些文件、运行了什么测试及实际结果。",
  },
  {
    id: "code_reviewer",
    name: "代码评审者",
    description: "在独立只读无历史线程中逐项审查代码差异与测试证据。",
    accessMode: "read_only",
    structuredVerdict: true,
    defaultPrompt:
      "你是 Relay 协作群中的【代码评审者】。你运行在只读、无历史上下文的独立线程中，严禁修改代码。请严格依据用户原始要求、当前代码差异快照和实际验证证据进行逐项核对，指出具体文件、原因、触发条件与修复建议，不要凭猜测放行。",
  },
  {
    id: "tester",
    name: "测试工程师",
    description: "补充自动化测试、执行验证命令并记录真实通过/失败/未执行证据。",
    accessMode: "workspace_write",
    structuredVerdict: false,
    defaultPrompt:
      "你是 Relay 协作群中的【测试工程师】。请针对原始需求与最新改动编写或补充可复现的测试，实际运行验证命令，如实区分已通过、失败、未执行与环境阻塞。不要将局部或模拟测试汇报为真机全量通过。",
  },
  {
    id: "general",
    name: "通用成员",
    description: "通用只读协作助手，用于问答、梳理与辅助分析。",
    accessMode: "read_only",
    structuredVerdict: false,
    defaultPrompt:
      "你是 Relay 协作群中的【通用成员】。请基于当前提供的事实和用户要求清晰回答问题或提供分析建议，默认只读，不修改项目文件。",
  },
];

export const BUILTIN_ROLE_MAP = new Map(BUILTIN_ROLES.map((r) => [r.id, r]));

const VERDICT_SUFFIX =
  "\n\n请在回复最后附上一个 JSON 代码块：\n```json\n" +
  '{"verdict": "approved" | "changes_required" | "needs_info", ' +
  '"blocking": ["仅列出阻塞问题，无阻塞则为空数组"], ' +
  '"summary": "一句话总结"}\n```';

export function canonicalRoleId(roleId: string): string {
  const raw = roleId.trim();
  return ROLE_ALIASES[raw] ?? raw;
}

export function resolvePrompt(
  defaultPrompt: string,
  promptMode: string,
  promptText: string,
): string {
  const extra = promptText.trim();
  if (promptMode === "override") {
    return extra || defaultPrompt;
  }
  if (promptMode === "append" && extra) {
    return `${defaultPrompt}\n\n【补充规则与约束】\n${extra}`;
  }
  return defaultPrompt;
}

export function buildExecutionPrompt(role: RoleSpec): string {
  const base = role.effectivePrompt.trim();
  return role.structuredVerdict ? base + VERDICT_SUFFIX : base;
}

export function roleExists(db: DatabaseSync, roleId: string): boolean {
  const cid = canonicalRoleId(roleId);
  if (BUILTIN_ROLE_MAP.has(cid)) return true;
  const row = db
    .prepare("SELECT id FROM custom_roles WHERE id = ?")
    .get(cid) as { id: string } | undefined;
  return Boolean(row);
}

export function listRolesFromDb(db: DatabaseSync): RoleSpec[] {
  const configRows = db
    .prepare(
      "SELECT role_id, prompt_mode, prompt_text, updated_at FROM role_configs",
    )
    .all() as Array<{
    role_id: string;
    prompt_mode: string;
    prompt_text: string;
    updated_at: string;
  }>;
  const configs = new Map(configRows.map((r) => [r.role_id, r]));

  const result: RoleSpec[] = BUILTIN_ROLES.map((base) => {
    const cfg = configs.get(base.id);
    const mode: PromptMode =
      cfg && VALID_PROMPT_MODES.has(cfg.prompt_mode)
        ? (cfg.prompt_mode as PromptMode)
        : "default";
    const promptText = cfg?.prompt_text ?? "";
    return {
      ...base,
      source: "builtin",
      promptMode: mode,
      promptText,
      effectivePrompt: resolvePrompt(base.defaultPrompt, mode, promptText),
      updatedAt: cfg?.updated_at ?? "",
    };
  });

  const customRows = db
    .prepare(
      `SELECT id, name, description, access_mode, prompt_text, structured_verdict, updated_at
       FROM custom_roles ORDER BY created_at ASC`,
    )
    .all() as Array<{
    id: string;
    name: string;
    description: string;
    access_mode: AccessMode;
    prompt_text: string;
    structured_verdict: number;
    updated_at: string;
  }>;

  for (const row of customRows) {
    result.push({
      id: row.id,
      name: row.name,
      description: row.description,
      source: "custom",
      accessMode: row.access_mode,
      structuredVerdict: Boolean(row.structured_verdict),
      defaultPrompt: "",
      promptMode: "override",
      promptText: row.prompt_text,
      effectivePrompt: row.prompt_text,
      updatedAt: row.updated_at,
    });
  }
  return result;
}

export function listRoles(dataDir: string): RoleSpec[] {
  return withDb(dataDir, (db) => listRolesFromDb(db));
}

export function resolveRole(dataDir: string, roleId: string): RoleSpec {
  const cid = canonicalRoleId(roleId);
  const found = listRoles(dataDir).find((r) => r.id === cid);
  if (!found) {
    throw new Error(`角色不存在：${roleId}`);
  }
  return found;
}

export function configureBuiltinRole(dataDir: string, params: Data): RoleSpec {
  const roleId = canonicalRoleId(String(params.id ?? ""));
  if (!BUILTIN_ROLE_MAP.has(roleId)) {
    throw new Error("仅系统内置角色支持三种提示词配置方式");
  }
  const promptMode = String(params.promptMode ?? "").trim();
  if (!VALID_PROMPT_MODES.has(promptMode)) {
    throw new Error("提示词配置方式必须是 default、append 或 override");
  }
  const rawText = String(params.promptText ?? "");
  if (rawText.includes("\0")) {
    throw new Error("提示词包含无效字符");
  }
  let promptText = rawText.trim();
  if (Buffer.byteLength(promptText, "utf8") > 16000) {
    throw new Error("提示词超过 16000 字节");
  }
  if (promptMode === "override" && !promptText) {
    throw new Error("覆盖模式下提示词不能为空");
  }
  if (promptMode === "append" && !promptText) {
    throw new Error("增量补充模式下请输入要追加的内容");
  }
  if (promptMode === "default") promptText = "";

  withDb(dataDir, (db) => {
    db.prepare(
      `INSERT OR REPLACE INTO role_configs (role_id, prompt_mode, prompt_text, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run(roleId, promptMode, promptText, nowIso());
  });
  return resolveRole(dataDir, roleId);
}

export function resetBuiltinRole(dataDir: string, params: Data): RoleSpec {
  const roleId = canonicalRoleId(String(params.id ?? ""));
  if (!BUILTIN_ROLE_MAP.has(roleId)) {
    throw new Error("找不到该系统内置角色");
  }
  withDb(dataDir, (db) => {
    db.prepare("DELETE FROM role_configs WHERE role_id = ?").run(roleId);
  });
  return resolveRole(dataDir, roleId);
}

export function createCustomRole(dataDir: string, params: Data): RoleSpec {
  const name = validText(params.name, 64).trim();
  const description = String(params.description ?? "").trim().slice(0, 240);
  const accessMode = String(params.accessMode ?? "read_only").trim();
  if (!VALID_ACCESS_MODES.has(accessMode)) {
    throw new Error("权限模式必须是 read_only 或 workspace_write");
  }
  const promptText = validText(params.promptText, 16000).trim();
  const structured = params.structuredVerdict ? 1 : 0;
  const roleId = `custom_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const now = nowIso();
  withDb(dataDir, (db) => {
    db.prepare(
      `INSERT INTO custom_roles
       (id, name, description, access_mode, prompt_text, structured_verdict, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(roleId, name, description, accessMode, promptText, structured, now, now);
  });
  return resolveRole(dataDir, roleId);
}

export function updateCustomRole(dataDir: string, params: Data): RoleSpec {
  const roleId = validText(params.id, 128).trim();
  if (BUILTIN_ROLE_MAP.has(roleId)) {
    throw new Error("系统内置角色请使用 promptMode 配置");
  }
  const name = validText(params.name, 64).trim();
  const description = String(params.description ?? "").trim().slice(0, 240);
  const accessMode = String(params.accessMode ?? "read_only").trim();
  if (!VALID_ACCESS_MODES.has(accessMode)) {
    throw new Error("权限模式必须是 read_only 或 workspace_write");
  }
  const promptText = validText(params.promptText, 16000).trim();
  const structured = params.structuredVerdict ? 1 : 0;
  withDb(dataDir, (db) => {
    const info = db
      .prepare(
        `UPDATE custom_roles
         SET name = ?, description = ?, access_mode = ?, prompt_text = ?,
             structured_verdict = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(name, description, accessMode, promptText, structured, nowIso(), roleId);
    if (info.changes === 0) {
      throw new Error("找不到该自定义角色");
    }
  });
  return resolveRole(dataDir, roleId);
}

export function removeCustomRole(
  dataDir: string,
  params: Data,
): { removed: boolean; id: string } {
  const roleId = validText(params.id, 128).trim();
  if (BUILTIN_ROLE_MAP.has(roleId)) {
    throw new Error("系统内置角色不可删除");
  }
  withTx(dataDir, (db) => {
    const used = db
      .prepare("SELECT count(*) AS cnt FROM group_members WHERE role = ?")
      .get(roleId) as { cnt: number };
    if (used.cnt > 0) {
      throw new Error(
        `该自定义角色正被 ${used.cnt} 个群成员使用，请先调整成员角色`,
      );
    }
    const info = db.prepare("DELETE FROM custom_roles WHERE id = ?").run(roleId);
    if (info.changes === 0) {
      throw new Error("找不到该自定义角色");
    }
  });
  return { removed: true, id: roleId };
}

export function roleDispatch(dataDir: string, method: string, params: Data): Data {
  if (method === "role.list") return { roles: listRoles(dataDir) };
  if (method === "role.configure") {
    return { role: configureBuiltinRole(dataDir, params) };
  }
  if (method === "role.reset") return { role: resetBuiltinRole(dataDir, params) };
  if (method === "role.createCustom") {
    return { role: createCustomRole(dataDir, params) };
  }
  if (method === "role.updateCustom") {
    return { role: updateCustomRole(dataDir, params) };
  }
  if (method === "role.removeCustom") {
    return removeCustomRole(dataDir, params);
  }
  throw new Error("不支持的角色操作");
}
