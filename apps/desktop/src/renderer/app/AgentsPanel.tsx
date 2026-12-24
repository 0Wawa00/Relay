import { useState } from "react";
import {
  CheckCircle2,
  Cpu,
  Globe,
  Plus,
  RefreshCw,
  ShieldAlert,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  agentKindLabels,
  agentStatusLabels,
  type AgentConnection,
  type AgentKind,
  type DetectedAgent,
} from "./model";

export function AgentStatusBadge({
  status,
}: {
  status: AgentConnection["status"];
}) {
  return (
    <span className={"agent-status " + status}>
      {status === "available" ? (
        <CheckCircle2 size={12} />
      ) : status === "needs_login" || status === "unverified" ? (
        <ShieldAlert size={12} />
      ) : (
        <XCircle size={12} />
      )}
      {agentStatusLabels[status] || status}
    </span>
  );
}

function AgentIcon({
  kind,
  iconDataUrl,
  name,
}: {
  kind: AgentKind;
  iconDataUrl?: string;
  name: string;
}) {
  if (iconDataUrl) {
    return (
      <img className="agent-icon-img" src={iconDataUrl} alt={name} />
    );
  }
  return (
    <span className="agent-icon-fallback">
      {kind === "openai_compat" ? (
        <Globe size={16} />
      ) : kind === "codex_cli" || kind === "antigravity_cli" ? (
        <Terminal size={16} />
      ) : (
        <Cpu size={16} />
      )}
    </span>
  );
}

