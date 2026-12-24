import type { Mode } from "../../../../../contracts/generated/relay";
export type Draft = {
  name: string;
  title: string;
  mode: Mode;
  requirement: string;
  source: string;
};
export const states = {
  paused: "已暂停",
  pending: "待验收",
  blocked: "有阻塞",
  returned: "已退回",
  accepted: "已完成",
  cancelled: "已终止",
};
export type Row = {
  id: string;
  title: string;
  name: string;
  state: keyof typeof states;
};
export type Task = Row &
  Omit<Draft, "source"> & {
    issues: {
      id: number;
      version: number;
      message: string;
      evidence: string;
    }[];
    revision: number;
    versions: string[];
    diff: string[];
    current: {
      source: string;
      digest: string;
      findings: {
        line: number;
        message: string;
        blocking: boolean;
        code: string;
      }[];
    };
    events: { actor: string; at: string; version: number; message: string }[];
  };
export type AgentKind =
  | "codex_desktop"
  | "codex_cli"
  | "antigravity_desktop"
  | "antigravity_cli"
  | "openai_compat";
export type AgentStatus =
  | "available"
  | "needs_login"
  | "unavailable"
  | "unverified"
  | "error";
export type AgentRole = string;
export type PromptMode = "default" | "append" | "override";
export type RoleAccessMode = "read_only" | "workspace_write";

export const agentKindLabels: Record<AgentKind, string> = {
  codex_desktop: "Codex 原生应用",
  codex_cli: "Codex CLI",
  antigravity_desktop: "Antigravity 原生应用",
  antigravity_cli: "Antigravity CLI",
  openai_compat: "OpenAI 兼容 API",
};

export const agentStatusLabels: Record<AgentStatus, string> = {
  available: "可用",
  needs_login: "需登录",
  unavailable: "不可用",
  unverified: "未验证",
  error: "异常",
};

export const promptModeLabels: Record<PromptMode, string> = {
  default: "默认系统提示词",
  append: "系统提示词基础上增量补充",
  override: "覆盖系统提示词",
};

export const accessModeLabels: Record<RoleAccessMode, string> = {
  read_only: "只读",
  workspace_write: "可写项目目录",
};

export const roleLabels: Record<string, string> = {
  architect: "方案设计者",
  design_reviewer: "方案评审者",
  developer: "开发者",
  code_reviewer: "代码评审者",
  reviewer: "代码评审者",
  tester: "测试工程师",
  general: "通用成员",
};

export type RoleSpec = {
  id: string;
  name: string;
  description: string;
  source: "builtin" | "custom";
  accessMode: RoleAccessMode;
  structuredVerdict: boolean;
  defaultPrompt: string;
  promptMode: PromptMode;
  promptText: string;
  effectivePrompt: string;
  updatedAt?: string;
};

export type AgentDiagnostics = {
  appInstalled?: boolean;
  appPath?: string;
  appVersion?: string;
  appRunning?: boolean;
  socketPath?: string;
  socketState?: "present" | "dangling" | "missing";
  daemonStatus?: string;
  daemonVersion?: string;
  handshakeOk?: boolean;
  canStartDaemon?: boolean;
};

export type DetectedAgent = {
  kind: AgentKind;
  mode?: "native" | "cli";
  name: string;
  endpoint: string;
  model: string;
  status: AgentStatus;
  detail: string;
  found: boolean;
  iconDataUrl?: string;
  diagnostics?: AgentDiagnostics;
};

export type AgentConnection = {
  id: string;
  name: string;
  kind: AgentKind;
  endpoint: string;
  model: string;
  hasSecret: boolean;
  status: AgentStatus;
  detail: string;
  checkedAt: string;
  createdAt: string;
  iconDataUrl?: string;
};

export type GroupMemberDraft = {
  id?: string;
  displayName: string;
  role: AgentRole;
  agentId: string;
  promptMode?: "" | PromptMode;
  promptText?: string;
  sessionId?: string;
};

export type GroupMember = {
  id: string;
  displayName: string;
  role: AgentRole;
  roleName?: string;
  roleSource?: "builtin" | "custom";
  roleAccessMode?: RoleAccessMode;
  rolePromptMode?: PromptMode;
  promptMode?: "" | PromptMode;
  promptText?: string;
  sessionId?: string;
  structuredVerdict?: boolean;
  agentId: string;
  sortOrder: number;
  createdAt: string;
  agentName: string;
  agentKind: AgentKind | "";
  agentModel: string;
  agentStatus: AgentStatus;
  agentDetail: string;
};

export type ChatMode = "chat" | "repair_review" | "review_once";

export type GroupMessage = {
  id: string;
  groupId: string;
  senderKind: "user" | "agent" | "system";
  memberId: string;
  memberName: string;
  role: string;
  content: string;
  status: "sent" | "queued" | "running" | "succeeded" | "failed" | "cancelled";
  runId: string;
  mode: ChatMode;
  verdict: "" | "approved" | "changes_required" | "needs_info";
  diffText: string;
  error: string;
  createdAt: string;
  updatedAt: string;
};

