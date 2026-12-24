import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Data = Record<string, unknown>;

export function nowIso(): string {
  return new Date().toISOString();
}

export function validText(value: unknown, limit = 4000): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new Error("请填写有效内容");
  }
  if (Buffer.byteLength(value, "utf8") > limit) {
    throw new Error(`内容超过 ${limit} 字节`);
  }
  return value;
}

export function ensureDataDir(dataDir: string): string {
  if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  }
  return dataDir;
}

export function openDatabase(dataDir: string): DatabaseSync {
  ensureDataDir(dataDir);
  const dbPath = join(dataDir, "workspace.sqlite3");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  ensureSchema(db);
  try {
    chmodSync(dbPath, 0o600);
  } catch {
    /* ignore chmod failure on restricted filesystems */
  }
  return db;
}

export function withDb<T>(dataDir: string, fn: (db: DatabaseSync) => T): T {
  const db = openDatabase(dataDir);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

export function withTx<T>(dataDir: string, fn: (db: DatabaseSync) => T): T {
  return withDb(dataDir, (db) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn(db);
      db.exec("COMMIT");
      return result;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  });
}

export function ensureSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      body TEXT NOT NULL,
      modified INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS commands (
      id TEXT PRIMARY KEY,
      digest TEXT NOT NULL,
      task TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_connections (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      model TEXT NOT NULL,
      has_secret INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      detail TEXT NOT NULL,
      checked_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS role_configs (
      role_id TEXT PRIMARY KEY,
      prompt_mode TEXT NOT NULL,
      prompt_text TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS custom_roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      access_mode TEXT NOT NULL,
      prompt_text TEXT NOT NULL,
      structured_verdict INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      workspace_path TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_members (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      prompt_mode TEXT NOT NULL DEFAULT '',
      prompt_text TEXT NOT NULL DEFAULT '',
      session_id TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_messages (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      sender_kind TEXT NOT NULL,
      member_id TEXT NOT NULL DEFAULT '',
      member_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sent',
      run_id TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT 'chat',
      verdict TEXT NOT NULL DEFAULT '',
      diff_text TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS group_runs (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      control_epoch INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL,
      mode TEXT NOT NULL,
      requirement TEXT NOT NULL,
      round INTEGER NOT NULL DEFAULT 0,
      max_rounds INTEGER NOT NULL DEFAULT 2,
      active_member_id TEXT NOT NULL DEFAULT '',
      latest_diff TEXT NOT NULL DEFAULT '',
      latest_verdict TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const memberCols = new Set(
    (
      db.prepare("PRAGMA table_info(group_members)").all() as Array<{
        name: string;
      }>
    ).map((r) => r.name),
  );
  if (!memberCols.has("prompt_mode")) {
    db.exec(
      "ALTER TABLE group_members ADD COLUMN prompt_mode TEXT NOT NULL DEFAULT ''",
    );
  }
  if (!memberCols.has("prompt_text")) {
    db.exec(
      "ALTER TABLE group_members ADD COLUMN prompt_text TEXT NOT NULL DEFAULT ''",
    );
  }
  if (!memberCols.has("session_id")) {
    db.exec(
      "ALTER TABLE group_members ADD COLUMN session_id TEXT NOT NULL DEFAULT ''",
    );
  }
}
