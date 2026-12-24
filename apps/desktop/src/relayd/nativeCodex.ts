import { createHash, randomBytes } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readFileSync,
  statSync,
  accessSync,
  constants,
} from "node:fs";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Data } from "./db.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export function codexHome(): string {
  const raw = (process.env.CODEX_HOME ?? "").trim();
  return raw ? raw.replace(/^~/, homedir()) : join(homedir(), ".codex");
}

export function defaultCodexSocket(): string {
  return join(codexHome(), "app-server-control/app-server-control.sock");
}

function desktopAppCandidates(): string[] {
  const home = homedir();
  return [
    "/Applications/ChatGPT.app",
    "/Applications/Codex.app",
    join(home, "Applications/ChatGPT.app"),
    join(home, "Applications/Codex.app"),
  ];
}

export function readPlistVersion(appPath: string): string {
  const plist = join(appPath, "Contents/Info.plist");
  if (!existsSync(plist)) return "";
  try {
    return execFileSync(
      "defaults",
      ["read", plist, "CFBundleShortVersionString"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 3000 },
    ).trim();
  } catch {
    return "";
  }
}

export function findCodexDesktopApp(): { path: string | null; version: string } {
  for (const candidate of desktopAppCandidates()) {
    if (!existsSync(candidate)) continue;
    return { path: candidate, version: readPlistVersion(candidate) };
  }
  return { path: null, version: "" };
}

function isDesktopAppRunning(appPath: string | null): boolean {
  if (!appPath) return false;
  try {
    const res = spawnSync("pgrep", ["-f", join(appPath, "Contents/MacOS")], {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      timeout: 3000,
    });
    return res.status === 0 && Boolean(res.stdout?.trim());
  } catch {
    return false;
  }
}

export function findBinary(name: string, extraDirs: string[] = []): string | null {
  const home = homedir();
  const parts = [
    ...(process.env.PATH ?? "").split(":").filter(Boolean),
    join(home, ".local/bin"),
    join(home, ".npm-global/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    ...extraDirs,
  ];
  for (const dir of parts) {
    const candidate = join(dir, name);
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        accessSync(candidate, constants.X_OK);
        return candidate;
      }
    } catch {
      /* continue */
    }
  }
  return null;
}

export function findCodexBinary(): string | null {
  const found = findBinary("codex");
  if (found) return found;
  for (const appPath of desktopAppCandidates()) {
    const bundled = join(
      appPath,
      "Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
    );
    try {
      if (existsSync(bundled) && statSync(bundled).isFile()) {
        accessSync(bundled, constants.X_OK);
        return bundled;
      }
    } catch {
      /* continue */
    }
  }
  return null;
}

export function queryDaemonVersion(codexBin?: string | null): Data {
  const binary = codexBin ?? findCodexBinary();
  if (!binary) return {};
  try {
    const res = spawnSync(binary, ["app-server", "daemon", "version"], {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 5000,
    });
    if (res.status !== 0 || !res.stdout?.trim()) return {};
    const parsed = JSON.parse(res.stdout.trim()) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Data) : {};
  } catch {
    return {};
  }
}

export function inspectSocketState(
  socketPath: string,
): "present" | "dangling" | "missing" {
  if (existsSync(socketPath)) return "present";
  try {
    if (lstatSync(socketPath).isSymbolicLink()) return "dangling";
  } catch {
    /* does not exist */
  }
  return "missing";
}

export function resolveCodexSocket(configured = ""): string | null {
  if (configured.trim()) {
    const candidate = resolve(configured.trim().replace(/^~/, homedir()));
    return existsSync(candidate) ? candidate : null;
  }
  const info = queryDaemonVersion();
  const rawSock = String(info.socketPath ?? "").trim();
  if (rawSock) {
    const candidate = resolve(rawSock.replace(/^~/, homedir()));
    if (existsSync(candidate)) return candidate;
  }
  const def = defaultCodexSocket();
  return existsSync(def) ? def : null;
}

export function encodeWsFrame(payload: Buffer, opcode = 0x1): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const mask = randomBytes(4);
  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
  }
  return Buffer.concat([header, mask, masked]);
}

