import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { agentDispatch } from "./agents.js";
import { chatDispatch } from "./chat.js";
import { ensureDataDir, type Data } from "./db.js";
import { groupDispatch } from "./groups.js";
import { roleDispatch } from "./roles.js";
import { workspaceDispatch } from "./workspace.js";

export async function dispatch(
  dataDir: string,
  method: string,
  params: Data,
): Promise<Data> {
  if (method === "system.status") {
    return {
      runtime: `node-${process.versions.node}`,
      mode: "local",
      transport: "unix-socket",
    };
  }
  if (method.startsWith("agent.")) {
    return agentDispatch(dataDir, method, params);
  }
  if (method.startsWith("chat.")) {
    return chatDispatch(dataDir, method, params);
  }
  if (method.startsWith("role.")) {
    return roleDispatch(dataDir, method, params);
  }
  if (method.startsWith("group.")) {
    return groupDispatch(dataDir, method, params);
  }
  return workspaceDispatch(dataDir, method, params);
}

export function defaultSocketPath(dataDir: string): string {
  return join(ensureDataDir(dataDir), "relayd.sock");
}

function handleConnection(
  socket: Socket,
  dataDir: string,
  handler: (dataDir: string, method: string, params: Data) => Data | Promise<Data>,
): void {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      newlineIndex = buffer.indexOf("\n");
      if (!line) continue;
      void (async () => {
        let requestId: unknown = null;
        try {
          const req = JSON.parse(line) as {
            id?: unknown;
            method?: string;
            params?: Data;
          };
          requestId = req.id ?? null;
          const result = await handler(
            dataDir,
            String(req.method ?? ""),
            req.params ?? {},
          );
          socket.write(
            JSON.stringify({ jsonrpc: "2.0", id: requestId, result }) + "\n",
          );
        } catch (err) {
          const message =
            err instanceof Error ? err.message : "后台处理失败，请重试";
          socket.write(
            JSON.stringify({ jsonrpc: "2.0", id: requestId, error: message }) +
              "\n",
          );
        }
      })();
    }
  });
}

export async function startUnixServer(
  dataDir: string,
  socketPath = defaultSocketPath(dataDir),
  handler: (dataDir: string, method: string, params: Data) => Data | Promise<Data> = dispatch,
): Promise<{ server: Server; socketPath: string; close: () => Promise<void> }> {
  ensureDataDir(dataDir);
  if (existsSync(socketPath)) {
    try {
      unlinkSync(socketPath);
    } catch {
      /* ignore stale removal errors */
    }
  }
  const server = createServer((socket) =>
    handleConnection(socket, dataDir, handler),
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      try {
        chmodSync(socketPath, 0o600);
      } catch {
        /* ignore chmod errors */
      }
      resolve();
    });
  });
  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (existsSync(socketPath)) {
      try {
        unlinkSync(socketPath);
      } catch {
        /* ignore cleanup errors */
      }
    }
  };
  return { server, socketPath, close };
}
