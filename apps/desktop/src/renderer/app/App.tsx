import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronRight,
  Menu,
  MessageSquare,
  Plus,
  Search,
  Settings2,
  ShieldCheck,
  Users,
  X,
  Zap,
} from "lucide-react";
import { AgentsPanel } from "./AgentsPanel";
import { GroupChat } from "./GroupChat";
import { GroupEditor } from "./GroupModal";
import { RolesPanel } from "./RolesPanel";
import {
  type AgentConnection,
  type AgentKind,
  type DetectedAgent,
  type Group,
  type GroupMemberDraft,
  type PromptMode,
  type RoleAccessMode,
  type RoleSpec,
} from "./model";

function Modal({
  title,
  wide,
  children,
  close,
}: {
  title: string;
  wide?: boolean;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? "modal wide" : "modal"}
      onCancel={close}
    >
      <div className="modal-head">
        <h3>{title}</h3>
        <button className="modal-close" aria-label="关闭" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}

export function App() {
  const [runtime, connect] = useState("");
  const [agents, setAgents] = useState<AgentConnection[]>([]);
  const [detected, setDetected] = useState<DetectedAgent[]>([]);
  const [roles, setRoles] = useState<RoleSpec[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [activeGroup, setActiveGroup] = useState<Group>();
  const [busy, setBusy] = useState(false);
  const [toast, notify] = useState("");
  const [query, search] = useState("");
  const [modal, open] = useState("");
  const [drawer, slide] = useState("");
  const searchBox = useRef<HTMLInputElement>(null);

  const filteredGroups = groups.filter((g) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      g.name.toLowerCase().includes(q) ||
      g.workspacePath.toLowerCase().includes(q) ||
      g.members.some((m) => m.displayName.toLowerCase().includes(q))
    );
  });

  const availableAgentsCount = agents.filter(
    (a) => a.status === "available",
  ).length;

  const loadAgents = async () => {
    const result = await window.relay.listAgents();
    setAgents(result.agents);
    return result.agents;
  };
  const loadRoles = async () => {
    const result = await window.relay.listRoles();
    setRoles(result.roles);
    return result.roles;
  };
  const loadGroups = async () => {
    const result = await window.relay.listGroups();
    setGroups(result.groups);
    return result.groups;
  };

  async function attempt(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusy(false);
    }
  }

  function pickGroup(group?: Group) {
    setActiveGroup(group);
    slide("");
    open("");
  }

  useEffect(() => {
    void attempt(async () => {
      const st = await window.relay.status();
      connect(st.runtime || (st.python ? `python-${st.python}` : ""));
      await loadAgents();
      await loadRoles();
      const loadedGroups = await loadGroups();
      if (loadedGroups[0]) setActiveGroup(loadedGroups[0]);
    });
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") slide("");
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        slide("left");
        requestAnimationFrame(() => searchBox.current?.focus());
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  useEffect(() => {
    if (toast) {
      const id = setTimeout(() => notify(""), 4200);
      return () => clearTimeout(id);
    }
  }, [toast]);

  return (
    <main className={"shell " + drawer}>
      <div className="veil" onClick={() => slide("")} />
      <aside className="nav">
        <div className="brand drag">
          <i className="mark" />
          <h1>Relay</h1>
          <button className="compact" onClick={() => slide("")}>
            <X size={16} />
          </button>
        </div>

        <button
          className="primary new"
          disabled={busy}
          onClick={() => open("group-create")}
        >
          <Plus size={18} />
          新建群聊
        </button>

        <div className="search">
          <Search size={16} />
          <input
            ref={searchBox}
            aria-label="搜索群聊"
            value={query}
            placeholder="搜索群聊或成员"
            onChange={(e) => search(e.target.value)}
          />
          <kbd>⌘ K</kbd>
        </div>

        <div className="section row">
          <span>协作群聊</span>
          <small>{groups.length}</small>
        </div>

        <div className="items scroll">
          {filteredGroups.map((g) => (
            <button
              key={g.id}
              disabled={busy}
              className={activeGroup?.id === g.id ? "selected" : ""}
              onClick={() => pickGroup(g)}
            >
              <Users size={15} />
              <span>{g.name}</span>
              <em>{g.members.length}</em>
            </button>
          ))}
          {!filteredGroups.length && (
            <small>{query.trim() ? "没有匹配的群聊" : "尚未创建群聊"}</small>
          )}
        </div>

        <div className="nav-footer">
          <button
            className="settings"
            onClick={() => {
              void loadAgents();
              open("agents");
              slide("");
            }}
          >
            <Zap size={16} />
            Agent 连接
            <em>{availableAgentsCount}</em>
          </button>
          <button
            className="settings"
            onClick={() => {
              open("roles");
              slide("");
            }}
          >
            <ShieldCheck size={16} />
            角色与提示词
            <em>{roles.length}</em>
          </button>
          <button
            className="settings"
            onClick={() => {
              open("about");
              slide("");
            }}
          >
            <Settings2 size={16} />
            设置与说明
          </button>
        </div>

        <div className="local">
          <span className="avatar me">我</span>
          <div>
            <b>本地用户</b>
            <small>
              <i className={runtime ? "light" : ""} />
              {runtime ? "本机已连接" : "后台未连接"}
            </small>
          </div>
        </div>
      </aside>

      <div className="center">
        <header className="row drag">
          <button
            className="compact"
            aria-label="打开菜单"
            onClick={() => slide("left")}
          >
            <Menu size={17} />
          </button>
          <div className="crumb">
            <Users size={16} />
            <span>协作群聊</span>
            <ChevronRight size={13} />
            <b>{activeGroup ? activeGroup.name : "欢迎使用"}</b>
          </div>
          <div className="actions">
            {activeGroup && (
              <button disabled={busy} onClick={() => open("group-create")}>
                <Plus size={14} />
                新建群聊
              </button>
            )}
          </div>
        </header>

        {activeGroup ? (
          <GroupChat
            group={activeGroup}
            busy={busy}
            onEdit={() => open("group-edit")}
            onManageAgents={() => open("agents")}
            onDelete={() => open("group-remove")}
            onNotify={notify}
          />
        ) : (
          <section className="welcome-wrap scroll">
            <div className="welcome-card">
              <div className="welcome-icon">
                <MessageSquare size={26} />
              </div>
              <span className="eyebrow">AI COLLABORATION</span>
              <h2>创建你的第一个协作群聊</h2>
              <p className="welcome-desc">
                接入本机 Codex、Antigravity 或 OpenAI 兼容
                API，分配角色后通过 @ 与自动交接协作完成研发任务。
              </p>
              <div className="welcome-actions">
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => open("group-create")}
                >
                  <Plus size={16} />
                  新建群聊
                </button>
                <button
                  disabled={busy}
                  onClick={() => open("agents")}
                >
                  <Zap size={15} />
                  管理 Agent 连接
                  {availableAgentsCount > 0 ? ` (${availableAgentsCount})` : ""}
                </button>
              </div>
              <div className="welcome-steps">
                <div className="welcome-step">
                  <b>01 · 接入 Agent</b>
                  <small>自动检测原生桌面应用、CLI 或配置 API Key</small>
                </div>
                <div className="welcome-step">
                  <b>02 · 分配角色建群</b>
                  <small>内置 6 个基础角色，支持群聊级提示词覆写</small>
                </div>
                <div className="welcome-step">
                  <b>03 · @ 协作与验收</b>
                  <small>自动捕获差异、只读复核、支持暂停/恢复与终止</small>
                </div>
              </div>
            </div>
          </section>
        )}
      </div>

      {modal && (
        <Modal
          wide={["agents", "roles", "group-create", "group-edit"].includes(
            modal,
          )}
          title={
            {
              about: "设置与说明",
              agents: "Agent 连接与检测",
              roles: "角色与系统提示词",
              "group-create": "创建协作群聊",
              "group-edit": "编辑群聊与成员",
              "group-remove": "删除协作群聊",
            }[modal] || ""
          }
          close={() => open("")}
        >
          {modal === "agents" ? (
            <AgentsPanel
              agents={agents}
              detected={detected}
              busy={busy}
              onDetect={() =>
                attempt(async () => {
                  const res = await window.relay.detectAgents();
                  setDetected(res.detected);
                })
              }
              onStartCodexDaemon={() =>
                attempt(async () => {
                  const started = await window.relay.startCodexDaemon();
                  const res = await window.relay.detectAgents();
                  setDetected(res.detected);
                  notify(
                    started.probe.status === "available"
                      ? "Codex 官方托管 Daemon 已启动并通过握手"
                      : started.probe.detail,
                  );
                })
              }
              onSave={(params: {
                name: string;
                kind: AgentKind;
                endpoint: string;
                model?: string;
                apiKey?: string;
              }) =>
                attempt(async () => {
                  await window.relay.saveAgent(params);
                  await loadAgents();
                  await loadGroups();
                  notify("已保存 Agent 连接");
                })
              }
              onTest={(id) =>
                attempt(async () => {
                  const res = await window.relay.testAgent(id);
                  await loadAgents();
                  await loadGroups();
                  notify(
                    res.agent.status === "available"
                      ? "连接可用"
                      : res.agent.detail || "连接检查完成",
                  );
                })
              }
              onRemove={(id) =>
                attempt(async () => {
                  await window.relay.removeAgent(id);
                  await loadAgents();
                  notify("已移除 Agent 连接");
                })
              }
            />
          ) : modal === "roles" ? (
            <RolesPanel
              roles={roles}
              busy={busy}
              onConfigure={(params: {
                id: string;
                promptMode: PromptMode;
                promptText: string;
              }) =>
                attempt(async () => {
                  await window.relay.configureRole(params);
                  await loadRoles();
                  await loadGroups();
                  notify("角色提示词配置已保存");
                })
              }
              onReset={(id) =>
                attempt(async () => {
                  await window.relay.resetRole(id);
                  await loadRoles();
                  await loadGroups();
                  notify("已恢复默认系统提示词");
                })
              }
              onCreateCustom={(params: {
                name: string;
                description: string;
                accessMode: RoleAccessMode;
                promptText: string;
                structuredVerdict: boolean;
              }) =>
                attempt(async () => {
                  await window.relay.createCustomRole(params);
                  await loadRoles();
                  notify("已创建自定义角色");
                })
              }
              onRemoveCustom={(id) =>
                attempt(async () => {
                  await window.relay.removeCustomRole(id);
                  await loadRoles();
                  notify("已删除自定义角色");
                })
              }
            />
          ) : modal === "group-create" || modal === "group-edit" ? (
            <GroupEditor
              initial={modal === "group-edit" ? activeGroup : undefined}
              agents={agents}
              roles={roles}
              busy={busy}
              onPickWorkspace={() => window.relay.pickWorkspace()}
              onManageAgents={() => open("agents")}
              onManageRoles={() => open("roles")}
              onCancel={() => open("")}
              onSubmit={(params: {
                name: string;
                workspacePath: string;
                description: string;
                members: GroupMemberDraft[];
              }) =>
                attempt(async () => {
                  const res =
                    modal === "group-edit" && activeGroup
                      ? await window.relay.updateGroup({
                          id: activeGroup.id,
                          revision: activeGroup.revision,
                          ...params,
                        })
                      : await window.relay.createGroup(params);
                  await loadGroups();
                  pickGroup(res.group);
                  notify(
                    modal === "group-edit" ? "群聊已更新" : "群聊创建成功",
                  );
                })
              }
            />
          ) : modal === "group-remove" ? (
            <>
              <p>
                将删除群聊「{activeGroup?.name}
                」及其成员绑定，已绑定的项目目录和 Agent 连接不受影响。
              </p>
              <div className="actions">
                <button onClick={() => open("")}>取消</button>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    void attempt(async () => {
                      if (!activeGroup) return;
                      await window.relay.removeGroup(activeGroup.id);
                      const remaining = await loadGroups();
                      pickGroup(remaining[0]);
                      notify("已删除群聊");
                    })
                  }
                >
                  确认删除
                </button>
              </div>
            </>
          ) : (
            <div className="about-panel">
              <p>
                <b>Relay · 桌面版 0.1.0</b>
              </p>
              <p>
                运行环境：Node.js {runtime.replace(/^node-/, "") || "—"} ·
                SQLite（WAL）· 私有 Unix Domain Socket
              </p>
              <p>
                支持检测并接入本机 Codex / Antigravity 与 OpenAI 兼容
                API，密钥经系统安全存储加密保存并按群成员最小范围传递。
              </p>
              <p>关闭窗口会隐藏应用，⌘Q 退出 · ⌘K 搜索群聊 · Enter 发送消息</p>
            </div>
          )}
        </Modal>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  );
}
