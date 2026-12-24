import { useState } from "react";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import {
  accessModeLabels,
  promptModeLabels,
  type PromptMode,
  type RoleAccessMode,
  type RoleSpec,
} from "./model";

export function RolesPanel({
  roles,
  busy,
  onConfigure,
  onReset,
  onCreateCustom,
  onRemoveCustom,
}: {
  roles: RoleSpec[];
  busy: boolean;
  onConfigure: (params: {
    id: string;
    promptMode: PromptMode;
    promptText: string;
  }) => Promise<void>;
  onReset: (id: string) => Promise<void>;
  onCreateCustom: (params: {
    name: string;
    description: string;
    accessMode: RoleAccessMode;
    promptText: string;
    structuredVerdict: boolean;
  }) => Promise<void>;
  onRemoveCustom: (id: string) => Promise<void>;
}) {
  const builtins = roles.filter((r) => r.source === "builtin");
  const customs = roles.filter((r) => r.source === "custom");

  const [editingId, setEditingId] = useState<string>("");
  const [mode, setMode] = useState<PromptMode>("default");
  const [promptText, setPromptText] = useState("");

  const [creating, setCreating] = useState(false);
  const [cname, setCname] = useState("");
  const [cdesc, setCdesc] = useState("");
  const [caccess, setCaccess] = useState<RoleAccessMode>("read_only");
  const [cprompt, setCprompt] = useState("");
  const [cverdict, setCverdict] = useState(false);

  const openEdit = (role: RoleSpec) => {
    setEditingId(role.id);
    setMode(role.promptMode);
    setPromptText(role.promptText);
  };

  const saveEdit = async (roleId: string) => {
    await onConfigure({ id: roleId, promptMode: mode, promptText });
    setEditingId("");
  };

  const submitCustom = async () => {
    await onCreateCustom({
      name: cname.trim(),
      description: cdesc.trim(),
      accessMode: caccess,
      promptText: cprompt.trim(),
      structuredVerdict: cverdict,
    });
    setCname("");
    setCdesc("");
    setCaccess("read_only");
    setCprompt("");
    setCverdict(false);
    setCreating(false);
  };

  return (
    <div className="roles-panel">
      <div className="row">
        <small>
          系统内置角色支持：默认系统提示词 / 增量补充 / 覆盖系统提示词
        </small>
        <button
          className="primary"
          disabled={busy}
          onClick={() => setCreating(!creating)}
        >
          <Plus size={14} />
          新建自定义角色
        </button>
      </div>

      {creating && (
        <div className="agent-form">
          <label>
            角色名称
            <input
              aria-label="自定义角色名称"
              value={cname}
              placeholder="例如：安全审计员 / 性能分析专家"
              onChange={(e) => setCname(e.target.value)}
            />
          </label>
          <label>
            职责说明（可选）
            <input
              aria-label="自定义角色说明"
              value={cdesc}
              placeholder="简述这个角色负责什么"
              onChange={(e) => setCdesc(e.target.value)}
            />
          </label>
          <label>
            权限模式
            <select
              aria-label="自定义角色权限"
              value={caccess}
              onChange={(e) => setCaccess(e.target.value as RoleAccessMode)}
            >
              <option value="read_only">只读（推荐审查/设计类角色）</option>
              <option value="workspace_write">
                可写项目目录（开发/测试类角色）
              </option>
            </select>
          </label>
          <label>
            系统提示词
            <textarea
              aria-label="自定义角色提示词"
              rows={4}
              value={cprompt}
              placeholder="定义该角色的职责、检查标准与输出要求…"
              onChange={(e) => setCprompt(e.target.value)}
            />
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={cverdict}
              onChange={(e) => setCverdict(e.target.checked)}
            />
            要求输出结构化评审结论（approved / changes_required / needs_info）
          </label>
          <div className="actions">
            <button onClick={() => setCreating(false)}>取消</button>
            <button
              className="primary"
              disabled={busy || !cname.trim() || !cprompt.trim()}
              onClick={() => void submitCustom()}
            >
              保存自定义角色
            </button>
          </div>
        </div>
      )}

      <div className="role-section">
        <b>系统内置基础角色（{builtins.length}）</b>
        {builtins.map((role) => {
          const isEditing = editingId === role.id;
          return (
            <div className="role-card" key={role.id}>
              <div className="row">
                <div className="actions">
                  <b>{role.name}</b>
                  <span className="pill">
                    {accessModeLabels[role.accessMode]}
                  </span>
                  <span className="pill">{promptModeLabels[role.promptMode]}</span>
                </div>
                <div className="actions">
                  {role.promptMode !== "default" && (
                    <button
                      disabled={busy}
                      onClick={() => void onReset(role.id)}
                    >
                      <RotateCcw size={13} />
                      恢复默认
                    </button>
                  )}
                  <button
                    disabled={busy}
                    onClick={() =>
                      isEditing ? setEditingId("") : openEdit(role)
                    }
                  >
                    {isEditing ? "收起" : "配置提示词"}
                  </button>
                </div>
              </div>
              <small>{role.description}</small>
              {isEditing && (
                <div className="role-editor">
                  <div className="mode-row">
                    {(["default", "append", "override"] as PromptMode[]).map(
                      (m) => (
                        <button
                          type="button"
                          key={m}
                          className={mode === m ? "on" : ""}
                          onClick={() => setMode(m)}
                        >
                          {promptModeLabels[m]}
                        </button>
                      ),
                    )}
                  </div>
                  <small>默认系统提示词：{role.defaultPrompt}</small>
                  {mode !== "default" && (
                    <textarea
                      aria-label={`${role.name} 提示词内容`}
                      rows={4}
                      value={promptText}
                      placeholder={
                        mode === "append"
                          ? "输入要在系统默认提示词后追加的补充规则…"
                          : "输入完整替代系统默认提示词的内容…"
                      }
                      onChange={(e) => setPromptText(e.target.value)}
                    />
                  )}
                  <div className="actions">
                    <button onClick={() => setEditingId("")}>取消</button>
                    <button
                      className="primary"
                      disabled={
                        busy || (mode !== "default" && !promptText.trim())
                      }
                      onClick={() => void saveEdit(role.id)}
                    >
                      保存配置
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="role-section">
        <b>自定义角色（{customs.length}）</b>
        {customs.length === 0 ? (
          <small className="empty-hint">
            尚未创建自定义角色，可点击右上角新建并在创建群聊时直接选用。
          </small>
        ) : (
          customs.map((role) => (
            <div className="role-card" key={role.id}>
              <div className="row">
                <div className="actions">
                  <b>{role.name}</b>
                  <span className="pill">自定义</span>
                  <span className="pill">
                    {accessModeLabels[role.accessMode]}
                  </span>
                </div>
                <button
                  className="danger"
                  aria-label={`删除角色 ${role.name}`}
                  disabled={busy}
                  onClick={() => void onRemoveCustom(role.id)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              {role.description && <small>{role.description}</small>}
              <small>{role.effectivePrompt}</small>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
