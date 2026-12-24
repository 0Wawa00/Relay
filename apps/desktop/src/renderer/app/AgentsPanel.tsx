import { useState } from "react";
import {
  CheckCircle2,
  Plus,
  RefreshCw,
  ShieldAlert,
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
  };

  return (
    <div className="agents-panel">
      <div className="row">
        <small>
          已配置 {agents.length} 个连接 · API Key 使用系统安全存储，不写入 SQLite
        </small>
        <div className="actions">
          <button disabled={busy} onClick={() => void onDetect()}>
            <RefreshCw size={14} />
            检测本机 Agent
          </button>
          <button
            className="primary"
            disabled={busy}
            onClick={() => setAdding(!adding)}
          >
            <Plus size={14} />
            添加 API / CLI
          </button>
        </div>
      </div>

      {detected.length > 0 && (
        <div className="detected-list">
          <small>本机检测结果（同时覆盖桌面原生应用与 CLI）</small>
          {detected.map((item) => {
            const exists = agents.some((a) => a.kind === item.kind);
            return (
              <div className="agent-card" key={item.kind}>
                <div>
                  <div className="row">
                    <b>{item.name}</b>
                    <span className="pill">
                      {item.mode === "native" ? "原生应用" : "CLI"}
                    </span>
                    <AgentStatusBadge status={item.status} />
                  </div>
                  <small>{item.detail}</small>
                  {item.diagnostics && (
                    <small>
                      安装：{item.diagnostics.appInstalled ? "是" : "否"}
                      {item.diagnostics.appVersion
                        ? ` (${item.diagnostics.appVersion})`
                        : ""}{" "}
                      · 运行：{item.diagnostics.appRunning ? "是" : "否"} ·
                      控制接口：
                      {item.diagnostics.socketState === "present"
                        ? "已就绪"
                        : item.diagnostics.socketState === "dangling"
                          ? "链接失效"
                          : "未创建"}{" "}
                      · 握手：{item.diagnostics.handshakeOk ? "成功" : "未通过"}
                    </small>
                  )}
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
                        启动官方 Daemon
                      </button>
                    )}
                  <button
                    disabled={
                      busy ||
                      item.status !== "available" ||
                      exists
                    }
                    onClick={() =>
                      void onSave({
                        name: item.name,
                        kind: item.kind,
                        endpoint: item.endpoint,
                      })
                    }
                  >
                    {exists
                      ? "已接入"
                      : item.status === "available"
                        ? "确认接入"
                        : "未就绪"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {adding && (
        <div className="agent-form">
          <label>
            连接类型
            <select
              aria-label="连接类型"
              value={kind}
              onChange={(e) => {
                const next = e.target.value as AgentKind;
                setKind(next);
                if (next === "codex_desktop")
                  setEndpoint("~/.codex/app-server-control/app-server-control.sock");
                else if (next === "codex_cli") setEndpoint("codex");
                else if (next === "antigravity_desktop")
                  setEndpoint("/Applications/Antigravity.app");
                else if (next === "antigravity_cli") setEndpoint("agy");
                else setEndpoint("https://api.openai.com/v1");
              }}
            >
              <option value="codex_desktop">Codex 原生应用（App Server）</option>
              <option value="codex_cli">Codex CLI</option>
              <option value="antigravity_desktop">
                Antigravity 原生应用（Sidecar）
              </option>
              <option value="antigravity_cli">Antigravity CLI (agy)</option>
              <option value="openai_compat">OpenAI 兼容 API</option>
            </select>
          </label>
          <label>
            显示名称
            <input
              aria-label="连接名称"
              value={name}
              placeholder="例如：本机 Codex / 公司 DeepSeek API"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            {kind === "openai_compat"
              ? "Base URL"
              : kind === "codex_desktop"
                ? "App Server 套接字路径"
                : kind === "antigravity_desktop"
                  ? "应用路径（.app）"
                  : "CLI 路径或命令"}
            <input
              aria-label="连接地址"
              value={endpoint}
              placeholder={
                kind === "openai_compat"
                  ? "https://api.openai.com/v1"
                  : kind === "codex_desktop"
                    ? "~/.codex/app-server-control/app-server-control.sock"
                    : kind === "codex_cli"
                      ? "codex"
                      : kind === "antigravity_desktop"
                        ? "/Applications/Antigravity.app"
                        : "agy"
              }
              onChange={(e) => setEndpoint(e.target.value)}
            />
          </label>
          {kind === "openai_compat" && (
            <>
              <label>
                模型名
                <input
                  aria-label="模型名称"
                  value={model}
                  placeholder="gpt-4.1-mini"
                  onChange={(e) => setModel(e.target.value)}
                />
              </label>
              <label>
                API Key（可选，留空不修改）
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
              保存连接
            </button>
          </div>
        </div>
      )}

      <div className="agent-list">
        {agents.length === 0 ? (
          <small className="empty-hint">
            尚未配置 Agent 连接。点击「检测本机 Agent」可自动发现本机的
            Codex / Antigravity 原生应用与 CLI，也可添加 OpenAI 兼容 API。
          </small>
        ) : (
          agents.map((agent) => (
            <div className="agent-card" key={agent.id}>
              <div>
                <div className="row">
                  <b>{agent.name}</b>
                  <span className="pill">{agentKindLabels[agent.kind]}</span>
                  <AgentStatusBadge status={agent.status} />
                </div>
                <small>
                  {agent.endpoint}
                  {agent.model ? ` · ${agent.model}` : ""}
                  {agent.hasSecret ? " · 已存密钥" : ""}
                </small>
                <small>{agent.detail}</small>
              </div>
              <div className="actions">
                <button disabled={busy} onClick={() => void onTest(agent.id)}>
                  测试连接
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
    </div>
  );
}
