import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleDot,
  Code2,
  Copy,
  Download,
  FileCode2,
  FileText,
  FolderOpen,
  Inbox,
  Layers,
  Menu,
  MessageSquare,
  PanelRight,
  Pencil,
  Plus,
  Search,
  Settings2,
  ShieldCheck,
  Square,
  Undo2,
  Users,
  X,
  Zap,
} from "lucide-react";
import { Composer } from "./Composer";
import { CapabilityPanel } from "./Capabilities";
import { AgentsPanel } from "./AgentsPanel";
import { GroupChat } from "./GroupChat";
import { GroupEditor } from "./GroupModal";
import { RolesPanel } from "./RolesPanel";
import {
  handoff,
  states,
  type AgentConnection,
  type AgentKind,
  type DetectedAgent,
  type Draft,
  type Group,
  type GroupMemberDraft,
  type PromptMode,
  type RoleAccessMode,
  type RoleSpec,
  type Row,
  type Task,
} from "./model";

const actors: Record<string, string> = {
  user: "你",
  note: "任务笔记",
  issue: "人工阻塞",
  resolve: "人工复核",
  source: "文件导入",
  format: "副本整理",
  review: "本地检查",
  return: "退回原因",
};
const done = (row: Row) =>
  row.state === "accepted" || row.state === "cancelled";
const time = (iso: string) =>
  new Date(iso).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
