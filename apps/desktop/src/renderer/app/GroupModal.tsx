import { useState } from "react";
import { FolderOpen, Plus, Settings2, Trash2 } from "lucide-react";
import {
  roleLabels,
  type AgentConnection,
  type AgentRole,
  type Group,
  type GroupMemberDraft,
  type RoleSpec,
} from "./model";

export function GroupEditor({
  initial,
  agents,
  roles,
  busy,
  onPickWorkspace,
  onManageAgents,
  onManageRoles,
  onSubmit,
  onCancel,
}: {
  initial?: Group;
  agents: AgentConnection[];
  roles?: RoleSpec[];
  busy: boolean;
  onPickWorkspace: () => Promise<string>;
  onManageAgents: () => void;
  onManageRoles?: () => void;
  onSubmit: (params: {
    name: string;
    workspacePath: string;
    description: string;
    members: GroupMemberDraft[];
  }) => Promise<void>;
  onCancel: () => void;
}) {
  const builtinRoles = (roles || []).filter((r) => r.source === "builtin");
  const customRoles = (roles || []).filter((r) => r.source === "custom");
  const hasDynamicRoles = builtinRoles.length > 0 || customRoles.length > 0;
  const defaultAgentId =
    agents.find((a) => a.status === "available")?.id || agents[0]?.id || "";
  const [name, setName] = useState(initial?.name || "");
  const [workspacePath, setWorkspacePath] = useState(
    initial?.workspacePath || "",
  );
  const [description, setDescription] = useState(initial?.description || "");
  const [members, setMembers] = useState<GroupMemberDraft[]>(() =>
    initial?.members.length
      ? initial.members.map((m) => ({
          id: m.id,
          displayName: m.displayName,
          role: m.role,
          agentId: m.agentId,
        }))
      : [
          {
            displayName: "开发者",
            role: "developer",
            agentId: defaultAgentId,
          },
          {
            displayName: "代码评审者",
            role: "code_reviewer",
            agentId: defaultAgentId,
          },
        ],
  );
  const [error, setError] = useState("");

  const updateMember = (idx: number, patch: Partial<GroupMemberDraft>) => {
    setMembers((prev) =>
      prev.map((m, i) => (i === idx ? { ...m, ...patch } : m)),
    );
    setError("");
  };

  const addMember = () => {
    setMembers((prev) => [
      ...prev,
      {
        displayName: `成员 ${prev.length + 1}`,
        role: "general",
        agentId: defaultAgentId,
      },
    ]);
    setError("");
  };

  const removeMember = (idx: number) => {
    setMembers((prev) => prev.filter((_, i) => i !== idx));
    setError("");
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setError("请填写群聊名称");
      return;
    }
    if (members.length === 0) {
      setError("请至少添加一名 AI 成员");
      return;
    }
    const seen = new Set<string>();
    for (const m of members) {
      const display = m.displayName.trim();
      if (!display) {
        setError("每位成员都需要填写显示名");
        return;
      }
      if (seen.has(display.toLowerCase())) {
        setError(`成员显示名重复：${display}`);
        return;
      }
      seen.add(display.toLowerCase());
      if (!m.agentId) {
        setError(`成员「${display}」尚未绑定 Agent 连接`);
        return;
      }
      if (!m.role) {
        setError(`成员「${display}」尚未分配角色`);
        return;
      }
    }
    setError("");
    await onSubmit({
      name: name.trim(),
      workspacePath: workspacePath.trim(),
      description: description.trim(),
      members: members.map((m) => ({
        ...m,
        displayName: m.displayName.trim(),
      })),
    });
  };

  return (
    <div className="group-editor">
      <label>
        群聊名称
        <input
          aria-label="群聊名称"
          value={name}
          placeholder="例如：并发 Bug 修复小组"
          onChange={(e) => {
            setName(e.target.value);
            setError("");
          }}
        />
      </label>

      <label>
        关联项目目录（可选，用于真实读写代码与运行测试）
        <div className="inline-input">
          <input
            aria-label="项目目录"
            value={workspacePath}
            placeholder="/path/to/isolated-project"
            onChange={(e) => setWorkspacePath(e.target.value)}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void onPickWorkspace().then((p) => {
                if (p) setWorkspacePath(p);
              })
            }
          >
            <FolderOpen size={14} />
            选择目录
          </button>
        </div>
      </label>

      <label>
        群聊说明（可选）
        <input
          aria-label="群聊说明"
          value={description}
          placeholder="描述这个协作群的目标与约定"
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>

      <div className="members-header">
        <b>群内 AI 成员（{members.length}）</b>
        <div className="actions">
          {onManageRoles && (
            <button type="button" onClick={onManageRoles}>
              <Settings2 size={14} />
              管理角色
            </button>
          )}
          <button type="button" onClick={onManageAgents}>
            <Settings2 size={14} />
            配置 Agent
          </button>
          <button type="button" onClick={addMember}>
            <Plus size={14} />
            添加成员
          </button>
        </div>
      </div>

      {agents.length === 0 && (
        <div className="warning-banner">
          还没有可用的 Agent 连接。请先点击「配置 Agent」检测本机 Codex CLI
          或添加 API 连接，再为成员绑定。
        </div>
      )}

      <div className="member-rows">
        <div className="member-row-head">
          <span>显示名称（用于 @）</span>
          <span>角色分工</span>
          <span>绑定 Agent</span>
          <span />
        </div>
        {members.map((m, idx) => (
          <div className="member-row" key={m.id || idx}>
            <input
              aria-label={`成员 ${idx + 1} 名称`}
              value={m.displayName}
              placeholder="显示名"
              onChange={(e) =>
                updateMember(idx, { displayName: e.target.value })
              }
            />
            <select
              aria-label={`成员 ${idx + 1} 角色`}
              value={m.role}
              onChange={(e) =>
                updateMember(idx, { role: e.target.value as AgentRole })
              }
            >
              {hasDynamicRoles ? (
                <>
                  <optgroup label="系统内置基础角色">
                    {builtinRoles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                  </optgroup>
                  {customRoles.length > 0 && (
                    <optgroup label="自定义角色">
                      {customRoles.map((role) => (
                        <option key={role.id} value={role.id}>
                          {role.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </>
              ) : (
                Object.keys(roleLabels)
                  .filter((k) => k !== "reviewer")
                  .map((role) => (
                    <option key={role} value={role}>
                      {roleLabels[role]}
                    </option>
                  ))
              )}
            </select>
            <select
              aria-label={`成员 ${idx + 1} Agent`}
              value={m.agentId}
              onChange={(e) => updateMember(idx, { agentId: e.target.value })}
            >
              <option value="">选择 Agent 连接…</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}（
                  {a.status === "available"
                    ? "可用"
                    : a.status === "needs_login"
                      ? "需登录"
                      : "未验证"}
                  ）
                </option>
              ))}
            </select>
            <button
              type="button"
              className="danger"
              aria-label={`删除成员 ${idx + 1}`}
              disabled={members.length <= 1}
              onClick={() => removeMember(idx)}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>

      {error && <p className="form-error">{error}</p>}

      <div className="actions">
        <button type="button" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => void handleSave()}
        >
          {initial ? "保存群聊" : "创建群聊"}
        </button>
      </div>
    </div>
  );
}
