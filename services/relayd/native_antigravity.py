"""Production Antigravity Sidecar adapter (conversation bind, send-message, transcript cursor, cancel registry).

Migrated cleanly from the verified POC-02 / POC-05 / POC-06 protocol:
- Uses `agentapi` (`get-conversation-metadata`, `new-conversation`, `send-message`).
- Observes only complete JSONL lines appended after dispatch in the bound conversation's
  `transcript.jsonl`, never scanning unrelated conversations.
- Writes a scoped mode-0600 cancel registry (`antigravity_cancel.json`) consumed by
  `integrations/antigravity/cancel_hook.py` so only the cancelled Relay turn is halted.
"""

from __future__ import annotations

import json
import os
import plistlib
import re
import shutil
import subprocess
import time
import uuid
from pathlib import Path
from typing import Any

Data = dict[str, Any]

_UUID_RE = re.compile(
    r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}", re.IGNORECASE
)
CANCEL_REGISTRY_NAME = "antigravity_cancel.json"


def antigravity_app_candidates() -> list[Path]:
    home = Path.home()
    return [
        Path("/Applications/Antigravity.app"),
        home / "Applications/Antigravity.app",
    ]


def find_antigravity_app() -> tuple[Path | None, str]:
    for candidate in antigravity_app_candidates():
        if not candidate.exists():
            continue
        version = ""
        plist_path = candidate / "Contents/Info.plist"
        if plist_path.is_file():
            try:
                info = plistlib.loads(plist_path.read_bytes())
                version = str(info.get("CFBundleShortVersionString", "")).strip()
            except (OSError, ValueError):
                version = ""
        return candidate, version
    return None, ""


def resolve_agentapi(configured: str = "") -> str | None:
    if configured and configured.strip():
        candidate = Path(configured.strip()).expanduser()
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    search_parts = [p for p in os.environ.get("PATH", "").split(os.pathsep) if p]
    default_bin = Path.home() / ".gemini/antigravity/bin"
    if str(default_bin) not in search_parts:
        search_parts.append(str(default_bin))
    found = shutil.which("agentapi", path=os.pathsep.join(search_parts))
    return found


def transcript_path(conversation_id: str) -> Path:
    sid = str(uuid.UUID(conversation_id.strip()))
    return (
        Path.home()
        / ".gemini/antigravity/brain"
        / sid
        / ".system_generated/logs/transcript.jsonl"
    )


def cancel_registry_path(data_dir: Path) -> Path:
    return data_dir / CANCEL_REGISTRY_NAME


def _read_cancel_registry(data_dir: Path) -> Data:
    path = cancel_registry_path(data_dir)
    if not path.is_file():
        return {"cancelled": {}}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("cancelled"), dict):
            return raw
    except (OSError, json.JSONDecodeError):
        pass
    return {"cancelled": {}}


def _write_cancel_registry(data_dir: Path, payload: Data) -> None:
    data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = cancel_registry_path(data_dir)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def set_cancel_marker(
    data_dir: Path,
    *,
    conversation_id: str,
    run_id: str,
    reason: str = "Relay 任务已终止",
    prompt_text: str = "",
) -> None:
    sid = str(uuid.UUID(conversation_id.strip()))
    reg = _read_cancel_registry(data_dir)
    reg["cancelled"][sid] = {
        "runId": run_id,
        "reason": reason,
        "prompt": prompt_text.strip(),
        "updatedAt": time.time(),
    }
    _write_cancel_registry(data_dir, reg)


def clear_cancel_marker(
    data_dir: Path, *, conversation_id: str, run_id: str = ""
) -> None:
    try:
        sid = str(uuid.UUID(conversation_id.strip()))
    except ValueError:
        return
    reg = _read_cancel_registry(data_dir)
    entry = reg["cancelled"].get(sid)
    if not isinstance(entry, dict):
        return
    if run_id and entry.get("runId") != run_id:
        return
    reg["cancelled"].pop(sid, None)
    _write_cancel_registry(data_dir, reg)


