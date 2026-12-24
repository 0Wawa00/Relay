"""Collaborative group chats with inline AI member creation, agent binding, and role assignment."""

from __future__ import annotations

import sqlite3
import uuid
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .agents import ensure_tables as ensure_agent_tables
from .roles import (
    BUILTIN_ROLES,
    VALID_PROMPT_MODES,
    canonical_role_id,
    role_exists,
)
from .roles import ensure_tables as ensure_role_tables
from .workspace import text

Data = dict[str, Any]


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _db_path(data: Path) -> Path:
    data.mkdir(parents=True, exist_ok=True, mode=0o700)
    return data / "workspace.sqlite3"


def ensure_tables(db: sqlite3.Connection) -> None:
    ensure_agent_tables(db)
    ensure_role_tables(db)
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS groups (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            workspace_path TEXT NOT NULL DEFAULT '',
            description TEXT NOT NULL DEFAULT '',
            revision INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        )
        """
    )
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS group_members (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            display_name TEXT NOT NULL,
            role TEXT NOT NULL,
            agent_id TEXT NOT NULL,
            prompt_mode TEXT NOT NULL DEFAULT '',
            prompt_text TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
        """
    )
    existing_cols = {
        r[1] for r in db.execute("PRAGMA table_info(group_members)").fetchall()
    }
    if "prompt_mode" not in existing_cols:
        db.execute(
            "ALTER TABLE group_members ADD COLUMN prompt_mode TEXT NOT NULL DEFAULT ''"
        )
    if "prompt_text" not in existing_cols:
        db.execute(
            "ALTER TABLE group_members ADD COLUMN prompt_text TEXT NOT NULL DEFAULT ''"
        )
    if "session_id" not in existing_cols:
        db.execute(
            "ALTER TABLE group_members ADD COLUMN session_id TEXT NOT NULL DEFAULT ''"
        )


def _validate_members(db: sqlite3.Connection, raw_members: object) -> list[Data]:
    if not isinstance(raw_members, list) or not raw_members:
        raise ValueError("请至少添加一名 AI 成员")
    if len(raw_members) > 12:
        raise ValueError("每个群聊最多支持 12 名 AI 成员")
    validated: list[Data] = []
    seen_names: set[str] = set()
    for idx, item in enumerate(raw_members):
        if not isinstance(item, dict):
            raise TypeError("成员配置格式错误")
        display_name = text(item.get("displayName"), 64).strip()
        if display_name.lower() in seen_names:
            raise ValueError(f"成员显示名重复：{display_name}")
        seen_names.add(display_name.lower())
        role = canonical_role_id(str(item.get("role", "")))
        if not role or not role_exists(db, role):
            raise ValueError(f"成员「{display_name}」缺少有效角色")
        agent_id = str(item.get("agentId", "")).strip()
        if not agent_id:
            raise ValueError(f"成员「{display_name}」未绑定 Agent 连接")
        exists = db.execute(
            "SELECT id FROM agent_connections WHERE id=?", (agent_id,)
        ).fetchone()
        if not exists:
            raise ValueError(f"成员「{display_name}」绑定的 Agent 不存在")
        prompt_mode = str(item.get("promptMode", "")).strip()
        if prompt_mode == "inherit":
            prompt_mode = ""
        if prompt_mode and prompt_mode not in VALID_PROMPT_MODES:
            raise ValueError(f"成员「{display_name}」的提示词模式无效")
        raw_prompt = str(item.get("promptText", ""))
        if "\x00" in raw_prompt:
            raise ValueError(f"成员「{display_name}」的提示词包含无效字符")
        prompt_text = raw_prompt.strip()
        if len(prompt_text.encode("utf-8")) > 16000:
            raise ValueError(f"成员「{display_name}」的提示词超过 16000 字节")
        if prompt_mode in ("append", "override") and not prompt_text:
            raise ValueError(f"成员「{display_name}」的自定义提示词不能为空")
        if prompt_mode in ("", "default"):
            prompt_text = ""
        member_id = str(item.get("id", "")).strip() or uuid.uuid4().hex
        validated.append(
            {
                "id": member_id,
                "displayName": display_name,
                "role": role,
                "agentId": agent_id,
                "promptMode": prompt_mode,
                "promptText": prompt_text,
                "sessionId": str(item.get("sessionId", "")).strip(),
                "sortOrder": idx,
            }
        )
    return validated