function textFromItems(items: unknown): string {
  if (!Array.isArray(items)) return "";
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i] as Data | undefined;
    if (!item || typeof item !== "object") continue;
    const t = String(item.type ?? "").toLowerCase();
    if (t === "agentmessage" || t === "agent_message" || t === "assistantmessage") {
      if (typeof item.text === "string" && item.text.trim()) {
        return item.text.trim();
      }
      if (Array.isArray(item.content)) {
        const joined = item.content
          .map((c) => (c && typeof c === "object" ? String((c as Data).text ?? "") : ""))
          .map((s) => s.trim())
          .filter(Boolean)
          .join("\n");
        if (joined) return joined;
      }
    }
  }
  return "";
}

export function extractLastAssistantText(thread: Data): string {
  const turns = thread.turns;
  if (!Array.isArray(turns)) return "";
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i] as Data | undefined;
    if (!turn || typeof turn !== "object") continue;
    const found = textFromItems(turn.items);
    if (found) return found;
  }
  return "";
}

class CodexWsClient {
  private socket!: Socket;
  private buffer = Buffer.alloc(0);
  private seq = 0;
  private pending = new Map<
    number,
    { resolve: (v: Data) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  public events: Data[] = [];
  private onEvent?: (ev: Data) => void;
  private closed = false;
  public hello: Data = {};

  static async connect(
    socketPath: string,
    timeoutMs = 5000,
    onEvent?: (ev: Data) => void,
  ): Promise<CodexWsClient> {
    const client = new CodexWsClient();
    client.onEvent = onEvent;
    await client.open(socketPath, timeoutMs);
    client.hello = await client.rpc(
      "initialize",
      {
        clientInfo: { name: "relay_desktop", title: "Relay Desktop", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      },
      timeoutMs,
    );
    client.sendJson({ method: "initialized" });
    return client;
  }

  private open(socketPath: string, timeoutMs: number): Promise<void> {
    return new Promise((resolveOpen, rejectOpen) => {
      const sock = createConnection(socketPath);
      this.socket = sock;
      const key = randomBytes(16).toString("base64");
      const expected = createHash("sha1")
        .update(key + WS_GUID)
        .digest("base64")
        .toLowerCase();
      let upgraded = false;
      const timer = setTimeout(() => {
        sock.destroy();
        rejectOpen(new Error("WebSocket 握手超时"));
      }, timeoutMs);

      sock.on("error", (err) => {
        clearTimeout(timer);
        if (!upgraded) rejectOpen(err);
        else this.failAll(err);
      });
      sock.on("close", () => {
        this.closed = true;
        this.failAll(new Error("Codex App Server 已断开连接"));
      });
      sock.on("connect", () => {
        sock.write(
          "GET / HTTP/1.1\r\n" +
            "Host: localhost\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            `Sec-WebSocket-Key: ${key}\r\n` +
            "Sec-WebSocket-Version: 13\r\n\r\n",
        );
      });
      sock.on("data", (chunk: Buffer) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        if (!upgraded) {
          const sep = this.buffer.indexOf("\r\n\r\n");
          if (sep < 0) return;
          const head = this.buffer.subarray(0, sep).toString("latin1");
          this.buffer = this.buffer.subarray(sep + 4);
          clearTimeout(timer);
          if (!head.split("\r\n")[0]?.includes("101")) {
            sock.destroy();
            rejectOpen(new Error(`WebSocket 握手被拒绝：${head.split("\r\n")[0] ?? ""}`));
            return;
          }
          if (!head.toLowerCase().includes(expected)) {
            sock.destroy();
            rejectOpen(new Error("WebSocket 握手校验失败"));
            return;
          }
          upgraded = true;
          resolveOpen();
        }
        this.drainFrames();
      });
    });
  }

  private drainFrames(): void {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0] ?? 0;
      const b1 = this.buffer[1] ?? 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + length) return;
      const mask = masked ? this.buffer.subarray(offset, offset + 4) : null;
      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + length);
      this.buffer = this.buffer.subarray(offset + maskLen + length);
      if (mask) {
        const unmasked = Buffer.alloc(payload.length);
        for (let i = 0; i < payload.length; i++) {
          unmasked[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
        }
        payload = unmasked;
      }
      if (opcode === 0x9) {
        this.socket.write(encodeWsFrame(payload, 0xa));
      } else if (opcode === 0x8) {
        this.close();
        return;
      } else if (opcode === 0x1) {
        try {
          const msg = JSON.parse(payload.toString("utf8")) as Data;
          if ("method" in msg) {
            this.events.push(msg);
            this.onEvent?.(msg);
          } else if (typeof msg.id === "number") {
            const entry = this.pending.get(msg.id);
            if (entry) {
              clearTimeout(entry.timer);
              this.pending.delete(msg.id);
              if (msg.error) {
                const errText =
                  typeof msg.error === "object"
                    ? String((msg.error as Data).message ?? JSON.stringify(msg.error))
                    : String(msg.error);
                entry.reject(new Error(errText));
              } else {
                entry.resolve(
                  msg.result && typeof msg.result === "object"
                    ? (msg.result as Data)
                    : {},
                );
              }
            }
          }
        } catch {
          /* ignore malformed frame */
        }
      }
    }
  }

  private sendJson(obj: Data): void {
    if (this.closed) throw new Error("Codex App Server 已断开");
    this.socket.write(encodeWsFrame(Buffer.from(JSON.stringify(obj), "utf8"), 0x1));
  }

  private failAll(err: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  rpc(method: string, params: Data = {}, timeoutMs = 60000): Promise<Data> {
    const id = ++this.seq;
    return new Promise((resolveRpc, rejectRpc) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectRpc(new Error(`Codex App Server 请求超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveRpc, reject: rejectRpc, timer });
      try {
        this.sendJson({ method, params, id });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectRpc(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.write(encodeWsFrame(Buffer.alloc(0), 0x8));
    } catch {
      /* ignore */
    }
    try {
      this.socket.end();
    } catch {
      /* ignore */
    }
  }
}

export async function inspectCodexDesktop(configured = ""): Promise<Data> {
  const { path: appPath, version: appVersion } = findCodexDesktopApp();
  const appRunning = isDesktopAppRunning(appPath);
  const codexBin = findCodexBinary();
  const daemonInfo = queryDaemonVersion(codexBin);
  const daemonStatus = String(daemonInfo.status ?? "").trim();
  const daemonVersion = String(daemonInfo.appServerVersion ?? "").trim();
  const socketPath = configured.trim()
    ? resolve(configured.trim().replace(/^~/, homedir()))
    : String(daemonInfo.socketPath ?? "").trim()
      ? resolve(String(daemonInfo.socketPath).trim().replace(/^~/, homedir()))
      : defaultCodexSocket();
  const socketState = inspectSocketState(socketPath);

  const diagnostics: Data = {
    appInstalled: appPath !== null,
    appPath: appPath ?? "",
    appVersion,
    appRunning,
    socketPath,
    socketState,
    daemonStatus: daemonStatus || "not_running",
    daemonVersion,
    handshakeOk: false,
    canStartDaemon: Boolean(codexBin) && !configured.trim(),
  };

  if (socketState === "missing") {
    const label = appPath ? `${appPath.split("/").pop()} ${appVersion}`.trim() : "Codex";
    const detail = appRunning
      ? `检测到 ${label} 运行中（私有 stdio://），托管 Daemon 未启动`
      : appPath
        ? `已安装 ${label}，托管 Daemon 未启动`
        : "未检测到 Codex 应用与托管 Daemon";
    return { status: "unavailable", detail, endpoint: socketPath, diagnostics };
  }
  if (socketState === "dangling") {
    return {
      status: "unavailable",
      detail: "控制套接字链接失效，请重启官方 Daemon",
      endpoint: socketPath,
      diagnostics,
    };
  }

  let client: CodexWsClient | null = null;
  try {
    client = await CodexWsClient.connect(socketPath, 5000);
    diagnostics.handshakeOk = true;
    const ua = String(client.hello.userAgent ?? "").trim();
    return {
      status: "available",
      detail: `官方托管 App Server 已连接 · ${daemonVersion || ua}`,
      endpoint: socketPath,
      diagnostics,
    };
  } catch (err) {
    return {
      status: "error",
      detail: `握手失败：${err instanceof Error ? err.message : String(err)}`,
      endpoint: socketPath,
      diagnostics,
    };
  } finally {
    client?.close();
  }
}

export async function startCodexDaemon(): Promise<Data> {
  const binary = findCodexBinary();
  if (!binary) {
    throw new Error("未找到可用的 codex 可执行文件");
  }
  const res = spawnSync(binary, ["app-server", "daemon", "start"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 25000,
  });
  if (res.status !== 0) {
    throw new Error(
      `启动 Daemon 失败：${(res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 400)}`,
    );
  }
  const deadline = Date.now() + 8000;
  let last = await inspectCodexDesktop();
  while (Date.now() < deadline && last.status !== "available") {
    await new Promise((r) => setTimeout(r, 400));
    last = await inspectCodexDesktop();
  }
  return last;
}

export async function runCodexDesktopTurn(opts: {
  socketPath: string;
  workspacePath: string;
  prompt: string;
  readOnly: boolean;
  ephemeral: boolean;
  threadTitle: string;
  signal: AbortSignal;
  timeoutMs?: number;
}): Promise<{ ok: boolean; reply: string; error: string; threadId: string }> {
  const timeoutMs = opts.timeoutMs ?? 180000;
  let client: CodexWsClient | null = null;
  let threadId = "";
  let turnId = "";
  try {
    let replyText = "";
    let resolveDone!: (status: string) => void;
    const donePromise = new Promise<string>((r) => {
      resolveDone = r;
    });

    client = await CodexWsClient.connect(opts.socketPath, 15000, (ev) => {
      const params = (ev.params ?? {}) as Data;
      if (
        ev.method === "item/completed" &&
        (!params.threadId || params.threadId === threadId)
      ) {
        const text = textFromItems([params.item]);
        if (text) replyText = text;
      }
      if (ev.method === "turn/completed" && params.threadId === threadId) {
        const turn = (params.turn ?? {}) as Data;
        if (!turnId || turn.id === turnId) {
          const text = textFromItems(turn.items);
          if (text) replyText = text;
          resolveDone(String(turn.status ?? "completed"));
        }
      }
    });

    const cwd =
      opts.workspacePath && existsSync(opts.workspacePath)
        ? opts.workspacePath
        : process.cwd();
    const started = await client.rpc("thread/start", {
      cwd,
      ephemeral: opts.ephemeral,
      sandbox: opts.readOnly ? "read-only" : "workspace-write",
      approvalPolicy: "never",
    });
    const thread = started.thread as Data | undefined;
    if (!thread?.id) {
      return { ok: false, reply: "", error: "未返回有效 threadId", threadId: "" };
    }
    threadId = String(thread.id);
    if (!opts.ephemeral && opts.threadTitle) {
      try {
        await client.rpc("thread/name/set", {
          threadId,
          name: opts.threadTitle,
        });
      } catch {
        /* ignore rename failure */
      }
    }

    const turnRes = await client.rpc("turn/start", {
      threadId,
      input: [{ type: "text", text: opts.prompt }],
    });
    const turn = turnRes.turn as Data | undefined;
    turnId = String(turn?.id ?? "");

    const onAbort = () => {
      if (client && turnId) {
        void client
          .rpc("turn/interrupt", { threadId, turnId }, 5000)
          .catch(() => undefined);
      }
      resolveDone("aborted");
    };
    opts.signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => resolveDone("timeout"), timeoutMs);
    let finalStatus = "";
    try {
      finalStatus = await donePromise;
    } finally {
      clearTimeout(timer);
      opts.signal.removeEventListener("abort", onAbort);
    }

    if (finalStatus === "aborted" || opts.signal.aborted) {
      return { ok: false, reply: "", error: "任务已被用户终止", threadId };
    }
    if (finalStatus === "timeout") {
      return { ok: false, reply: "", error: "Codex 原生执行超时", threadId };
    }
    if (finalStatus === "failed" || finalStatus === "interrupted") {
      return { ok: false, reply: "", error: `轮次状态：${finalStatus}`, threadId };
    }

    if (!replyText && !opts.ephemeral) {
      const readRes = await client.rpc("thread/read", {
        threadId,
        includeTurns: true,
      });
      replyText = extractLastAssistantText((readRes.thread ?? {}) as Data);
    }
    if (!replyText) {
      return { ok: false, reply: "", error: "未读取到文本回复", threadId };
    }
    return { ok: true, reply: replyText, error: "", threadId };
  } catch (err) {
    return {
      ok: false,
      reply: "",
      error: `Codex 原生调用失败：${err instanceof Error ? err.message : String(err)}`,
      threadId,
    };
  } finally {
    client?.close();
  }
}

export function readExistingFileUtf8(path: string): string {
  return readFileSync(path, "utf8");
}
