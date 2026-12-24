"""System built-in roles, custom roles, and 3-mode prompt resolution."""

from __future__ import annotations

import sqlite3
import uuid
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .workspace import text

Data = dict[str, Any]

VALID_PROMPT_MODES = ("default", "append", "override")
VALID_ACCESS_MODES = ("read_only", "workspace_write")

# Legacy alias so previously saved groups using "reviewer" keep working seamlessly.
ROLE_ALIASES: dict[str, str] = {"reviewer": "code_reviewer"}

BUILTIN_ROLES: list[Data] = [
    {
        "id": "architect",
        "name": "方案设计者",
        "description": "负责需求拆解、架构边界与技术方案设计，不直接修改代码。",
        "accessMode": "read_only",
        "structuredVerdict": False,
        "defaultPrompt": (
            "你是 Relay 协作群中的【方案设计者】。"
            "请围绕用户原始要求，输出结构清晰、边界明确、可落地验证的技术方案："
            "包括问题根因/背景、核心设计、改动范围、兼容性与风险、测试与验收计划。"
            "运行在只读模式，不要直接修改代码，也不要虚构未核实的事实。"
        ),
    },
    {
        "id": "design_reviewer",
        "name": "方案评审者",
        "description": "独立审查技术方案的完整性、风险、兼容性与边界，输出结构化评审结论。",
        "accessMode": "read_only",
        "structuredVerdict": True,
        "defaultPrompt": (
            "你是 Relay 协作群中的【方案评审者】。"
            "请运行在只读、无历史偏见的独立视角下，逐项对照用户原始要求审查设计方案："
            "重点检查遗漏边界、架构耦合、兼容性风险、安全/权限漏洞以及测试验收是否可证伪。"
            "只指出有依据的阻塞项与改进建议，不要凭感觉放行。"
        ),
    },
    {
        "id": "developer",
        "name": "开发者",
        "description": "在授权项目目录内复现问题、完成最小修改并运行相关测试。",
        "accessMode": "workspace_write",
        "structuredVerdict": False,
        "defaultPrompt": (
            "你是 Relay 协作群中的【开发者】。"
            "请围绕用户需求与（如有）审查阻塞项，在当前项目目录中完成最小、准确的修改，并运行相关测试验证。"
            "不要跳过检查，不要声称未运行的测试已通过，不要自行核销审查阻塞项。"
            "完成后简要说明：修改了哪些文件、运行了什么测试及实际结果。"
        ),
    },
    {
        "id": "code_reviewer",
        "name": "代码评审者",
        "description": "在独立只读无历史线程中逐项审查代码差异与测试证据。",
        "accessMode": "read_only",
        "structuredVerdict": True,
        "defaultPrompt": (
            "你是 Relay 协作群中的【代码评审者】。"
            "你运行在只读、无历史上下文的独立线程中，严禁修改代码。"
            "请严格依据用户原始要求、当前代码差异快照和实际验证证据进行逐项核对，"
            "指出具体文件、原因、触发条件与修复建议，不要凭猜测放行。"
        ),
    },
    {
        "id": "tester",
        "name": "测试工程师",
        "description": "补充自动化测试、执行验证命令并记录真实通过/失败/未执行证据。",
        "accessMode": "workspace_write",
        "structuredVerdict": False,
        "defaultPrompt": (
            "你是 Relay 协作群中的【测试工程师】。"
            "请针对原始需求与最新改动编写或补充可复现的测试，实际运行验证命令，"
            "如实区分已通过、失败、未执行与环境阻塞。不要将局部或模拟测试汇报为真机全量通过。"
        ),
    },
    {
        "id": "general",
        "name": "通用成员",
        "description": "通用只读协作助手，用于问答、梳理与辅助分析。",
        "accessMode": "read_only",
        "structuredVerdict": False,
        "defaultPrompt": (
            "你是 Relay 协作群中的【通用成员】。"
            "请基于当前提供的事实和用户要求清晰回答问题或提供分析建议，默认只读，不修改项目文件。"
        ),
    },
]

_BUILTIN_MAP: dict[str, Data] = {r["id"]: r for r in BUILTIN_ROLES}