def _load_group(db: sqlite3.Connection, group_id: str) -> Data:
    row = db.execute(
        """
        SELECT id, name, workspace_path, description, revision, created_at
        FROM groups WHERE id=?
        """,
        (group_id,),
    ).fetchone()
    if not row:
        raise ValueError("找不到该群聊")
    members_rows = db.execute(
        """
        SELECT m.id, m.display_name, m.role, m.agent_id, m.sort_order, m.created_at,
               a.name, a.kind, a.model, a.status, a.detail,
               m.prompt_mode, m.prompt_text, m.session_id
        FROM group_members m
        LEFT JOIN agent_connections a ON a.id = m.agent_id
        WHERE m.group_id=?
        ORDER BY m.sort_order ASC, m.created_at ASC
        """,
        (group_id,),
    ).fetchall()
    builtin_map = {b["id"]: b for b in BUILTIN_ROLES}
    role_configs = {
        rc[0]: rc[1]
        for rc in db.execute("SELECT role_id, prompt_mode FROM role_configs").fetchall()
    }
    custom_map = {
        cr[0]: (cr[1], cr[2], bool(cr[3]))
        for cr in db.execute(
            "SELECT id, name, access_mode, structured_verdict FROM custom_roles"
        ).fetchall()
    }
    members: list[Data] = []
    for r in members_rows:
        cid = canonical_role_id(r[2])
        if cid in builtin_map:
            b = builtin_map[cid]
            role_name = b["name"]
            role_source = "builtin"
            role_access = b["accessMode"]
            role_prompt_mode = role_configs.get(cid, "default")
            structured_verdict = bool(b["structuredVerdict"])
        elif cid in custom_map:
            cname, caccess, cverdict = custom_map[cid]
            role_name = cname
            role_source = "custom"
            role_access = caccess
            role_prompt_mode = "override"
            structured_verdict = cverdict
        else:
            role_name = r[2]
            role_source = "builtin"
            role_access = "read_only"
            role_prompt_mode = "default"
            structured_verdict = False
        members.append(
            {
                "id": r[0],
                "displayName": r[1],
                "role": cid,
                "roleName": role_name,
                "roleSource": role_source,
                "roleAccessMode": role_access,
                "rolePromptMode": role_prompt_mode,
                "promptMode": r[11] or "",
                "promptText": r[12] or "",
                "sessionId": r[13] or "",
                "structuredVerdict": structured_verdict,
                "agentId": r[3],
                "sortOrder": r[4],
                "createdAt": r[5],
                "agentName": r[6] or "未找到连接",
                "agentKind": r[7] or "",
                "agentModel": r[8] or "",
                "agentStatus": r[9] or "unavailable",
                "agentDetail": r[10] or "",
            }
        )
    return {
        "id": row[0],
        "name": row[1],
        "workspacePath": row[2],
        "description": row[3],
        "revision": row[4],
        "createdAt": row[5],
        "members": members,
    }


def list_groups(data: Path) -> list[Data]:
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        ids = [
            r[0]
            for r in db.execute(
                "SELECT id FROM groups ORDER BY created_at DESC"
            ).fetchall()
        ]
        return [_load_group(db, gid) for gid in ids]


def get_group(data: Path, params: Data) -> Data:
    group_id = text(params.get("id"), 128).strip()
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        return _load_group(db, group_id)


