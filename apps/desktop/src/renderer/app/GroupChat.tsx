import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  Code2,
  Pause,
  Pencil,
  Settings2,
  Square,
  Trash2,
  Users,
} from "lucide-react";
import { AgentStatusBadge } from "./AgentsPanel";
import {
  agentKindLabels,
  roleLabels,
  type ChatMode,
  type Group,
  type GroupMessage,
  type GroupRun,
} from "./model";

const runStateLabels: Record<GroupRun["state"], string> = {
  running: "执行中",
  paused: "已暂停",
  stopped: "已终止",
  awaiting_accept: "待验收",
  accepted: "已验收",
  failed: "执行失败",
};

const verdictLabels: Record<string, string> = {
  approved: "审查通过",
  changes_required: "需修改",
  needs_info: "待补充",
};

const modeLabels: Record<ChatMode, string> = {
  chat: "普通对话（@ 点名触发）",
  repair_review: "修复并审查（自动交接）",
  review_once: "只审一次（只读）",
};

export function GroupChat({
  group,
  busy,
  onEdit,
  onManageAgents,
  onDelete,
  onNotify,
}: {
  group: Group;
  busy: boolean;
  onEdit: () => void;
  onManageAgents: () => void;
  onDelete: () => void;
  onNotify: (msg: string) => void;
}) {
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [activeRun, setActiveRun] = useState<GroupRun | null>(null);
  const [mode, setMode] = useState<ChatMode>("repair_review");
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);

  const refresh = async () => {
    try {
      const state = await window.relay.chatState(group.id);
      setMessages(state.messages);
      setActiveRun(state.activeRun);
    } catch {
      /* handled by outer toast when user triggers action */
    }
  };

  useEffect(() => {
    setMessages([]);
    setActiveRun(null);
    void refresh();
  }, [group.id]);

  useEffect(() => {
    if (activeRun?.state !== "running") return;
    const id = setInterval(() => {
      void refresh();
    }, 1200);
    return () => clearInterval(id);
  }, [group.id, activeRun?.state]);

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [messages.length]);

  const send = async () => {
    const content = input.trim();
    if (!content || sending) return;
    setSending(true);
    try {
      const res = await window.relay.chatSend({
        groupId: group.id,
        content,
        mode,
      });
      setInput("");
      if (res.run) {
        onNotify(
          res.targets.length
            ? `已派发给 @${res.targets.join("、@")}`
            : "已启动协作任务",
        );
      }
      await refresh();
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    } finally {
      setSending(false);
    }
  };

  const control = async (action: "stop" | "pause" | "resume" | "accept") => {
    if (!activeRun) return;
    try {
      if (action === "stop") await window.relay.chatStop(activeRun.id);
      else if (action === "pause") await window.relay.chatPause(activeRun.id);
      else if (action === "resume") await window.relay.chatResume(activeRun.id);
      else await window.relay.chatAccept(activeRun.id);
      await refresh();
    } catch (e) {
      onNotify(String(e).replace(/^.*Error: /, ""));
    }
  };

  const insertMention = (name: string) => {
    const token = `@${name} `;
    setInput((prev) => (prev.includes(token) ? prev : `${token}${prev}`));
  };

  return (
    <div className="group-chat">
      <div className="intro">
        <div className="heading">
          <h2>{group.name}</h2>
          <span className="badge pending">
            <Users size={12} />
            {group.members.length} 名成员
          </span>
          {activeRun && (
            <span className={"agent-status " + activeRun.state}>
              {runStateLabels[activeRun.state]}
              {activeRun.round > 0
                ? ` · 第 ${activeRun.round}${activeRun.maxRounds ? `/${activeRun.maxRounds}` : ""} 轮`
                : ""}
              {activeRun.state === "running" && activeRun.activeMemberId
                ? ` · @${group.members.find((m) => m.id === activeRun.activeMemberId)?.displayName || "处理中"}`
                : ""}
            </span>
          )}
        </div>
        <div className="row">
          <small>
            {group.workspacePath
              ? `项目目录：${group.workspacePath}`
              : "未绑定项目目录（仅对话，无法修改代码）"}
          </small>
          <div className="actions">
            {activeRun?.state === "running" && (
              <>
                <button onClick={() => void control("pause")}>
                  <Pause size={13} />
                  暂停交接
                </button>
                <button
                  className="danger"
                  onClick={() => void control("stop")}
                >
                  <Square size={12} />
                  终止接管
                </button>
              </>
            )}
            {activeRun?.state === "paused" && (
              <>
                <button
                  className="primary"
                  onClick={() => void control("resume")}
                >
                  恢复交接
                </button>
                <button
                  className="danger"
                  onClick={() => void control("stop")}
                >
                  <Square size={12} />
                  终止接管
                </button>
              </>
            )}
            {activeRun?.state === "awaiting_accept" && (
              <button
                className="primary"
                onClick={() => void control("accept")}
              >
                <Check size={14} />
                验收交付
              </button>
            )}
            <button disabled={busy} onClick={onEdit}>
              <Pencil size={13} />
              编辑成员
            </button>
            <button disabled={busy} onClick={onManageAgents}>
              <Settings2 size={13} />
              Agent 连接
            </button>
            <button className="danger" disabled={busy} onClick={onDelete}>
              <Trash2 size={13} />
              删除
            </button>
          </div>
        </div>
        <div className="member-strip">
          {group.members.map((m) => (
            <button
              type="button"
              key={m.id}
              className="member-chip"
              title={`${m.agentName}${m.agentKind ? ` · ${agentKindLabels[m.agentKind]}` : ""}`}
              onClick={() => insertMention(m.displayName)}
            >
              <b>@{m.displayName}</b>
              <span className="pill">
                {m.roleName || roleLabels[m.role] || m.role}
              </span>
              <AgentStatusBadge status={m.agentStatus} />
            </button>
          ))}
        </div>
      </div>

      <div className="chat-canvas scroll" ref={feedRef}>
        {messages.length === 0 ? (
          <div className="empty-chat">
            <small>暂无消息，点击上方成员可快速 @</small>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={
                msg.senderKind === "system"
                  ? "chat-system"
                  : msg.senderKind === "user"
                    ? "chat-row user"
                    : "chat-row agent"
              }
            >
              {msg.senderKind === "system" ? (
                <small>{msg.content}</small>
              ) : msg.senderKind === "user" ? (
                <div className="bubble user">
                  <div className="chat-content">{msg.content}</div>
                </div>
              ) : (
                <>
                  <span
                    className={
                      "avatar " +
                      (msg.role === "code_reviewer" ||
                      msg.role === "reviewer" ||
                      msg.role === "design_reviewer"
                        ? "review"
                        : "format")
                    }
                  >
                    {msg.memberName.slice(0, 1)}
                  </span>
                  <div className="bubble agent">
                    <div className="bubble-head">
                      <b>@{msg.memberName}</b>
                      {msg.role && (
                        <span className="pill">
                          {group.members.find((m) => m.id === msg.memberId)
                            ?.roleName ||
                            roleLabels[msg.role] ||
                            msg.role}
                        </span>
                      )}
                      {msg.verdict && (
                        <span
                          className={
                            "agent-status " +
                            (msg.verdict === "approved"
                              ? "available"
                              : "needs_login")
                          }
                        >
                          {verdictLabels[msg.verdict] || msg.verdict}
                        </span>
                      )}
                      {msg.status === "running" && (
                        <small className="running-dot">执行中…</small>
                      )}
                      {msg.status === "failed" && (
                        <small className="red">失败</small>
                      )}
                      {msg.status === "cancelled" && <small>已终止</small>}
                    </div>
                    <div className="chat-content">{msg.content}</div>
                    {msg.error && (
                      <div className="form-error">错误：{msg.error}</div>
                    )}
                    {msg.diffText && (
                      <details className="diff-details">
                        <summary>
                          <Code2 size={13} />
                          代码差异
                        </summary>
                        <pre>
                          {msg.diffText.split("\n").map((line, i) => (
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
                      </details>
                    )}
                  </div>
                </>
              )}
            </div>
          ))
        )}
      </div>

      <footer className="chat-footer">
        <div className="composer-card">
          <div className="mode-row">
            {(Object.keys(modeLabels) as ChatMode[]).map((m) => (
              <button
                type="button"
                key={m}
                className={mode === m ? "on" : ""}
                onClick={() => setMode(m)}
              >
                {modeLabels[m]}
              </button>
            ))}
          </div>
          <div className="composer-input-row">
            <textarea
              rows={2}
              aria-label="群聊消息"
              placeholder="输入消息或 @成员…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button
              className="send-btn"
              aria-label="发送消息"
              disabled={
                !input.trim() || sending || activeRun?.state === "running"
              }
              onClick={() => void send()}
            >
              <ArrowUp size={17} />
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
