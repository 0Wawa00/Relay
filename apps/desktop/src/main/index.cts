import { app, BrowserWindow, ipcMain, session, dialog } from "electron";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { writeFile } from "node:fs/promises";
const allowed = new Set([
  "system.status",
  "local.list",
  "local.get",
  "local.remove",
  "local.create",
  "local.update",
  "copy.export",
]);

function connect() {
  const root = process.resourcesPath;
  const child = spawn(
    join(root, "python/bin/python3.12"),
    [
      "-I",
      "-B",
      "-S",
      "-u",
      join(root, "relayd/server.py"),
      app.getPath("userData"),
    ],
    { stdio: ["pipe", "pipe", "inherit"], env: { LANG: "en_US.UTF-8" } },
  );
  let next = 0;
  let offline = false;
  const pending = new Map<number, (response: unknown) => void>();
  function close() {
    offline = true;
    for (const finish of pending.values())
      finish({ error: "后台已断开，请退出后重新打开 Relay" });
  }
  child.on("exit", close);
  child.on("error", close);
  child.stdin.on("error", close);
  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      const response = JSON.parse(line);
      pending.get(response.id)?.(response);
    } catch {
      close();
    }
  });
  app.on("before-quit", () => child.stdin.end());
  ipcMain.handle("relay", async (event, method: string, params: unknown) => {
    if (
      !allowed.has(method) ||
      event.senderFrame !== windowRef?.webContents.mainFrame
    ) {
      throw new Error("Request denied");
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
    if (offline) throw new Error("后台不可用，请重新打开 Relay");
    const id = ++next;
    const message = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    if (Buffer.byteLength(message) > 1024 * 1024)
      throw new Error("请求内容过长");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("请求超时，请刷新后核对结果"));
      }, 15000);
      pending.set(id, (data) => {
        clearTimeout(timer);
        pending.delete(id);
        const reply = data as { error?: string; result?: unknown };
        if (reply.error) reject(new Error(reply.error));
        else resolve(reply.result);
      });
      child.stdin.write(message + "\n");
    });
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