def create_group(data: Path, params: Data) -> Data:
    name = text(params.get("name"), 120).strip()
    workspace_path = str(params.get("workspacePath", "")).strip()
    if workspace_path:
        if "\x00" in workspace_path:
            raise ValueError("项目路径无效")
        resolved = Path(workspace_path).expanduser()
        if not resolved.is_dir():
            raise ValueError(f"项目目录不存在：{workspace_path}")
        workspace_path = str(resolved.resolve())
    description = str(params.get("description", "")).strip()[:500]
    group_id = uuid.uuid4().hex
    now = _now()

    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        db.execute("BEGIN IMMEDIATE")
        members = _validate_members(db, params.get("members"))
        db.execute(
            """
            INSERT INTO groups (id, name, workspace_path, description, revision, created_at)
            VALUES (?, ?, ?, ?, 1, ?)
            """,
            (group_id, name, workspace_path, description, now),
        )
        for member in members:
            db.execute(
                """
                INSERT INTO group_members
                (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    member["id"],
                    group_id,
                    member["displayName"],
                    member["role"],
                    member["agentId"],
                    member["promptMode"],
                    member["promptText"],
                    member["sessionId"],
                    member["sortOrder"],
                    now,
                ),
            )
        return _load_group(db, group_id)


def update_group(data: Path, params: Data) -> Data:
    group_id = text(params.get("id"), 128).strip()
    expected_rev = params.get("revision")
    name = text(params.get("name"), 120).strip()
    workspace_path = str(params.get("workspacePath", "")).strip()
    if workspace_path:
        if "\x00" in workspace_path:
            raise ValueError("项目路径无效")
        resolved = Path(workspace_path).expanduser()
        if not resolved.is_dir():
            raise ValueError(f"项目目录不存在：{workspace_path}")
        workspace_path = str(resolved.resolve())
    description = str(params.get("description", "")).strip()[:500]
    now = _now()

    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT revision FROM groups WHERE id=?", (group_id,)
        ).fetchone()
        if not row:
            raise ValueError("找不到该群聊")
        if expected_rev is not None and row[0] != expected_rev:
            raise ValueError("群聊已更新，请刷新后重试")
        members = _validate_members(db, params.get("members"))
        db.execute(
            """
            UPDATE groups
            SET name=?, workspace_path=?, description=?, revision=revision+1
            WHERE id=?
            """,
            (name, workspace_path, description, group_id),
        )
        db.execute("DELETE FROM group_members WHERE group_id=?", (group_id,))
        for member in members:
            db.execute(
                """
                INSERT INTO group_members
                (id, group_id, display_name, role, agent_id, prompt_mode, prompt_text, session_id, sort_order, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    member["id"],
                    group_id,
                    member["displayName"],
                    member["role"],
                    member["agentId"],
                    member["promptMode"],
                    member["promptText"],
                    member["sessionId"],
                    member["sortOrder"],
                    now,
                ),
            )
        return _load_group(db, group_id)


def remove_group(data: Path, params: Data) -> Data:
    group_id = text(params.get("id"), 128).strip()
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        db.execute("BEGIN IMMEDIATE")
        for table in ("group_messages", "group_runs"):
            exists = db.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
                (table,),
            ).fetchone()
            if exists:
                db.execute(f"DELETE FROM {table} WHERE group_id=?", (group_id,))
        db.execute("DELETE FROM group_members WHERE group_id=?", (group_id,))
        cur = db.execute("DELETE FROM groups WHERE id=?", (group_id,))
        if cur.rowcount == 0:
            raise ValueError("找不到该群聊")
    return {"removed": True, "id": group_id}


def update_member_session(data: Path, member_id: str, session_id: str) -> None:
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        db.execute(
            "UPDATE group_members SET session_id=? WHERE id=?",
            (session_id.strip(), member_id),
        )


def group_dispatch(data: Path, method: str, params: Data) -> Data:
    if method == "group.list":
        return {"groups": list_groups(data)}
    if method == "group.get":
        return {"group": get_group(data, params)}
    if method == "group.create":
        return {"group": create_group(data, params)}
    if method == "group.update":
        return {"group": update_group(data, params)}
    if method == "group.remove":
        return remove_group(data, params)
    raise ValueError("不支持的群聊操作")
