import { app, BrowserWindow, ipcMain, session, dialog, safeStorage } from "electron";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

const allowed = new Set([
  "system.status",
  "local.list",
  "local.get",
  "local.remove",
  "local.create",
  "local.update",
  "copy.export",
  "workspace.pick",
  "agent.detect",
  "agent.list",
  "agent.save",
  "agent.remove",
  "agent.test",
  "agent.startCodexDaemon",
  "agent.bindAntigravitySession",
  "role.list",
  "role.configure",
  "role.reset",
  "role.createCustom",
  "role.updateCustom",
  "role.removeCustom",
  "group.list",
  "group.get",
  "group.create",
  "group.update",
  "group.remove",
  "chat.state",
  "chat.send",
  "chat.stop",
  "chat.pause",
  "chat.resume",
  "chat.accept",
]);

function secretsPath() {
  return join(app.getPath("userData"), "secrets.json");
}

function readSecrets(): Record<string, string> {
  const file = secretsPath();
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeSecrets(map: Record<string, string>) {
  writeFileSync(secretsPath(), JSON.stringify(map), { mode: 0o600 });
}

function saveSecret(id: string, secret: string) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("当前系统安全存储不可用，无法安全保存 API Key");
  }
  const map = readSecrets();
  map[id] = safeStorage.encryptString(secret).toString("base64");
  writeSecrets(map);
}

function loadSecret(id: string): string {
  const map = readSecrets();
  const encoded = map[id];
  if (!encoded) return "";
  if (!safeStorage.isEncryptionAvailable()) return "";
  try {
    return safeStorage.decryptString(Buffer.from(encoded, "base64"));
  } catch {
    return "";
  }
}

function deleteSecret(id: string) {
  const map = readSecrets();
  if (id in map) {
    delete map[id];
    writeSecrets(map);
  }
}

