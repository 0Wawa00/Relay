import { useState } from "react";
import { FolderOpen, Plus, Settings2, SlidersHorizontal, Trash2 } from "lucide-react";
import {
  roleLabels,
  type AgentConnection,
  type AgentRole,
  type Group,
  type GroupMemberDraft,
  type PromptMode,
  type RoleSpec,
} from "./model";

const sessionPromptModeLabels: Record<"" | PromptMode, string> = {
  "": "继承全局",
  default: "默认系统提示词",
  append: "增量补充",
  override: "覆盖提示词",
};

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
  const [openPromptIdx, setOpenPromptIdx] = useState<number | null>(null);
  const [members, setMembers] = useState<GroupMemberDraft[]>(() =>
    initial?.members.length
      ? initial.members.map((m) => ({
          id: m.id,
          displayName: m.displayName,
          role: m.role,
          agentId: m.agentId,
          promptMode: m.promptMode || "",
          promptText: m.promptText || "",
          sessionId: m.sessionId || "",
        }))
      : [
          {
            displayName: "开发者",
            role: "developer",
            agentId: defaultAgentId,
            promptMode: "",
            promptText: "",
          },
          {
            displayName: "代码评审者",
            role: "code_reviewer",
            agentId: defaultAgentId,
            promptMode: "",
            promptText: "",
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
        promptMode: "",
        promptText: "",
      },
    ]);
    setError("");
  };

  const removeMember = (idx: number) => {
    setMembers((prev) => prev.filter((_, i) => i !== idx));
    if (openPromptIdx === idx) setOpenPromptIdx(null);
    setError("");
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setError("请填写群聊名称");
      return;
    }
    if (members.length === 0) {
      setError("请至少添加一名成员");
      return;
    }
    const seen = new Set<string>();
    for (const m of members) {
      const display = m.displayName.trim();
      if (!display) {
        setError("成员名称不能为空");
        return;
      }
      if (seen.has(display.toLowerCase())) {
        setError(`成员名称重复：${display}`);
        return;
      }
      seen.add(display.toLowerCase());
      if (!m.agentId) {
        setError(`「${display}」未绑定 Agent`);
        return;
      }
      if (
        (m.promptMode === "append" || m.promptMode === "override") &&
        !(m.promptText || "").trim()
      ) {
        setError(`「${display}」的提示词不能为空`);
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
        promptMode: m.promptMode || "",
        promptText:
          m.promptMode === "append" || m.promptMode === "override"
            ? (m.promptText || "").trim()
            : "",
      })),
    });
  };

  return (
    <div className="group-editor">
      <div className="form-grid-2">
        <label>
          群聊名称
          <input
            aria-label="群聊名称"
            value={name}
            placeholder="例如：Bug 修复小组"
            onChange={(e) => {
              setName(e.target.value);
              setError("");
            }}
          />
        </label>
        <label>
          备注（可选）
          <input
            aria-label="群聊说明"
            value={description}
            placeholder="简短备注"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
      </div>

      <label>
        项目目录
        <div className="inline-input">
          <input
            aria-label="项目目录"
            value={workspacePath}
            placeholder="可选，用于读写代码"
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
            选择
          </button>
        </div>
      </label>

      <div className="members-header">
        <b>成员（{members.length}）</b>
        <div className="actions">
          {onManageRoles && (
            <button type="button" onClick={onManageRoles}>
              <Settings2 size={14} />
              全局角色
            </button>
          )}
          <button type="button" onClick={onManageAgents}>
            <Settings2 size={14} />
            Agent
          </button>
          <button type="button" onClick={addMember}>
            <Plus size={14} />
            添加
          </button>
        </div>
      </div>

      {agents.length === 0 && (
        <div className="warning-banner">尚未连接 Agent，请先配置</div>
      )}

      <div className="member-rows">
        <div className="member-row-head">
          <span>名称（@）</span>
          <span>角色</span>
          <span>Agent</span>
          <span>提示词</span>
          <span />
        </div>
        {members.map((m, idx) => {
          const hasOverride = Boolean(m.promptMode);
          const isOpen = openPromptIdx === idx;
          return (
            <div className="member-row-wrap" key={m.id || idx}>
              <div className="member-row">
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
                      <optgroup label="内置角色">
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
                  onChange={(e) =>
                    updateMember(idx, { agentId: e.target.value })
                  }
                >
                  <option value="">选择 Agent…</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={hasOverride || isOpen ? "chip-on" : ""}
                  aria-label={`配置成员 ${idx + 1} 提示词`}
                  onClick={() => setOpenPromptIdx(isOpen ? null : idx)}
                >
                  <SlidersHorizontal size={13} />
                  {hasOverride ? "已自定义" : "全局"}
                </button>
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
              {isOpen && (
                <div className="member-prompt-box">
                  <div className="row">
                    <div className="mode-row">
                      {(["", "default", "append", "override"] as const).map(
                        (pm) => (
                          <button
                            type="button"
                            key={pm || "inherit"}
                            className={
                              (m.promptMode || "") === pm ? "on" : ""
                            }
                            onClick={() => updateMember(idx, { promptMode: pm })}
                          >
                            {sessionPromptModeLabels[pm]}
                          </button>
                        ),
                      )}
                    </div>
                    <span className="pill">仅本群生效</span>
                  </div>
                  {(m.promptMode === "append" ||
                    m.promptMode === "override") && (
                    <textarea
                      rows={3}
                      aria-label={`成员 ${idx + 1} 群聊提示词`}
                      value={m.promptText || ""}
                      placeholder={
                        m.promptMode === "append"
                          ? "追加的提示词规则…"
                          : "覆盖后的提示词…"
                      }
                      onChange={(e) =>
                        updateMember(idx, { promptText: e.target.value })
                      }
                    />
                  )}
                  {agents.find((a) => a.id === m.agentId)?.kind ===
                    "antigravity_desktop" && (
                    <label>
                      Antigravity 会话 ID（可选，留空则新建）
                      <input
                        aria-label={`成员 ${idx + 1} 会话 ID`}
                        value={m.sessionId || ""}
                        placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                        onChange={(e) =>
                          updateMember(idx, { sessionId: e.target.value })
                        }
                      />
                    </label>
                  )}
                </div>
              )}
            </div>
          );
        })}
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
          {initial ? "保存" : "创建群聊"}
        </button>
      </div>
    </div>
  );
}