def inspect_antigravity_desktop(configured: str = "") -> Data:
    """Return layered diagnostics for Antigravity desktop app & Sidecar agentapi."""
    app_path: Path | None
    app_version = ""
    if configured and configured.strip() and configured.strip().endswith(".app"):
        candidate = Path(configured.strip()).expanduser()
        app_path = candidate if candidate.exists() else None
        if app_path:
            plist_path = app_path / "Contents/Info.plist"
            if plist_path.is_file():
                try:
                    info = plistlib.loads(plist_path.read_bytes())
                    app_version = str(
                        info.get("CFBundleShortVersionString", "")
                    ).strip()
                except (OSError, ValueError):
                    pass
    else:
        app_path, app_version = find_antigravity_app()

    agentapi = resolve_agentapi()
    ls_address = bool(os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip())
    diagnostics: Data = {
        "appInstalled": app_path is not None,
        "appPath": str(app_path) if app_path else "",
        "appVersion": app_version,
        "appRunning": ls_address,
        "socketState": "present" if (agentapi and ls_address) else "missing",
        "handshakeOk": bool(agentapi and ls_address),
        "agentapiFound": bool(agentapi),
        "agentapiPath": agentapi or "",
        "lsAddressPresent": ls_address,
    }

    if not app_path and not agentapi:
        return {
            "status": "unavailable",
            "detail": "未检测到 Antigravity.app 或 agentapi",
            "endpoint": "/Applications/Antigravity.app",
            "diagnostics": diagnostics,
        }

    ver_label = f"Antigravity {app_version}" if app_version else "Antigravity.app"
    if not agentapi:
        return {
            "status": "unavailable",
            "detail": f"{ver_label} 已安装，未找到 agentapi",
            "endpoint": str(app_path or "/Applications/Antigravity.app"),
            "diagnostics": diagnostics,
        }
    if not ls_address:
        return {
            "status": "needs_login",
            "detail": f"{ver_label} · 需在 Sidecar 环境中提供 ANTIGRAVITY_LS_ADDRESS",
            "endpoint": str(app_path or agentapi),
            "diagnostics": diagnostics,
        }
    return {
        "status": "available",
        "detail": f"{ver_label} · Sidecar agentapi 就绪",
        "endpoint": str(app_path or agentapi),
        "diagnostics": diagnostics,
    }


def _run_agentapi(
    agentapi: str, args: list[str], timeout: float = 40.0
) -> tuple[bool, str, str]:
    try:
        proc = subprocess.run(
            [agentapi, *args],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return False, "", f"agentapi 超时（{int(timeout)}s）"
    except OSError as exc:
        return False, "", f"调用 agentapi 失败：{exc}"
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or f"退出码 {proc.returncode}").strip()
        return False, proc.stdout, err[-500:]
    return True, proc.stdout, ""


def bind_conversation(
    conversation_id: str,
    workspace_path: str = "",
    *,
    agentapi_path: str = "",
) -> Data:
    """Verify an existing Antigravity conversation ID and optional workspace URI."""
    try:
        sid = str(uuid.UUID(conversation_id.strip()))
    except ValueError as exc:
        raise ValueError("Antigravity 会话 ID 格式无效（需为 UUID）") from exc
    agentapi = resolve_agentapi(agentapi_path)
    if not agentapi:
        raise ValueError("未找到 agentapi 可执行文件")
    if not os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip():
        raise ValueError("缺少 ANTIGRAVITY_LS_ADDRESS（请在 Sidecar 环境中运行）")

    ok, stdout, err = _run_agentapi(agentapi, ["get-conversation-metadata", sid])
    if not ok:
        raise ValueError(f"无法读取会话元数据：{err}")
    try:
        payload = json.loads(stdout)
        meta = payload["response"]["conversationMetadata"]["metadata"]
    except (json.JSONDecodeError, KeyError, TypeError) as exc:
        raise ValueError("会话元数据格式异常") from exc

    root_id = str(meta.get("rootConversationId", "")).strip()
    if root_id.lower() != sid.lower():
        raise ValueError(f"会话 ID 不匹配（期望 {sid}，实际 {root_id or '空'}）")

    raw_uris = meta.get("workspaceUris")
    workspace_uris = [str(u) for u in raw_uris] if isinstance(raw_uris, list) else []
    if workspace_path and workspace_path.strip():
        target_uri = Path(workspace_path.strip()).expanduser().resolve().as_uri()
        if workspace_uris and target_uri not in workspace_uris:
            raise ValueError(
                f"会话所属项目与当前群聊目录不一致（会话：{workspace_uris[0]}）"
            )

    return {
        "conversationId": sid,
        "workspaceUris": workspace_uris,
        "transcriptPath": str(transcript_path(sid)),
    }