function Badge({ task }: { task: Row }) {
  return (
    <span className={"badge " + task.state}>
      <CircleDot size={12} />
      {states[task.state]}
    </span>
  );
}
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
  const [rows, setRows] = useState<Row[]>([]);
  const [task, setTask] = useState<Task>();
  const [agents, setAgents] = useState<AgentConnection[]>([]);
  const [detected, setDetected] = useState<DetectedAgent[]>([]);
  const [roles, setRoles] = useState<RoleSpec[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [activeGroup, setActiveGroup] = useState<Group>();
  const [busy, setBusy] = useState(false);
  const [toast, notify] = useState("");
  const [query, search] = useState("");
  const [inbox, filter] = useState(false);
  const [tab, show] = useState(0);
  const [idx, index] = useState(-1);
  const [note, write] = useState("");
  const [finding, setFinding] = useState(0);
  const [modal, open] = useState("");
  const [draft, edit] = useState("");
  const [drawer, slide] = useState("");
  const [ready, loaded] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const version = task ? (idx < 0 ? task.versions.length : idx + 1) : 0;
  const current = task && version === task.versions.length;
  const active = task && current && !done(task);
  const pending = rows.filter((t) => !done(t));
  const list = (inbox ? pending : rows).filter((t) =>
    (t.title + " " + t.name).toLowerCase().includes(query.toLowerCase()),
  );
  const load = async () => {
    const result = await window.relay.list();
    setRows(result.tasks);
    return result.tasks;
  };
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
  function pick(value?: Task, position = -1) {
    if (task?.id !== value?.id) {
      write("");
      show(0);
    }
    setActiveGroup(undefined);
    setTask(value);
    index(position);
    slide("");
    open("");
  }
  function pickGroup(group?: Group) {
    setTask(undefined);
    setActiveGroup(group);
    slide("");
    open("");
  }
  const select = (id: string, i = -1) =>
    attempt(async () => pick(await window.relay.get(id, i), i));
  useEffect(() => {
    void attempt(async () => {
      const st = await window.relay.status();
      connect(st.runtime || (st.python ? `python-${st.python}` : ""));
      await loadAgents();
      await loadRoles();
      const loadedGroups = await loadGroups();
      const first = (await load())[0];
      if (first) pick(await window.relay.get(first.id, -1));
      else if (loadedGroups[0]) setActiveGroup(loadedGroups[0]);
      loaded(true);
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
  useEffect(() => {
    if (feed.current && tab === 0)
      feed.current.scrollTop = feed.current.scrollHeight;
  }, [task, tab]);
  async function create(d: Draft) {
    await attempt(async () => {
      const t = await window.relay.create({
        ...d,
        commandId: crypto.randomUUID(),
      });
      pick(t);
      search("");
      filter(false);
      await load();
    });
  }
  const update = (action: string, message = "") =>
    attempt(async () => {
      if (!task) return;
      if (action === "remove") {
        await window.relay.remove(task.id, task.revision);
        await load();
        pick();
        notify("已删除本地任务");
        return;
      }
      if (!active) return;
      const t = await window.relay.update({
        action,
        issueId: finding,
        id: task.id,
        revision: task.revision,
        commandId: crypto.randomUUID(),
        message,
        source: action === "submit" ? draft : undefined,
        digest: task.current.digest,
      });
      pick(t);
      show(0);
      if (action === "comment") write("");
      await load();
    });
  function launch(name: string, content = "") {
    edit(content);
    open(name);
    slide("");
  }
  const copy = (content: string) =>
    attempt(async () => {
      await navigator.clipboard.writeText(content);
      notify("已复制到剪贴板");
      open("");
    });
  const send = () => {
    if (note.trim()) void update("comment", note.trim());
  };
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
        <div className="project">
          <span>
            <Layers size={16} />
          </span>
          本地工作区
        </div>
        <button
          className="primary new"
          disabled={busy}
          onClick={() => {
            pick();
            filter(false);
            search("");
          }}
        >
          <Plus size={18} />
          新建任务
        </button>
        <div className="search">
          <Search size={16} />
          <input
            ref={searchBox}
            aria-label="搜索任务"
            value={query}
            placeholder="搜索任务"
            onChange={(e) => search(e.target.value)}
          />
          <kbd>⌘ K</kbd>
        </div>
        <button
          className={"inbox " + (inbox ? "selected" : "")}
          onClick={() => filter(!inbox)}
        >
          <Inbox size={17} />
          待我处理<em>{pending.length}</em>
        </button>
        <div className="section row">
          <span>协作群聊</span>
          <button
            className="link mini"
            disabled={busy}
            onClick={() => open("group-create")}
          >
            <Plus size={13} />
            新建群聊
          </button>
        </div>
        <div className="items">
          {groups.map((g) => (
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
          {!groups.length && <small>尚未创建群聊</small>}
        </div>
        <div className="section">{inbox ? "待我处理" : "最近任务"}</div>
        <div className="items scroll">
          {list.map((t) => (
            <button
              key={t.id}
              disabled={busy}
              className={t.id === task?.id ? "selected" : ""}
              onClick={() => void select(t.id)}
            >
              {done(t) ? <CheckCircle2 size={15} /> : <Circle size={14} />}
              <span>{t.title}</span>
            </button>
          ))}
          {!list.length && (
            <small>
              {query ? "没有匹配的任务" : inbox ? "暂无待办" : "还没有任务"}
            </small>
          )}
        </div>
        <button
          className="settings"
          onClick={() => {
            open("agents");
            slide("");
          }}
        >
          <Zap size={17} />
          Agent 连接
          <em>{agents.filter((a) => a.status === "available").length}</em>
        </button>
        <button
          className="settings"
          onClick={() => {
            open("roles");
            slide("");
          }}
        >
          <ShieldCheck size={17} />
          角色与提示词
          <em>{roles.length}</em>
        </button>
        <button className="settings" onClick={() => launch("about")}>
          <Settings2 size={17} />
          设置与说明
        </button>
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
            aria-label="打开任务"
            onClick={() => slide("left")}
          >
            <Menu size={17} />
          </button>
          <div className="crumb">
            {activeGroup ? <Users size={16} /> : <FolderOpen size={16} />}
            {activeGroup ? "协作群聊" : "本地工作区"}
            <ChevronRight size={13} />
            <b>
              {activeGroup
                ? activeGroup.name
                : task
                  ? "T-" + task.id.slice(0, 6)
                  : "新建任务"}
            </b>
          </div>
          <div className="actions">
            {active && (
              <button
                disabled={busy}
                onClick={() =>
                  void update(task.state === "paused" ? "resume" : "pause")
                }
              >
                {task.state === "paused" ? "恢复" : "暂停"}
              </button>
            )}
            {active && (
              <button className="danger" onClick={() => launch("cancel")}>
                <Square size={12} />
                终止
              </button>
            )}
            <button
              className="details"
              aria-label="任务详情"
              onClick={() => slide("right")}
            >
              <PanelRight size={17} />
            </button>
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
        ) : !task ? (
          <Composer create={create} ready={ready} busy={busy} />
        ) : (
          <>
            <div className="intro">
              <div className="heading">
                <h2>{task.title}</h2>
                <Badge task={task} />
              </div>
              <div className="tabs">
                {(
                  [
                    ["协作动态", MessageSquare],
                    ["版本差异", Code2],
                    ["检查报告", ShieldCheck],
                  ] as const
                ).map(([name, Icon], i) => (
                  <button
                    className={tab === i ? "on" : ""}
                    key={i}
                    onClick={() => show(i)}
                  >
                    <Icon size={16} />
                    {String(name)}
                  </button>
                ))}
              </div>
            </div>
            <div className="feed scroll" ref={feed}>
              {tab === 0 &&
                task.events.map((item, i) => (
                  <div className="event" key={i}>
                    <span className={"avatar " + item.actor}>
                      {item.actor === "review" ? (
                        <Scan />
                      ) : item.actor === "format" ? (
                        <Zap size={17} />
                      ) : item.actor === "source" ? (
                        <FileText size={16} />
                      ) : (
                        "我"
                      )}
                    </span>
                    <div>
                      <div className="who">
                        <b>{actors[item.actor] || item.actor}</b>
                        <small>{time(item.at)}</small>
                        {item.version > 0 && <small>A{item.version}</small>}
                      </div>
                      <div
                        className={
                          item.actor === "review" ? "report" : "message"
                        }
                      >
                        {item.message}
                        {item.actor === "review" && (
                          <button
                            className="link"
                            onClick={() => {
                              void select(task.id, item.version - 1);
                              show(2);
                            }}
                          >
                            查看报告 <ChevronRight size={14} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              {tab !== 0 && (
                <div className="row file">
                  <b>{task.name}</b>
                  <select
                    aria-label="查看版本"
                    value={version - 1}
                    onChange={(e) =>
                      void select(task.id, Number(e.target.value))
                    }
                  >
                    {task.versions.map((_, i) => (
                      <option key={i} value={i}>
                        A{i + 1}
                        {i === task.versions.length - 1 ? " · 最新" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {tab === 1 && (
                <>
                  <small>
                    {task.diff.length ? "与 A1 对比" : "当前版本与原文一致"}
                  </small>
                  {task.diff.length > 0 && (
                    <pre>
                      {task.diff.map((line, i) => (
                        <div
                          key={i}
                          className={
                            line.startsWith("+")
                              ? "plus"
                              : line.startsWith("-")
                                ? "minus"
                                : ""
                          }
                        >
                          {line || " "}
                        </div>
                      ))}
                    </pre>
                  )}
                  <div className="row">
                    <b>完整内容 · A{version}</b>
                    <button
                      className="link"
                      onClick={() => void copy(task.current.source)}
                    >
                      <Copy size={15} />
                      复制
                    </button>
                  </div>
                  <pre>{task.current.source}</pre>
                </>
              )}
              {tab === 2 && (
                <>
                  <div className="report">
                    <b>本地静态检查 · A{version}</b>
                    <p>
                      检查冲突标记、行尾空白与末尾换行。按扩展名检查 Python
                      语法或 JSON 结构。未运行项目测试，业务要求需人工核对。
                    </p>
                  </div>
                  {current &&
                    task.issues.map((i) => (
                      <article key={i.id}>
                        <b>
                          F{i.id} · {i.evidence ? "已人工复核" : "待复核"}
                        </b>
                        <p>{i.message}</p>
                        {i.evidence ? (
                          <p>依据：{i.evidence}</p>
                        ) : (
                          active &&
                          task.state !== "paused" &&
                          (version > i.version ? (
                            <button
                              onClick={() => {
                                setFinding(i.id);
                                launch("resolve");
                              }}
                            >
                              填写复核依据
                            </button>
                          ) : (
                            <small>提交新版后可复核</small>
                          ))
                        )}
                      </article>
                    ))}
                  {current &&
                    active &&
                    task.mode === "repair_review" &&
                    task.state !== "paused" && (
                      <button className="link" onClick={() => launch("issue")}>
                        <Plus size={14} />
                        登记阻塞
                      </button>
                    )}
                  {task.current.findings.map((f, i) => (
                    <article key={i}>
                      <b className={f.blocking ? "red" : ""}>
                        {f.blocking ? "阻塞" : "建议"} · 第 {f.line} 行
                      </b>
                      <p>{f.message}</p>
                    </article>
                  ))}
                  {!task.current.findings.length && (
                    <article>
                      <CheckCircle2 size={16} /> 本轮未发现规则范围内的问题
                    </article>
                  )}
                  <small>内容 SHA-256</small>
                  <code>{task.current.digest}</code>
                </>
              )}
            </div>
            <footer>
              {!current ? (
                <button className="link" onClick={() => void select(task.id)}>
                  回到最新版本 A{task.versions.length}
                </button>
              ) : task.state === "paused" ? (
                <small>任务已暂停 · 恢复后可继续编辑和验收</small>
              ) : active ? (
                <>
                  <div className="actions">
                    {task.mode === "repair_review" && (
                      <>
                        <button
                          onClick={() => launch("submit", task.current.source)}
                        >
                          <Pencil size={15} />
                          提交新版
                        </button>
                        <button onClick={() => launch("return")}>
                          <Undo2 size={15} />
                          退回
                        </button>
                      </>
                    )}
                    <button
                      className="primary"
                      disabled={task.state !== "pending" || busy}
                      onClick={() => launch("accept")}
                    >
                      <Check size={15} />
                      验收 A{version}
                    </button>
                  </div>
                  <div className="comment">
                    <textarea
                      rows={1}
                      aria-label="添加笔记"
                      placeholder="记录讨论或审查意见，仅保存到本机…"
                      value={note}
                      onChange={(e) => write(e.target.value)}
                      onKeyDown={(e) => {
                        if (
                          e.key === "Enter" &&
                          !e.shiftKey &&
                          !e.nativeEvent.isComposing
                        ) {
                          e.preventDefault();
                          send();
                        }
                      }}
                    />
                    <button
                      aria-label="保存笔记"
                      disabled={!note.trim() || busy}
                      onClick={send}
                    >
                      <ArrowUp size={17} />
                    </button>
                  </div>
                </>
              ) : (
                <small>任务{states[task.state]} · 保留所有版本与检查记录</small>
              )}
              <div className="row">
                <button
                  className="link"
                  onClick={() => launch("handoff", handoff(task, version))}
                >
                  <Copy size={14} />
                  手动交接
                </button>
                <button
                  className="link"
                  onClick={() =>
                    void attempt(async () => {
                      if (
                        await window.relay.save(task.name, task.current.source)
                      )
                        notify("副本已导出");
                    })
                  }
                >
                  <Download size={14} />
                  导出 A{version}
                </button>
              </div>
            </footer>
          </>
        )}
      </div>
      <aside className="side scroll">
        <div className="row drag">
          <b>工作流程</b>
          <button className="details" onClick={() => slide("")}>
            <X size={16} />
          </button>
        </div>
        <div className="members">
          <div>
            <span className="avatar format">
              <Zap size={20} />
            </span>
            副本整理
          </div>
          <Activity size={18} />
          <div>
            <span className="avatar review">
              <Scan />
            </span>
            本地检查
          </div>
        </div>
        <CapabilityPanel
          access={{
            source: "local",
            control: "AUTO",
            capabilities: {
              schemaVersion: 1,
              workspaceId: "local",
              canWrite: false,
              canReviewReadOnly: false,
            },
          }}
        />
        {task ? (
          <>
            <section>
              <b>任务详情</b>
              <dl>
                <dt>模式</dt>
                <dd>
                  {task.mode === "repair_review" ? "修复并审查" : "只审一次"}
                </dd>
                <dt>文件</dt>
                <dd>{task.name}</dd>
                <dt>查看版本</dt>
                <dd>
                  A{version} / A{task.versions.length}
                </dd>
                <dt>最新状态</dt>
                <dd>{states[task.state]}</dd>
              </dl>
            </section>
            <section>
              <button className="link danger" onClick={() => launch("remove")}>
                删除本地任务
              </button>
              <br />
              <b>原始要求</b>
              <p>{task.requirement}</p>
            </section>
            <section>
              <b>检查结果 · A{version}</b>
              <p>{task.current.findings.length} 个发现</p>
              {task.current.findings.slice(0, 4).map((f, i) => (
                <article
                  key={i}
                  onClick={() => {
                    show(2);
                    slide("");
                  }}
                >
                  <small>
                    {f.blocking ? "阻塞" : "建议"} · L{f.line}
                  </small>
                  {f.message}
                </article>
              ))}
            </section>
          </>
        ) : (
          <>
            <section>
              <b>如何使用</b>
              <p>01 · 导入文件或填入示例</p>
              <p>02 · 检查原文或整理副本</p>
              <p>03 · 查看差异，验收后导出</p>
            </section>
            <section>
              <b>检查范围</b>
              <p>
                支持 Python 语法、JSON
                结构与文本冲突标记检查。自动整理仅补末尾换行，并清理 TXT、JSON
                行尾空白。
              </p>
            </section>
          </>
        )}
      </aside>
      {modal && (
        <Modal
          wide={[
            "agents",
            "roles",
            "group-create",
            "group-edit",
          ].includes(modal)}
          title={
            {
              about: "关于本地工作区",
              agents: "Agent 连接与检测",
              roles: "角色与系统提示词",
              "group-create": "创建协作群聊",
              "group-edit": "编辑群聊与成员",
              "group-remove": "删除协作群聊",
              accept: "确认验收",
              cancel: "终止任务",
              issue: "登记阻塞",
              resolve: "人工复核 F" + finding,
              remove: "删除本地任务",
              return: "退回当前版本",
              submit: "提交新版",
              handoff: "手动交接",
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
                      await loadGroups();
                      pickGroup();
                      notify("已删除群聊");
                    })
                  }
                >
                  确认删除
                </button>
              </div>
            </>
          ) : modal === "about" ? (
            <>
              <p>Relay · 桌面版 0.1.0</p>
              <p>Node.js {runtime.replace(/^node-/, "")} · SQLite · Unix Socket · 支持真实 Agent 与本地工作区</p>
              <p>
                支持检测本机 Codex / Antigravity 与 OpenAI 兼容 API（密钥经系统安全存储加密保存）。关闭窗口会隐藏工作台，⌘Q 退出。
              </p>
              <p>⌘K 搜索 · Enter 保存笔记 · Shift + Enter 换行</p>
            </>
          ) : (
            <>
              <p>
                {modal === "issue"
                  ? "写明问题与验证方式。提交新版并人工复核后才能验收。"
                  : modal === "resolve"
                    ? "核对当前版本并记录解决依据。下次提交时需重新复核。"
                    : modal === "remove"
                      ? "将删除本机任务、笔记和全部版本。原始文件及导出的副本不受影响。无法撤销。"
                      : modal === "handoff"
                        ? "请核对并删去敏感信息，再复制给你选择的工具。回复可作为笔记或新版手动带回。"
                        : modal === "submit"
                          ? "粘贴或编辑完整内容，提交后将重新检查副本。"
                          : modal === "accept"
                            ? "请自行确认符合原始要求。验收后任务只读，不会覆盖原文件。"
                            : modal === "return"
                              ? "说明需要修改的内容，提交新版后再验收。"
                              : "将结束此任务并保留历史。此操作不可撤销。"}
              </p>
              {["submit", "return", "handoff", "issue", "resolve"].includes(
                modal,
              ) && (
                <textarea
                  aria-label="交接内容"
                  rows={modal === "return" ? 3 : 12}
                  value={draft}
                  onChange={(e) => edit(e.target.value)}
                />
              )}
              <div className="actions">
                <button onClick={() => open("")}>取消</button>
                <button
                  className="primary"
                  disabled={
                    busy ||
                    ([
                      "submit",
                      "return",
                      "handoff",
                      "issue",
                      "resolve",
                    ].includes(modal) &&
                      !draft.trim())
                  }
                  onClick={() =>
                    modal === "handoff"
                      ? void copy(draft)
                      : void update(modal, draft)
                  }
                >
                  {modal === "handoff" ? "复制内容" : "确认"}
                </button>
              </div>
            </>
          )}
          {toast && <p role="alert">{toast}</p>}
        </Modal>
      )}
      {!modal && toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  );
}
function Scan() {
  return <FileCode2 size={19} />;
}