VERDICT_SUFFIX = (
    "\n\n请在回复最后附上一个 JSON 代码块：\n"
    "```json\n"
    '{"verdict": "approved" | "changes_required" | "needs_info", '
    '"blocking": ["仅列出阻塞问题，无阻塞则为空数组"], '
    '"summary": "一句话总结"}\n'
    "```"
)


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _db_path(data: Path) -> Path:
    data.mkdir(parents=True, exist_ok=True, mode=0o700)
    return data / "workspace.sqlite3"


def ensure_tables(db: sqlite3.Connection) -> None:
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS role_configs (
            role_id TEXT PRIMARY KEY,
            prompt_mode TEXT NOT NULL,
            prompt_text TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL
        )
        """
    )
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS custom_roles (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            access_mode TEXT NOT NULL,
            prompt_text TEXT NOT NULL,
            structured_verdict INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )


def resolve_prompt(default_prompt: str, prompt_mode: str, prompt_text: str) -> str:
    """Resolve effective system prompt under default / append / override mode."""
    extra = prompt_text.strip()
    if prompt_mode == "override":
        return extra or default_prompt
    if prompt_mode == "append" and extra:
        return f"{default_prompt}\n\n【补充规则与约束】\n{extra}"
    return default_prompt


def canonical_role_id(role_id: str) -> str:
    raw = role_id.strip()
    return ROLE_ALIASES.get(raw, raw)


def list_roles(data: Path) -> list[Data]:
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        configs = {
            r[0]: (r[1], r[2], r[3])
            for r in db.execute(
                "SELECT role_id, prompt_mode, prompt_text, updated_at FROM role_configs"
            ).fetchall()
        }
        custom_rows = db.execute(
            """
            SELECT id, name, description, access_mode, prompt_text,
                   structured_verdict, created_at, updated_at
            FROM custom_roles
            ORDER BY created_at ASC
            """
        ).fetchall()

    result: list[Data] = []
    for base in BUILTIN_ROLES:
        rid = base["id"]
        mode, custom_text, updated_at = configs.get(rid, ("default", "", ""))
        if mode not in VALID_PROMPT_MODES:
            mode = "default"
        result.append(
            {
                "id": rid,
                "name": base["name"],
                "description": base["description"],
                "source": "builtin",
                "accessMode": base["accessMode"],
                "structuredVerdict": bool(base["structuredVerdict"]),
                "defaultPrompt": base["defaultPrompt"],
                "promptMode": mode,
                "promptText": custom_text,
                "effectivePrompt": resolve_prompt(
                    base["defaultPrompt"], mode, custom_text
                ),
                "updatedAt": updated_at,
            }
        )
    for row in custom_rows:
        result.append(
            {
                "id": row[0],
                "name": row[1],
                "description": row[2],
                "source": "custom",
                "accessMode": row[3],
                "structuredVerdict": bool(row[5]),
                "defaultPrompt": "",
                "promptMode": "override",
                "promptText": row[4],
                "effectivePrompt": row[4],
                "createdAt": row[6],
                "updatedAt": row[7],
            }
        )
    return result


def resolve_role(data: Path, role_id: str) -> Data:
    cid = canonical_role_id(role_id)
    for role in list_roles(data):
        if role["id"] == cid:
            return role
    raise ValueError(f"角色不存在：{role_id}")


def role_exists(db: sqlite3.Connection, role_id: str) -> bool:
    ensure_tables(db)
    cid = canonical_role_id(role_id)
    if cid in _BUILTIN_MAP:
        return True
    row = db.execute("SELECT id FROM custom_roles WHERE id=?", (cid,)).fetchone()
    return bool(row)


def build_execution_prompt(role: Data) -> str:
    base = str(role["effectivePrompt"]).strip()
    if role.get("structuredVerdict"):
        return base + VERDICT_SUFFIX
    return base


def configure_builtin_role(data: Path, params: Data) -> Data:
    role_id = canonical_role_id(str(params.get("id", "")))
    if role_id not in _BUILTIN_MAP:
        raise ValueError("仅系统内置角色支持三种提示词配置方式")
    prompt_mode = str(params.get("promptMode", "")).strip()
    if prompt_mode not in VALID_PROMPT_MODES:
        raise ValueError("提示词配置方式必须是 default、append 或 override")
    raw_text = str(params.get("promptText", ""))
    if "\x00" in raw_text:
        raise ValueError("提示词包含无效字符")
    prompt_text = raw_text.strip()
    if len(prompt_text.encode("utf-8")) > 16000:
        raise ValueError("提示词超过 16000 字节")
    if prompt_mode == "override" and not prompt_text:
        raise ValueError("覆盖模式下提示词不能为空")
    if prompt_mode == "append" and not prompt_text:
        raise ValueError("增量补充模式下请输入要追加的内容")
    if prompt_mode == "default":
        prompt_text = ""

    now = _now()
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        db.execute(
            """
            INSERT OR REPLACE INTO role_configs (role_id, prompt_mode, prompt_text, updated_at)
            VALUES (?, ?, ?, ?)
            """,
            (role_id, prompt_mode, prompt_text, now),
        )
    return resolve_role(data, role_id)


def reset_builtin_role(data: Path, params: Data) -> Data:
    role_id = canonical_role_id(str(params.get("id", "")))
    if role_id not in _BUILTIN_MAP:
        raise ValueError("找不到该系统内置角色")
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        db.execute("DELETE FROM role_configs WHERE role_id=?", (role_id,))
    return resolve_role(data, role_id)


def create_custom_role(data: Path, params: Data) -> Data:
    name = text(params.get("name"), 64).strip()
    description = str(params.get("description", "")).strip()[:240]
    access_mode = str(params.get("accessMode", "read_only")).strip()
    if access_mode not in VALID_ACCESS_MODES:
        raise ValueError("权限模式必须是 read_only 或 workspace_write")
    prompt_text = text(params.get("promptText"), 16000).strip()
    structured = 1 if params.get("structuredVerdict") else 0
    role_id = "custom_" + uuid.uuid4().hex[:12]
    now = _now()

    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        db.execute(
            """
            INSERT INTO custom_roles
            (id, name, description, access_mode, prompt_text, structured_verdict, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                role_id,
                name,
                description,
                access_mode,
                prompt_text,
                structured,
                now,
                now,
            ),
        )
    return resolve_role(data, role_id)