def read_transcript_steps(path: Path, start_line: int = 0) -> list[Data]:
    """Read complete JSONL lines from transcript.jsonl starting at start_line."""
    if not path.is_file():
        return []
    try:
        raw = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    lines = raw.splitlines()
    # If file does not end with a newline, skip the trailing partial line.
    if raw and not raw.endswith("\n") and lines:
        lines = lines[:-1]
    steps: list[Data] = []
    for line in lines[start_line:]:
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict):
            steps.append(obj)
    return steps


def count_complete_lines(path: Path) -> int:
    if not path.is_file():
        return 0
    try:
        raw = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return 0
    lines = raw.splitlines()
    if raw and not raw.endswith("\n") and lines:
        lines = lines[:-1]
    return len(lines)


def extract_planner_reply(steps: list[Data]) -> str:
    """Return the latest non-empty PLANNER_RESPONSE content from newly appended steps."""
    for step in reversed(steps):
        if str(step.get("type", "")).upper() != "PLANNER_RESPONSE":
            continue
        content = str(step.get("content", "")).strip()
        if content:
            return content
    return ""


def run_antigravity_desktop_turn(
    *,
    data_dir: Path,
    run_id: str,
    conversation_id: str,
    workspace_path: str,
    title: str,
    prompt: str,
    is_cancelled: Any,
    on_conversation_created: Any = None,
    timeout: int = 180,
) -> tuple[bool, str, str, str]:
    """Send a turn to Antigravity desktop via agentapi and wait for the transcript reply."""
    agentapi = resolve_agentapi()
    if not agentapi:
        return False, "", "未找到 agentapi 可执行文件", conversation_id
    if not os.environ.get("ANTIGRAVITY_LS_ADDRESS", "").strip():
        return (
            False,
            "",
            "缺少 ANTIGRAVITY_LS_ADDRESS（请在 Antigravity Sidecar 环境中启动）",
            conversation_id,
        )

    sid = conversation_id.strip()
    start_line = 0

    if sid:
        try:
            bound = bind_conversation(sid, workspace_path, agentapi_path=agentapi)
            sid = str(bound["conversationId"])
        except ValueError as exc:
            return False, "", str(exc), sid
        tpath = transcript_path(sid)
        start_line = count_complete_lines(tpath)
        clear_cancel_marker(data_dir, conversation_id=sid)
        ok, _out, err = _run_agentapi(
            agentapi, ["send-message", f"--title={title}", sid, prompt]
        )
        if not ok:
            return False, "", f"send-message 失败：{err}", sid
    else:
        ok, out, err = _run_agentapi(
            agentapi, ["new-conversation", f"--title={title}", prompt]
        )
        if not ok:
            return False, "", f"new-conversation 失败：{err}", ""
        match = _UUID_RE.search(out)
        if not match:
            return False, "", "new-conversation 未返回有效的会话 UUID", ""
        sid = str(uuid.UUID(match.group(0)))
        tpath = transcript_path(sid)
        start_line = 0
        if on_conversation_created:
            on_conversation_created(sid)

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if is_cancelled():
            set_cancel_marker(
                data_dir,
                conversation_id=sid,
                run_id=run_id,
                reason="Relay 已终止本轮任务",
                prompt_text=prompt,
            )
            return False, "", "任务已被用户终止", sid

        new_steps = read_transcript_steps(tpath, start_line=start_line)
        reply = extract_planner_reply(new_steps)
        if reply:
            return True, reply, "", sid
        time.sleep(1.0)

    return False, "", f"等待 Antigravity 回复超时（{timeout}s）", sid