export type GroupRun = {
  id: string;
  groupId: string;
  controlEpoch: number;
  state:
    | "running"
    | "paused"
    | "stopped"
    | "awaiting_accept"
    | "accepted"
    | "failed";
  mode: ChatMode;
  requirement: string;
  round: number;
  maxRounds: number;
  activeMemberId: string;
  latestDiff: string;
  latestVerdict: string;
  createdAt: string;
  updatedAt: string;
};

export type Group = {
  id: string;
  name: string;
  workspacePath: string;
  description: string;
  revision: number;
  createdAt: string;
  members: GroupMember[];
};

declare global {
  interface Window {
    relay: {
      status(): Promise<{ runtime?: string; python?: string; mode?: string; transport?: string }>;
      remove(id: string, revision: number): Promise<void>;
      list(): Promise<{ tasks: Row[] }>;
      get(id: string, index: number): Promise<Task>;
      create(params: Draft & { commandId: string }): Promise<Task>;
      update(params: Record<string, unknown>): Promise<Task>;
      save(name: string, source: string): Promise<boolean>;
      pickWorkspace(): Promise<string>;
      detectAgents(): Promise<{ detected: DetectedAgent[] }>;
      listAgents(): Promise<{ agents: AgentConnection[] }>;
      saveAgent(params: {
        id?: string;
        name: string;
        kind: AgentKind;
        endpoint: string;
        model?: string;
        apiKey?: string;
        clearSecret?: boolean;
      }): Promise<{ agent: AgentConnection }>;
      removeAgent(id: string): Promise<{ removed: boolean; id: string }>;
      testAgent(id: string): Promise<{ agent: AgentConnection }>;
      startCodexDaemon(): Promise<{
        probe: {
          status: AgentStatus;
          detail: string;
          endpoint: string;
          diagnostics: AgentDiagnostics;
        };
      }>;
      bindAntigravitySession(
        conversationId: string,
        workspacePath: string,
      ): Promise<{
        binding: {
          conversationId: string;
          workspaceUris: string[];
          transcriptPath: string;
        };
      }>;
      listRoles(): Promise<{ roles: RoleSpec[] }>;
      configureRole(params: {
        id: string;
        promptMode: PromptMode;
        promptText: string;
      }): Promise<{ role: RoleSpec }>;
      resetRole(id: string): Promise<{ role: RoleSpec }>;
      createCustomRole(params: {
        name: string;
        description: string;
        accessMode: RoleAccessMode;
        promptText: string;
        structuredVerdict: boolean;
      }): Promise<{ role: RoleSpec }>;
      updateCustomRole(params: {
        id: string;
        name: string;
        description: string;
        accessMode: RoleAccessMode;
        promptText: string;
        structuredVerdict: boolean;
      }): Promise<{ role: RoleSpec }>;
      removeCustomRole(id: string): Promise<{ removed: boolean; id: string }>;
      listGroups(): Promise<{ groups: Group[] }>;
      getGroup(id: string): Promise<{ group: Group }>;
      createGroup(params: {
        name: string;
        workspacePath: string;
        description?: string;
        members: GroupMemberDraft[];
      }): Promise<{ group: Group }>;
      updateGroup(params: {
        id: string;
        revision: number;
        name: string;
        workspacePath: string;
        description?: string;
        members: GroupMemberDraft[];
      }): Promise<{ group: Group }>;
      removeGroup(id: string): Promise<{ removed: boolean; id: string }>;
      chatState(groupId: string): Promise<{
        group: Group;
        messages: GroupMessage[];
        activeRun: GroupRun | null;
      }>;
      chatSend(params: {
        groupId: string;
        content: string;
        mode: ChatMode;
      }): Promise<{
        message: GroupMessage;
        run: GroupRun | null;
        targets: string[];
      }>;
      chatStop(runId: string): Promise<{ run: GroupRun }>;
      chatPause(runId: string): Promise<{ run: GroupRun }>;
      chatResume(runId: string): Promise<{ run: GroupRun }>;
      chatAccept(runId: string): Promise<{ run: GroupRun }>;
    };
  }
}
export const blank: Draft = {
  name: "",
  title: "",
  mode: "repair_review",
  requirement: "",
  source: "",
};
export const example: Draft = {
  name: "settings.json",
  title: "整理导出配置",
  mode: "repair_review",
  requirement: "检查 JSON 结构，保留所有配置项，清理行尾空白并补齐末尾换行。",
  source:
    '{\n  "export": {  \n    "format": "csv",\n    "includeHeader": true  \n  }\n}',
};
export function handoff(t: Task, n: number) {
  return [
    `任务：${t.title}`,
    `要求：${t.requirement}`,
    `文件：${t.name} · A${n}`,
    t.mode === "review_once"
      ? "只审查，不修改。请列出问题、依据和验证方法。"
      : "请给出修复后的完整文件和验证说明。",
    ...t.issues
      .filter((i) => !i.evidence)
      .map((i) => `待处理 F${i.id}：${i.message}`),
    ...t.current.findings.map((f) => `L${f.line} ${f.message}`),
    "--- 文件内容 ---",
    t.current.source,
  ].join("\n");
}