export function AgentsPanel({
  agents,
  detected,
  busy,
  onDetect,
  onStartCodexDaemon,
  onSave,
  onTest,
  onRemove,
}: {
  agents: AgentConnection[];
  detected: DetectedAgent[];
  busy: boolean;
  onDetect: () => Promise<void>;
  onStartCodexDaemon?: () => Promise<void>;
  onSave: (params: {
    name: string;
    kind: AgentKind;
    endpoint: string;
    model?: string;
    apiKey?: string;
  }) => Promise<void>;
  onTest: (id: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const [tab, setTab] = useState<"connected" | "detect">("connected");
  const [kind, setKind] = useState<AgentKind>("openai_compat");
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("https://api.openai.com/v1");
  const [model, setModel] = useState("gpt-4.1-mini");
  const [apiKey, setApiKey] = useState("");
  const [adding, setAdding] = useState(false);

  const submit = async () => {
    await onSave({
      name:
        name.trim() ||
        (kind === "openai_compat"
          ? `${model.trim() || "API"}`
          : agentKindLabels[kind]),
      kind,
      endpoint: endpoint.trim(),
      model: kind === "openai_compat" ? model.trim() : "",
      apiKey: kind === "openai_compat" ? apiKey.trim() : undefined,
    });
    setName("");
    setApiKey("");
    setAdding(false);
    setTab("connected");
  };

  const openDetect = () => {
    setTab("detect");
    void onDetect();
  };

  return (
    <div className="agents-panel">
      <div className="seg-row">
        <div className="seg-tabs">
          <button
            type="button"
            className={tab === "connected" ? "on" : ""}
            onClick={() => setTab("connected")}
          >
            已连接 <em>{agents.length}</em>
          </button>
          <button
            type="button"
            className={tab === "detect" ? "on" : ""}
            onClick={openDetect}
          >
            本机检测 <em>{detected.length}</em>
          </button>
        </div>
        <div className="actions">
          {tab === "detect" ? (
            <button disabled={busy} onClick={() => void onDetect()}>
              <RefreshCw size={14} />
              重新检测
            </button>
          ) : (
            <button
              className="primary"
              disabled={busy}
              onClick={() => setAdding(!adding)}
            >
              <Plus size={14} />
              添加
            </button>
          )}
        </div>
      </div>

      {tab === "connected" && adding && (
        <div className="agent-form">
          <label>
            类型
            <select
              aria-label="连接类型"
              value={kind}
              onChange={(e) => {
                const next = e.target.value as AgentKind;
                setKind(next);
                if (next === "codex_desktop")
                  setEndpoint(
                    "~/.codex/app-server-control/app-server-control.sock",
                  );
                else if (next === "codex_cli") setEndpoint("codex");
                else if (next === "antigravity_desktop")
                  setEndpoint("/Applications/Antigravity.app");
                else if (next === "antigravity_cli") setEndpoint("agy");
                else setEndpoint("https://api.openai.com/v1");
              }}
            >
              <option value="codex_desktop">Codex 原生应用</option>
              <option value="codex_cli">Codex CLI</option>
              <option value="antigravity_desktop">Antigravity 原生应用</option>
              <option value="antigravity_cli">Antigravity CLI</option>
              <option value="openai_compat">OpenAI 兼容 API</option>
            </select>
          </label>
          <label>
            名称
            <input
              aria-label="连接名称"
              value={name}
              placeholder="连接名称"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            {kind === "openai_compat"
              ? "Base URL"
              : kind === "codex_desktop"
                ? "Socket 路径"
                : kind === "antigravity_desktop"
                  ? "应用路径"
                  : "CLI 路径"}
            <input
              aria-label="连接地址"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
            />
          </label>
          {kind === "openai_compat" && (
            <>
              <label>
                模型
                <input
                  aria-label="模型名称"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                />
              </label>
              <label>
                API Key
                <input
                  aria-label="API Key"
                  type="password"
                  value={apiKey}
                  placeholder="sk-..."
                  onChange={(e) => setApiKey(e.target.value)}
                />
              </label>
            </>
          )}
          <div className="actions">
            <button onClick={() => setAdding(false)}>取消</button>
            <button
              className="primary"
              disabled={
                busy ||
                !endpoint.trim() ||
                (kind === "openai_compat" && !model.trim())
              }
              onClick={() => void submit()}
            >
              保存
            </button>
          </div>
        </div>
      )}

      {tab === "connected" && (
        <div className="agent-list">
          {agents.length === 0 ? (
            <div className="empty-box">
              <small>暂无已连接 Agent</small>
              <button disabled={busy} onClick={openDetect}>
                去检测本机应用
              </button>
            </div>
          ) : (
            agents.map((agent) => (
              <div className="agent-card" key={agent.id}>
                <AgentIcon
                  kind={agent.kind}
                  iconDataUrl={agent.iconDataUrl}
                  name={agent.name}
                />
                <div className="agent-card-body">
                  <div className="row">
                    <b>{agent.name}</b>
                    <span className="pill">{agentKindLabels[agent.kind]}</span>
                    <AgentStatusBadge status={agent.status} />
                  </div>
                  <small>
                    {agent.endpoint}
                    {agent.model ? ` · ${agent.model}` : ""}
                    {agent.hasSecret ? " · 已加密密钥" : ""}
                  </small>
                </div>
                <div className="actions">
                  <button disabled={busy} onClick={() => void onTest(agent.id)}>
                    测试
                  </button>
                  <button
                    className="danger"
                    aria-label={`移除 ${agent.name}`}
                    disabled={busy}
                    onClick={() => void onRemove(agent.id)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "detect" && (
        <div className="detected-list">
          {detected.length === 0 ? (
            <div className="empty-box">
              <small>点击「重新检测」扫描本机</small>
            </div>
          ) : (
            detected.map((item) => {
              const exists = agents.some((a) => a.kind === item.kind);
              return (
                <div className="agent-card" key={item.kind}>
                  <AgentIcon
                    kind={item.kind}
                    iconDataUrl={item.iconDataUrl}
                    name={item.name}
                  />
                  <div className="agent-card-body">
                    <div className="row">
                      <b>{item.name}</b>
                      <span className="pill">
                        {item.mode === "native" ? "原生应用" : "CLI"}
                      </span>
                      <AgentStatusBadge status={item.status} />
                    </div>
                    <small>{item.detail}</small>
                  </div>
                  <div className="actions">
                    {item.kind === "codex_desktop" &&
                      item.status !== "available" &&
                      item.diagnostics?.canStartDaemon &&
                      onStartCodexDaemon && (
                        <button
                          disabled={busy}
                          onClick={() => void onStartCodexDaemon()}
                        >
                          启动 Daemon
                        </button>
                      )}
                    <button
                      disabled={busy || item.status !== "available" || exists}
                      onClick={() =>
                        void onSave({
                          name: item.name,
                          kind: item.kind,
                          endpoint: item.endpoint,
                        }).then(() => setTab("connected"))
                      }
                    >
                      {exists
                        ? "已接入"
                        : item.status === "available"
                          ? "接入"
                          : "未就绪"}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
