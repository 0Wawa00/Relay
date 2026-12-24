"""Agent connection management, local CLI detection, and live connectivity checks."""

from __future__ import annotations

import base64
import json
import os
import plistlib
import shutil
import sqlite3
import subprocess
import tempfile
import urllib.error
import urllib.request
import uuid
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .native_antigravity import bind_conversation, inspect_antigravity_desktop
from .native_codex import inspect_codex_desktop, start_codex_daemon
from .workspace import text

Data = dict[str, Any]

VALID_KINDS = (
    "codex_desktop",
    "codex_cli",
    "antigravity_desktop",
    "antigravity_cli",
    "openai_compat",
)
VALID_STATUSES = ("available", "needs_login", "unavailable", "unverified", "error")


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _db_path(data: Path) -> Path:
    data.mkdir(parents=True, exist_ok=True, mode=0o700)
    return data / "workspace.sqlite3"


def ensure_tables(db: sqlite3.Connection) -> None:
    db.execute(
        """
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
        )
        """
    )


def _search_path() -> str:
    parts: list[str] = []
    current = os.environ.get("PATH", "")
    if current:
        parts.extend(p for p in current.split(os.pathsep) if p)
    home = Path.home()
    for candidate in (
        str(home / ".local/bin"),
        str(home / ".npm-global/bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
    ):
        if candidate not in parts:
            parts.append(candidate)
    return os.pathsep.join(parts)


def resolve_cli(kind: str, configured: str = "") -> str | None:
    if configured and configured.strip():
        candidate = configured.strip()
        if Path(candidate).is_file() and os.access(candidate, os.X_OK):
            return candidate
        found = shutil.which(candidate, path=_search_path())
        if found:
            return found
    binary = "codex" if kind == "codex_cli" else "agy"
    return shutil.which(binary, path=_search_path())


def cli_env() -> dict[str, str]:
    env = dict(os.environ)
    env["PATH"] = _search_path()
    env.setdefault("HOME", str(Path.home()))
    env.setdefault("LANG", "en_US.UTF-8")
    return env


def _run_probe(cmd: list[str], timeout: float = 10.0) -> tuple[int, str]:
    try:
        proc = subprocess.run(
            cmd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=cli_env(),
            check=False,
        )
    except subprocess.TimeoutExpired:
        return -1, "探测超时"
    except OSError as exc:
        return -1, str(exc)
    output = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()
    return proc.returncode, output


def _probe_codex(binary: str) -> tuple[str, str]:
    code, ver = _run_probe([binary, "--version"])
    version_line = ver.splitlines()[0].strip() if ver else "codex"
    if code != 0:
        return "unavailable", f"无法运行 {binary}：{version_line}"
    login_code, login_out = _run_probe([binary, "login", "status"])
    detail_line = " ".join(login_out.split())
    if login_code == 0 and "logged in" in login_out.lower():
        return "available", f"{version_line} · {detail_line}"
    return "needs_login", f"{version_line} · {detail_line or '请先执行 codex login'}"


def _probe_antigravity(binary: str) -> tuple[str, str]:
    code, ver = _run_probe([binary, "--version"])
    version_line = ver.splitlines()[0].strip() if ver else "agy"
    if code != 0:
        return "unavailable", f"无法运行 {binary}：{version_line}"
    return "available", f"{version_line} · 已检测到 agy CLI"


def _probe_antigravity_desktop(configured: str = "") -> tuple[str, str, str]:
    app_path = (
        Path(configured.strip()).expanduser()
        if configured and configured.strip()
        else Path("/Applications/Antigravity.app")
    )
    if not app_path.exists():
        return (
            "unavailable",
            "未在 /Applications 中检测到 Antigravity.app",
            str(app_path),
        )
    version = ""
    plist_path = app_path / "Contents/Info.plist"
    if plist_path.is_file():
        try:
            info = plistlib.loads(plist_path.read_bytes())
            version = str(info.get("CFBundleShortVersionString", "")).strip()
        except (OSError, ValueError):
            version = ""
    agentapi = Path.home() / ".gemini/antigravity/bin/agentapi"
    ver_label = f"Antigravity {version}" if version else "Antigravity.app"
    if os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip():
        return (
            "needs_login",
            f"{ver_label} · 检测到会话地址，原生 Sidecar 双向执行待接入",
            str(app_path),
        )
    api_note = "已找到 agentapi" if agentapi.is_file() else "未找到 agentapi"
    return (
        "needs_login",
        f"{ver_label} 已安装（{api_note}）· 需由 Antigravity 项目 Sidecar 提供会话地址才能接管原窗口",
        str(app_path),
    )


_ICON_CACHE: dict[str, str] = {}


def extract_app_icon_data_url(app_path: Path | None) -> str:
    """Extract a 64px PNG data URL from a macOS .app bundle icon using sips."""
    if not app_path or not app_path.exists():
        return ""
    key = str(app_path)
    if key in _ICON_CACHE:
        return _ICON_CACHE[key]
    plist_path = app_path / "Contents/Info.plist"
    if not plist_path.is_file():
        _ICON_CACHE[key] = ""
        return ""
    try:
        info = plistlib.loads(plist_path.read_bytes())
        icon_name = str(info.get("CFBundleIconFile", "")).strip()
        if not icon_name:
            _ICON_CACHE[key] = ""
            return ""
        if not icon_name.endswith(".icns"):
            icon_name += ".icns"
        icns = app_path / "Contents/Resources" / icon_name
        if not icns.is_file():
            _ICON_CACHE[key] = ""
            return ""
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "icon.png"
            proc = subprocess.run(
                [
                    "sips",
                    "-s",
                    "format",
                    "png",
                    "-z",
                    "64",
                    "64",
                    str(icns),
                    "--out",
                    str(out),
                ],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=5.0,
                check=False,
            )
            if proc.returncode != 0 or not out.is_file():
                _ICON_CACHE[key] = ""
                return ""
            encoded = base64.b64encode(out.read_bytes()).decode("ascii")
            url = f"data:image/png;base64,{encoded}"
            _ICON_CACHE[key] = url
            return url
    except (OSError, ValueError, subprocess.TimeoutExpired):
        _ICON_CACHE[key] = ""
        return ""


def _icon_for_kind(kind: str) -> str:
    if kind in ("codex_desktop", "codex_cli"):
        for candidate in (
            Path("/Applications/ChatGPT.app"),
            Path("/Applications/Codex.app"),
            Path.home() / "Applications/ChatGPT.app",
            Path.home() / "Applications/Codex.app",
        ):
            if candidate.exists():
                return extract_app_icon_data_url(candidate)
    if kind in ("antigravity_desktop", "antigravity_cli"):
        for candidate in (
            Path("/Applications/Antigravity.app"),
            Path.home() / "Applications/Antigravity.app",
        ):
            if candidate.exists():
                return extract_app_icon_data_url(candidate)
    return ""


def detect_local_agents() -> list[Data]:
    results: list[Data] = []

    cx_info = inspect_codex_desktop()
    results.append(
        {
            "kind": "codex_desktop",
            "mode": "native",
            "name": "Codex 原生应用",
            "endpoint": cx_info["endpoint"],
            "model": "",
            "status": cx_info["status"],
            "detail": cx_info["detail"],
            "found": cx_info["status"] == "available"
            or bool(cx_info["diagnostics"].get("appInstalled")),
            "iconDataUrl": _icon_for_kind("codex_desktop"),
            "diagnostics": cx_info["diagnostics"],
        }
    )

    codex = resolve_cli("codex_cli")
    if codex:
        status, detail = _probe_codex(codex)
    else:
        status, detail = "unavailable", "未在 PATH 找到 codex"
    results.append(
        {
            "kind": "codex_cli",
            "mode": "cli",
            "name": "Codex CLI",
            "endpoint": codex or "codex",
            "model": "",
            "status": status,
            "detail": detail,
            "found": bool(codex),
            "iconDataUrl": _icon_for_kind("codex_cli"),
        }
    )

    ag_info = inspect_antigravity_desktop()
    results.append(
        {
            "kind": "antigravity_desktop",
            "mode": "native",
            "name": "Antigravity 原生应用",
            "endpoint": ag_info["endpoint"],
            "model": "",
            "status": ag_info["status"],
            "detail": ag_info["detail"],
            "found": bool(ag_info["diagnostics"].get("appInstalled"))
            or ag_info["status"] == "available",
            "iconDataUrl": _icon_for_kind("antigravity_desktop"),
            "diagnostics": ag_info["diagnostics"],
        }
    )

    agy = resolve_cli("antigravity_cli")
    if agy:
        status, detail = _probe_antigravity(agy)
    else:
        status, detail = "unavailable", "未在 PATH 找到 agy"
    results.append(
        {
            "kind": "antigravity_cli",
            "mode": "cli",
            "name": "Antigravity CLI",
            "endpoint": agy or "agy",
            "model": "",
            "status": status,
            "detail": detail,
            "found": bool(agy),
            "iconDataUrl": _icon_for_kind("antigravity_cli"),
        }
    )
    return results


def _normalize_endpoint(kind: str, raw: str) -> str:
    value = raw.strip()
    if kind == "openai_compat":
        if not value.startswith(("http://", "https://")):
            raise ValueError("API 地址必须以 http:// 或 https:// 开头")
        return value.rstrip("/")
    if kind == "codex_desktop":
        return value or str(
            Path.home() / ".codex/app-server-control/app-server-control.sock"
        )
    if kind == "antigravity_desktop":
        return value or "/Applications/Antigravity.app"
    return value or ("codex" if kind == "codex_cli" else "agy")


def _row_to_agent(row: tuple[Any, ...]) -> Data:
    return {
        "id": row[0],
        "name": row[1],
        "kind": row[2],
        "endpoint": row[3],
        "model": row[4],
        "hasSecret": bool(row[5]),
        "status": row[6],
        "detail": row[7],
        "checkedAt": row[8],
        "createdAt": row[9],
        "iconDataUrl": _icon_for_kind(row[2]),
    }


def list_agents(data: Path) -> list[Data]:
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        rows = db.execute(
            """
            SELECT id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at
            FROM agent_connections
            ORDER BY created_at ASC
            """
        ).fetchall()
    return [_row_to_agent(row) for row in rows]


def save_agent(data: Path, params: Data) -> Data:
    kind = str(params.get("kind", "")).strip()
    if kind not in VALID_KINDS:
        raise ValueError("不支持的 Agent 类型")
    name = text(params.get("name"), 120).strip()
    endpoint = _normalize_endpoint(kind, str(params.get("endpoint", "")))
    model = str(params.get("model", "")).strip()[:160]
    has_secret = bool(params.get("hasSecret", False))
    agent_id = str(params.get("id", "")).strip() or uuid.uuid4().hex
    now = _now()

    # Probe local CLI or native desktop app status without calling any model.
    if kind == "codex_desktop":
        cx_info = inspect_codex_desktop(endpoint)
        status = str(cx_info["status"])
        detail = str(cx_info["detail"])
        endpoint = str(cx_info["endpoint"])
    elif kind == "antigravity_desktop":
        status, detail, endpoint = _probe_antigravity_desktop(endpoint)
    elif kind == "codex_cli":
        binary = resolve_cli(kind, endpoint)
        if binary:
            endpoint = binary
            status, detail = _probe_codex(binary)
        else:
            status, detail = "unavailable", f"未找到可执行文件：{endpoint}"
    elif kind == "antigravity_cli":
        binary = resolve_cli(kind, endpoint)
        if binary:
            endpoint = binary
            status, detail = _probe_antigravity(binary)
        else:
            status, detail = "unavailable", f"未找到可执行文件：{endpoint}"
    else:
        if not model:
            raise ValueError("请填写模型名称")
        status, detail = "unverified", "已保存配置，请点击测试连接验证"

    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        db.execute("BEGIN IMMEDIATE")
        existing = db.execute(
            "SELECT created_at, has_secret FROM agent_connections WHERE id=?",
            (agent_id,),
        ).fetchone()
        created_at = existing[0] if existing else now
        if existing and "hasSecret" not in params:
            has_secret = bool(existing[1])
        db.execute(
            """
            INSERT OR REPLACE INTO agent_connections
            (id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                agent_id,
                name,
                kind,
                endpoint,
                model,
                int(has_secret),
                status,
                detail,
                now,
                created_at,
            ),
        )
        row = db.execute(
            """
            SELECT id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at
            FROM agent_connections WHERE id=?
            """,
            (agent_id,),
        ).fetchone()
    return _row_to_agent(row)


def remove_agent(data: Path, params: Data) -> Data:
    agent_id = text(params.get("id"), 128).strip()
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        db.execute("BEGIN IMMEDIATE")
        table = db.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='group_members'"
        ).fetchone()
        if table:
            used = db.execute(
                "SELECT count(*) FROM group_members WHERE agent_id=?", (agent_id,)
            ).fetchone()[0]
            if used > 0:
                raise ValueError(f"该 Agent 正被 {used} 个群成员使用，请先解除绑定")
        cur = db.execute("DELETE FROM agent_connections WHERE id=?", (agent_id,))
        if cur.rowcount == 0:
            raise ValueError("找不到该 Agent 连接")
    return {"removed": True, "id": agent_id}


def _test_openai_compat(endpoint: str, model: str, api_key: str) -> tuple[str, str]:
    url = endpoint.rstrip("/") + "/chat/completions"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload = json.dumps(
        {
            "model": model,
            "messages": [{"role": "user", "content": "Reply with OK only."}],
            "max_tokens": 16,
            "temperature": 0,
        }
    ).encode("utf-8")
    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            body = json.loads(raw)
            content = ""
            choices = body.get("choices")
            if isinstance(choices, list) and choices:
                msg = choices[0].get("message", {})
                if isinstance(msg, dict):
                    content = str(msg.get("content", "")).strip()
            return (
                "available",
                f"HTTP {resp.status} · 模型 {model} 响应正常（{content[:32] or '已回复'}）",
            )
    except urllib.error.HTTPError as exc:
        body_text = exc.read().decode("utf-8", errors="replace")[:200]
        if exc.code == 401:
            return "needs_login", f"HTTP 401 · 认证失败，请检查 API Key（{body_text}）"
        if exc.code == 429:
            return "error", f"HTTP 429 · 额度不足或触发限流（{body_text}）"
        return "error", f"HTTP {exc.code} · {body_text or exc.reason}"
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        return "unavailable", f"连接失败：{exc}"


def test_agent(data: Path, params: Data) -> Data:
    agent_id = text(params.get("id"), 128).strip()
    transient_secret = str(params.get("_secret", "")).strip()
    now = _now()

    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        row = db.execute(
            """
            SELECT id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at
            FROM agent_connections WHERE id=?
            """,
            (agent_id,),
        ).fetchone()
    if not row:
        raise ValueError("找不到该 Agent 连接")

    agent = _row_to_agent(row)
    kind = agent["kind"]
    endpoint = agent["endpoint"]

    if kind == "codex_desktop":
        cx_info = inspect_codex_desktop(endpoint)
        status = str(cx_info["status"])
        detail = str(cx_info["detail"])
    elif kind == "antigravity_desktop":
        status, detail, _ = _probe_antigravity_desktop(endpoint)
    elif kind == "codex_cli":
        binary = resolve_cli(kind, endpoint)
        if not binary:
            status, detail = "unavailable", f"未找到可执行文件：{endpoint}"
        else:
            status, detail = _probe_codex(binary)
    elif kind == "antigravity_cli":
        binary = resolve_cli(kind, endpoint)
        if not binary:
            status, detail = "unavailable", f"未找到可执行文件：{endpoint}"
        else:
            status, detail = _probe_antigravity(binary)
    else:
        status, detail = _test_openai_compat(endpoint, agent["model"], transient_secret)

    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        db.execute(
            "UPDATE agent_connections SET status=?, detail=?, checked_at=? WHERE id=?",
            (status, detail, now, agent_id),
        )
        updated = db.execute(
            """
            SELECT id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at
            FROM agent_connections WHERE id=?
            """,
            (agent_id,),
        ).fetchone()
    return _row_to_agent(updated)


def get_agent(data: Path, agent_id: str) -> Data:
    with closing(sqlite3.connect(_db_path(data))) as db, db:
        ensure_tables(db)
        row = db.execute(
            """
            SELECT id, name, kind, endpoint, model, has_secret, status, detail, checked_at, created_at
            FROM agent_connections WHERE id=?
            """,
            (agent_id,),
        ).fetchone()
    if not row:
        raise ValueError("找不到该 Agent 连接")
    return _row_to_agent(row)


def agent_dispatch(data: Path, method: str, params: Data) -> Data:
    if method == "agent.detect":
        return {"detected": detect_local_agents()}
    if method == "agent.list":
        return {"agents": list_agents(data)}
    if method == "agent.save":
        return {"agent": save_agent(data, params)}
    if method == "agent.remove":
        return remove_agent(data, params)
    if method == "agent.test":
        return {"agent": test_agent(data, params)}
    if method == "agent.startCodexDaemon":
        return {"probe": start_codex_daemon()}
    if method == "agent.bindAntigravitySession":
        return {
            "binding": bind_conversation(
                str(params.get("conversationId", "")),
                str(params.get("workspacePath", "")),
            )
        }
    raise ValueError("不支持的 Agent 操作")