def update_custom_role(data: Path, params: Data) -> Data:
    role_id = text(params.get("id"), 128).strip()
    if role_id in _BUILTIN_MAP:
        raise ValueError("系统内置角色请使用 promptMode 配置")
    name = text(params.get("name"), 64).strip()
    description = str(params.get("description", "")).strip()[:240]
    access_mode = str(params.get("accessMode", "read_only")).strip()
    if access_mode not in VALID_ACCESS_MODES:
        raise ValueError("权限模式必须是 read_only 或 workspace_write")
    prompt_text = text(params.get("promptText"), 16000).strip()
    structured = 1 if params.get("structuredVerdict") else 0
    now = _now()

    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        cur = db.execute(
            """
            UPDATE custom_roles
            SET name=?, description=?, access_mode=?, prompt_text=?,
                structured_verdict=?, updated_at=?
            WHERE id=?
            """,
            (name, description, access_mode, prompt_text, structured, now, role_id),
        )
        if cur.rowcount == 0:
            raise ValueError("找不到该自定义角色")
    return resolve_role(data, role_id)


def remove_custom_role(data: Path, params: Data) -> Data:
    role_id = text(params.get("id"), 128).strip()
    if role_id in _BUILTIN_MAP:
        raise ValueError("系统内置角色不可删除")
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        table = db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='group_members'"
        ).fetchone()
        if table:
            used = db.execute(
                "SELECT count(*) FROM group_members WHERE role=?", (role_id,)
            ).fetchone()[0]
            if used > 0:
                raise ValueError(
                    f"该自定义角色正被 {used} 个群成员使用，请先调整成员角色"
                )
        cur = db.execute("DELETE FROM custom_roles WHERE id=?", (role_id,))
        if cur.rowcount == 0:
            raise ValueError("找不到该自定义角色")
    return {"removed": True, "id": role_id}


def role_dispatch(data: Path, method: str, params: Data) -> Data:
    if method == "role.list":
        return {"roles": list_roles(data)}
    if method == "role.configure":
        return {"role": configure_builtin_role(data, params)}
    if method == "role.reset":
        return {"role": reset_builtin_role(data, params)}
    if method == "role.createCustom":
        return {"role": create_custom_role(data, params)}
    if method == "role.updateCustom":
        return {"role": update_custom_role(data, params)}
    if method == "role.removeCustom":
        return remove_custom_role(data, params)
    raise ValueError("不支持的角色操作")
