import { resolve } from "node:path";
import { recoverStaleRuns } from "./chat.js";
import { defaultSocketPath, startUnixServer } from "./server.js";

async function main(): Promise<void> {
  const rawDataDir = process.argv[2];
  if (!rawDataDir) {
    process.stderr.write("Usage: relayd <dataDir> [socketPath]\n");
    process.exit(1);
  }
  const dataDir = resolve(rawDataDir);
  const socketPath = process.argv[3] ? resolve(process.argv[3]) : defaultSocketPath(dataDir);

  recoverStaleRuns(dataDir);
  const instance = await startUnixServer(dataDir, socketPath);
  process.stdout.write(`READY ${instance.socketPath}\n`);

  const shutdown = async () => {
    try {
      await instance.close();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}

void main();