function connect() {
  const root = process.resourcesPath;
  const userData = app.getPath("userData");
  const socketPath = join(userData, "relayd.sock");
  const child = spawn(
    process.execPath,
    [join(root, "relayd/main.js"), userData, socketPath],
    {
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        LANG: "en_US.UTF-8",
        HOME: process.env.HOME || "",
        PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
        USER: process.env.USER || "",
        ...(process.env.CODEX_HOME
          ? { CODEX_HOME: process.env.CODEX_HOME }
          : {}),
        ...(process.env.ANTIGRAVITY_LS_ADDRESS
          ? { ANTIGRAVITY_LS_ADDRESS: process.env.ANTIGRAVITY_LS_ADDRESS }
          : {}),
      },
    },
  );
  let next = 0;
  let offline = false;
  let socket: Socket | null = null;
  const pending = new Map<number, (response: unknown) => void>();
  const readyPromise = new Promise<Socket>((resolve, reject) => {
    const rl = createInterface({ input: child.stdout });
    const timer = setTimeout(() => {
      reject(new Error("后台启动超时"));
    }, 10000);
    rl.on("line", (line) => {
      if (!line.startsWith("READY ")) return;
      clearTimeout(timer);
      rl.close();
      const targetSock = line.slice("READY ".length).trim() || socketPath;
      const client = createConnection(targetSock);
      let buf = "";
      client.setEncoding("utf8");
      client.on("connect", () => {
        socket = client;
        resolve(client);
      });
      client.on("data", (chunk: string) => {
        buf += chunk;
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const raw = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          idx = buf.indexOf("\n");
          if (!raw) continue;
          try {
            const response = JSON.parse(raw);
            pending.get(response.id)?.(response);
          } catch {
            close();
          }
        }
      });
      client.on("error", (err) => {
        clearTimeout(timer);
        if (!socket) reject(err);
        else close();
      });
      client.on("close", close);
    });
  });
  function close() {
    offline = true;
    for (const finish of pending.values())
      finish({ error: "后台已断开，请退出后重新打开 Relay" });
    pending.clear();
  }
  child.on("exit", close);
  child.on("error", close);
  app.on("before-quit", () => {
    socket?.end();
    child.kill("SIGTERM");
  });

  async function callBackend(
    method: string,
    params: unknown,
    timeoutMs = 15000,
  ): Promise<unknown> {
    if (offline) throw new Error("后台不可用，请重新打开 Relay");
    const client = socket ?? (await readyPromise);
    if (offline) throw new Error("后台不可用，请重新打开 Relay");
    const id = ++next;
    const message = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    if (Buffer.byteLength(message) > 1024 * 1024)
      throw new Error("请求内容过长");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("请求超时，请刷新后核对结果"));
      }, timeoutMs);
      pending.set(id, (data) => {
        clearTimeout(timer);
        pending.delete(id);
        const reply = data as { error?: string; result?: unknown };
        if (reply.error) reject(new Error(reply.error));
        else resolve(reply.result);
      });
      client.write(message + "\n");
    });
  }

  ipcMain.handle("relay", async (event, method: string, params: unknown) => {
    if (
      !allowed.has(method) ||
      event.senderFrame !== windowRef?.webContents.mainFrame
    ) {
      throw new Error("Request denied");
    }
    if (method === "workspace.pick") {
      if (!windowRef) return "";
      const result = await dialog.showOpenDialog(windowRef, {
        title: "选择项目目录",
        properties: ["openDirectory", "createDirectory"],
      });
      if (result.canceled || !result.filePaths[0]) return "";
      return result.filePaths[0];
    }
    if (method === "copy.export") {
      const copy = params as { name: string; source: string };
      if (
        !windowRef ||
        typeof copy.name !== "string" ||
        typeof copy.source !== "string" ||
        Buffer.byteLength(copy.source) > 65536
      )
        throw new Error("副本格式错误");
      const result = await dialog.showSaveDialog(windowRef, {
        defaultPath: "Relay-" + copy.name.replace(/[^a-zA-Z0-9._一-龥-]/g, "_"),
        title: "导出新副本",
      });
      if (result.canceled || !result.filePath) return false;
      try {
        await writeFile(result.filePath, copy.source, {
          flag: "wx",
          mode: 0o600,
        });
      } catch {
        throw new Error("请使用尚不存在的文件名，并检查目录权限。");
      }
      return true;
    }
    if (method === "agent.save") {
      const raw =
        params && typeof params === "object"
          ? { ...(params as Record<string, unknown>) }
          : {};
      const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
      const clearSecret = raw.clearSecret === true;
      delete raw.apiKey;
      delete raw.clearSecret;
      const agentId =
        typeof raw.id === "string" && raw.id.trim()
          ? raw.id.trim()
          : randomUUID().replaceAll("-", "");
      raw.id = agentId;
      if (apiKey) {
        saveSecret(agentId, apiKey);
        raw.hasSecret = true;
      } else if (clearSecret) {
        deleteSecret(agentId);
        raw.hasSecret = false;
      }
      return callBackend(method, raw, 25000);
    }
    if (method === "agent.test") {
      const raw =
        params && typeof params === "object"
          ? { ...(params as Record<string, unknown>) }
          : {};
      const id = typeof raw.id === "string" ? raw.id.trim() : "";
      const secret = id ? loadSecret(id) : "";
      if (secret) raw._secret = secret;
      return callBackend(method, raw, 30000);
    }
    if (method === "agent.remove") {
      const result = await callBackend(method, params, 15000);
      const raw =
        params && typeof params === "object"
          ? (params as Record<string, unknown>)
          : {};
      if (typeof raw.id === "string" && raw.id.trim()) {
        deleteSecret(raw.id.trim());
      }
      return result;
    }
    if (method === "agent.detect" || method === "agent.startCodexDaemon") {
      return callBackend(method, params, 30000);
    }
    if (method === "chat.send" || method === "chat.resume") {
      const raw =
        params && typeof params === "object"
          ? { ...(params as Record<string, unknown>) }
          : {};
      const secretsMap = readSecrets();
      const decrypted: Record<string, string> = {};
      const groupId = typeof raw.groupId === "string" ? raw.groupId.trim() : "";
      let allowedAgentIds: Set<string> | null = null;
      if (groupId) {
        try {
          const groupRes = (await callBackend(
            "group.get",
            { id: groupId },
            10000,
          )) as { group?: { members?: Array<{ agentId?: string }> } };
          if (Array.isArray(groupRes.group?.members)) {
            allowedAgentIds = new Set(
              groupRes.group.members
                .map((m) => String(m.agentId ?? "").trim())
                .filter(Boolean),
            );
          }
        } catch {
          allowedAgentIds = null;
        }
      }
      for (const id of Object.keys(secretsMap)) {
        if (allowedAgentIds && !allowedAgentIds.has(id)) continue;
        const val = loadSecret(id);
        if (val) decrypted[id] = val;
      }
      if (Object.keys(decrypted).length > 0) {
        raw._secrets = decrypted;
      }
      return callBackend(method, raw, 20000);
    }
    return callBackend(method, params, 15000);
  });
}

let quitting = false;
app.on("before-quit", () => {
  quitting = true;
});
let windowRef: BrowserWindow | undefined;
function openWindow() {
  if (windowRef) {
    if (windowRef.isMinimized()) windowRef.restore();
    windowRef.show();
    return;
  }
  const win = new BrowserWindow({
    title: "Relay",
    width: 1340,
    height: 860,
    minWidth: 390,
    minHeight: 620,
    backgroundColor: "#fafafe",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 19 },
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(__dirname, "../preload/index.cjs"),
    },
  });
  windowRef = win;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on("closed", () => {
    windowRef = undefined;
  });
  void win.loadFile(join(__dirname, "../../ui/index.html"));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (app.isReady()) openWindow();
  });
  app.on("window-all-closed", () => {
    /* Stay resident until Cmd+Q. */
  });
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler(
      (_contents, _permission, callback) => callback(false),
    );
    connect();
    openWindow();
    app.on("activate", openWindow);
  });
}
