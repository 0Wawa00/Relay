"""Real group chat messaging, @mention routing, live agent execution, and autonomous handoff."""

from __future__ import annotations

import json
import os
import re
import signal
import sqlite3
import subprocess
import tempfile
import threading
import urllib.error
import urllib.request
import uuid
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .agents import cli_env, resolve_cli
from .groups import get_group, update_member_session
from .native_antigravity import run_antigravity_desktop_turn, set_cancel_marker
from .native_codex import resolve_codex_socket, run_codex_desktop_turn
from .roles import build_execution_prompt, resolve_prompt, resolve_role
from .workspace import text

Data = dict[str, Any]

_LOCK = threading.Lock()
_ACTIVE_PROCS: dict[str, subprocess.Popen[str]] = {}
_ACTIVE_AG_SESSIONS: dict[str, tuple[str, str]] = {}
_CANCELLED_RUNS: set[str] = set()
_PAUSED_RUNS: set[str] = set()

MAX_AUTO_ROUNDS = 2
DEFAULT_TIMEOUT_SEC = 180


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _db_path(data: Path) -> Path:
    data.mkdir(parents=True, exist_ok=True, mode=0o700)
    return data / "workspace.sqlite3"


def _connect(data: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(_db_path(data), timeout=10.0)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=5000")
    return conn


def ensure_tables(db: sqlite3.Connection) -> None:
    db.execute(
        """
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
        )
        """
    )
    db.execute(
        """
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
        )
        """
    )


def parse_mentions(content: str, members: list[Data]) -> list[Data]:
    """Match @displayName against group members (longest name first, no duplicates)."""
    ordered = sorted(members, key=lambda m: len(m["displayName"]), reverse=True)
    matched: list[Data] = []
    seen: set[str] = set()
    occupied: list[tuple[int, int]] = []
    for member in ordered:
        name = str(member["displayName"])
        pattern = re.compile(rf"(?<!\S)@{re.escape(name)}(?=\s|$|[，。,.!！?？:：;；])")
        for match in pattern.finditer(content):
            span = match.span()
            if any(not (span[1] <= s or span[0] >= e) for s, e in occupied):
                continue
            occupied.append(span)
            if member["id"] not in seen:
                seen.add(member["id"])
                matched.append(member)
    return matched


def parse_review_verdict(output: str) -> tuple[str, list[str], str]:
    """Strictly parse a JSON verdict block emitted by a reviewer.

    Never guesses approval from plain prose keywords.
    """
    blocks = re.findall(r"```(?:json)?\s*(\{.*?\})\s*```", output, flags=re.DOTALL)
    candidates = list(reversed(blocks))
    stripped = output.strip()
    if stripped.startswith("{") and stripped.endswith("}"):
        candidates.append(stripped)
    for raw in candidates:
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue
        verdict = str(obj.get("verdict", "")).strip().lower()
        if verdict not in ("approved", "changes_required", "needs_info"):
            continue
        raw_blocking = obj.get("blocking", [])
        blocking = (
            [str(item).strip() for item in raw_blocking if str(item).strip()]
            if isinstance(raw_blocking, list)
            else []
        )
        summary = str(obj.get("summary", "")).strip()
        if verdict == "approved" and blocking:
            # Contradictory output cannot auto-approve.
            return "changes_required", blocking, summary
        return verdict, blocking, summary
    return "", [], ""


def capture_workspace_diff(workspace_path: str) -> str:
    if not workspace_path:
        return ""
    path = Path(workspace_path)
    if not path.is_dir():
        return ""
    try:
        status = subprocess.run(
            ["git", "status", "--short"],
            cwd=path,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        if status.returncode != 0:
            return ""
        diff = subprocess.run(
            ["git", "diff", "HEAD"],
            cwd=path,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        parts: list[str] = []
        if status.stdout.strip():
            parts.append("# git status --short\n" + status.stdout.strip())
        if diff.stdout.strip():
            parts.append(diff.stdout.strip())
        # Include short preview of untracked files
        for line in status.stdout.splitlines():
            if line.startswith("?? "):
                rel = line[3:].strip()
                target = path / rel
                if target.is_file() and target.stat().st_size <= 16384:
                    try:
                        body = target.read_text(encoding="utf-8", errors="replace")
                        parts.append(f"# untracked: {rel}\n{body}")
                    except OSError:
                        pass
        combined = "\n\n".join(parts)
        return combined[:12000]
    except (OSError, subprocess.TimeoutExpired):
        return ""


def _insert_message(
    data: Path,
    *,
    group_id: str,
    sender_kind: str,
    content: str,
    member_id: str = "",
    member_name: str = "",
    role: str = "",
    status: str = "sent",
    run_id: str = "",
    mode: str = "chat",
    verdict: str = "",
    diff_text: str = "",
    error: str = "",
) -> Data:
    msg_id = uuid.uuid4().hex
    now = _now()
    with closing(_connect(data)) as db, db:
        ensure_tables(db)
        db.execute(
            """
            INSERT INTO group_messages
            (id, group_id, sender_kind, member_id, member_name, role, content, status,
             run_id, mode, verdict, diff_text, error, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                msg_id,
                group_id,
                sender_kind,
                member_id,
                member_name,
                role,
                content,
                status,
                run_id,
                mode,
                verdict,
                diff_text,
                error,
                now,
                now,
            ),
        )
    return {
        "id": msg_id,
        "groupId": group_id,
        "senderKind": sender_kind,
        "memberId": member_id,
        "memberName": member_name,
        "role": role,
        "content": content,
        "status": status,
        "runId": run_id,
        "mode": mode,
        "verdict": verdict,
        "diffText": diff_text,
        "error": error,
        "createdAt": now,
        "updatedAt": now,
    }


def _update_message(data: Path, msg_id: str, **fields: str) -> None:
    if not fields:
        return
    mapping = {
        "content": "content",
        "status": "status",
        "verdict": "verdict",
        "diffText": "diff_text",
        "error": "error",
    }
    sets: list[str] = ["updated_at=?"]
    values: list[Any] = [_now()]
    for key, value in fields.items():
        col = mapping[key]
        sets.append(f"{col}=?")
        values.append(value)
    values.append(msg_id)
    with closing(_connect(data)) as db, db:
        ensure_tables(db)
        db.execute(
            f"UPDATE group_messages SET {', '.join(sets)} WHERE id=?",
            values,
        )


def _update_run(data: Path, run_id: str, **fields: Any) -> None:
    mapping = {
        "state": "state",
        "round": "round",
        "activeMemberId": "active_member_id",
        "latestDiff": "latest_diff",
        "latestVerdict": "latest_verdict",
        "controlEpoch": "control_epoch",
    }
    sets: list[str] = ["updated_at=?"]
    values: list[Any] = [_now()]
    for key, value in fields.items():
        sets.append(f"{mapping[key]}=?")
        values.append(value)
    values.append(run_id)
    with closing(_connect(data)) as db, db:
        ensure_tables(db)
        db.execute(f"UPDATE group_runs SET {', '.join(sets)} WHERE id=?", values)


def _get_run(data: Path, run_id: str) -> Data | None:
    with closing(_connect(data)) as db, db:
        ensure_tables(db)
        row = db.execute(
            """
            SELECT id, group_id, control_epoch, state, mode, requirement, round,
                   max_rounds, active_member_id, latest_diff, latest_verdict,
                   created_at, updated_at
            FROM group_runs WHERE id=?
            """,
            (run_id,),
        ).fetchone()
    if not row:
        return None
    return _row_to_run(row)


def _row_to_run(row: tuple[Any, ...]) -> Data:
    return {
        "id": row[0],
        "groupId": row[1],
        "controlEpoch": row[2],
        "state": row[3],
        "mode": row[4],
        "requirement": row[5],
        "round": row[6],
        "maxRounds": row[7],
        "activeMemberId": row[8],
        "latestDiff": row[9],
        "latestVerdict": row[10],
        "createdAt": row[11],
        "updatedAt": row[12],
    }


def _row_to_message(row: tuple[Any, ...]) -> Data:
    return {
        "id": row[0],
        "groupId": row[1],
        "senderKind": row[2],
        "memberId": row[3],
        "memberName": row[4],
        "role": row[5],
        "content": row[6],
        "status": row[7],
        "runId": row[8],
        "mode": row[9],
        "verdict": row[10],
        "diffText": row[11],
        "error": row[12],
        "createdAt": row[13],
        "updatedAt": row[14],
    }


def _is_cancelled(run_id: str) -> bool:
    with _LOCK:
        return run_id in _CANCELLED_RUNS


def _is_paused(run_id: str) -> bool:
    with _LOCK:
        return run_id in _PAUSED_RUNS


def _register_proc(run_id: str, proc: subprocess.Popen[str]) -> None:
    with _LOCK:
        _ACTIVE_PROCS[run_id] = proc


def _unregister_proc(run_id: str) -> None:
    with _LOCK:
        _ACTIVE_PROCS.pop(run_id, None)


def _kill_proc(proc: subprocess.Popen[str]) -> None:
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
    except OSError:
        try:
            proc.terminate()
        except OSError:
            return
    try:
        proc.wait(timeout=3)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        except OSError:
            try:
                proc.kill()
            except OSError:
                pass


def _run_codex_exec(
    *,
    run_id: str,
    binary: str,
    workspace_path: str,
    prompt: str,
    read_only: bool,
    ephemeral: bool,
    timeout: int = DEFAULT_TIMEOUT_SEC,
) -> tuple[bool, str, str]:
    sandbox = "read-only" if read_only else "workspace-write"
    with tempfile.NamedTemporaryFile(
        prefix="relay-codex-", suffix=".txt", delete=False
    ) as tmp:
        output_file = Path(tmp.name)
    try:
        cmd = [
            binary,
            "exec",
            "--sandbox",
            sandbox,
            "--skip-git-repo-check",
            "-o",
            str(output_file),
        ]
        if ephemeral:
            cmd.append("--ephemeral")
        if workspace_path and Path(workspace_path).is_dir():
            cmd.extend(["-C", workspace_path])
        cmd.append(prompt)

        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=cli_env(),
            start_new_session=True,
        )
        _register_proc(run_id, proc)
        try:
            stdout, stderr = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            _kill_proc(proc)
            return False, "", f"执行超时（超过 {timeout} 秒）"
        finally:
            _unregister_proc(run_id)

        if _is_cancelled(run_id):
            return False, "", "任务已被用户终止"

        final_text = ""
        if output_file.is_file():
            final_text = output_file.read_text(
                encoding="utf-8", errors="replace"
            ).strip()
        if proc.returncode != 0:
            err = (stderr or stdout or f"退出码 {proc.returncode}").strip()
            return False, final_text, err[-600:]
        if not final_text:
            final_text = stdout.strip()
        if not final_text:
            return False, "", "Codex 未返回有效文本结果"
        return True, final_text, ""
    except OSError as exc:
        return False, "", f"启动 Codex 失败：{exc}"
    finally:
        output_file.unlink(missing_ok=True)


def _run_antigravity_cli(
    *,
    run_id: str,
    binary: str,
    workspace_path: str,
    prompt: str,
    timeout: int = DEFAULT_TIMEOUT_SEC,
) -> tuple[bool, str, str]:
    cmd = [binary, prompt]
    cwd = workspace_path if workspace_path and Path(workspace_path).is_dir() else None
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=cli_env(),
            start_new_session=True,
        )
        _register_proc(run_id, proc)
        try:
            stdout, stderr = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            _kill_proc(proc)
            return False, "", f"执行超时（超过 {timeout} 秒）"
        finally:
            _unregister_proc(run_id)

        if _is_cancelled(run_id):
            return False, "", "任务已被用户终止"
        if proc.returncode != 0:
            err = (stderr or stdout or f"退出码 {proc.returncode}").strip()
            return False, "", err[-600:]
        out = stdout.strip()
        if not out:
            return False, "", "Antigravity CLI 未返回有效文本结果"
        return True, out, ""
    except OSError as exc:
        return False, "", f"启动 Antigravity CLI 失败：{exc}"


def _run_openai_compat(
    *,
    endpoint: str,
    model: str,
    api_key: str,
    prompt: str,
    system_prompt: str,
    timeout: int = 90,
) -> tuple[bool, str, str]:
    url = endpoint.rstrip("/") + "/chat/completions"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload = json.dumps(
        {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0.2,
        }
    ).encode("utf-8")
    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8", errors="replace"))
            choices = body.get("choices")
            if isinstance(choices, list) and choices:
                msg = choices[0].get("message", {})
                if isinstance(msg, dict):
                    content = str(msg.get("content", "")).strip()
                    if content:
                        return True, content, ""
            return False, "", "API 响应缺少有效内容"
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        return False, "", f"HTTP {exc.code}：{detail or exc.reason}"
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        return False, "", f"API 请求失败：{exc}"


def _load_agent_for_member(data: Path, agent_id: str) -> Data:
    with closing(_connect(data)) as db, db:
        row = db.execute(
            "SELECT id, name, kind, endpoint, model, status FROM agent_connections WHERE id=?",
            (agent_id,),
        ).fetchone()
    if not row:
        raise ValueError("绑定的 Agent 连接不存在")
    return {
        "id": row[0],
        "name": row[1],
        "kind": row[2],
        "endpoint": row[3],
        "model": row[4],
        "status": row[5],
    }


def _execute_member(
    *,
    data: Path,
    run_id: str,
    member: Data,
    workspace_path: str,
    prompt: str,
    system_prompt: str,
    read_only: bool,
    ephemeral: bool,
    secrets: dict[str, str],
) -> tuple[bool, str, str]:
    agent = _load_agent_for_member(data, str(member["agentId"]))
    kind = agent["kind"]
    if kind == "codex_desktop":
        sock = resolve_codex_socket(agent["endpoint"])
        if not sock:
            return False, "", f"未找到 Codex 原生控制套接字：{agent['endpoint']}"
        ok, reply, err, _thread_id = run_codex_desktop_turn(
            socket_path=sock,
            workspace_path=workspace_path,
            prompt=f"{system_prompt}\n\n{prompt}",
            read_only=read_only,
            ephemeral=ephemeral,
            thread_title=f"Relay · {member.get('displayName', '成员')}",
            is_cancelled=lambda: _is_cancelled(run_id),
        )
        return ok, reply, err
    if kind == "antigravity_desktop":
        session_id = str(member.get("sessionId", "")).strip()
        full_prompt = f"{system_prompt}\n\n{prompt}"

        def _on_created(new_sid: str) -> None:
            with _LOCK:
                _ACTIVE_AG_SESSIONS[run_id] = (new_sid, full_prompt)
            update_member_session(data, str(member["id"]), new_sid)

        if session_id:
            with _LOCK:
                _ACTIVE_AG_SESSIONS[run_id] = (session_id, full_prompt)
        try:
            ok, reply, err, _sid = run_antigravity_desktop_turn(
                data_dir=data,
                run_id=run_id,
                conversation_id=session_id,
                workspace_path=workspace_path,
                title=f"Relay · {member.get('displayName', '成员')}",
                prompt=full_prompt,
                is_cancelled=lambda: _is_cancelled(run_id),
                on_conversation_created=_on_created,
            )
            return ok, reply, err
        finally:
            with _LOCK:
                _ACTIVE_AG_SESSIONS.pop(run_id, None)
    if kind == "codex_cli":
        binary = resolve_cli(kind, agent["endpoint"])
        if not binary:
            return False, "", f"未找到 codex 可执行文件：{agent['endpoint']}"
        return _run_codex_exec(
            run_id=run_id,
            binary=binary,
            workspace_path=workspace_path,
            prompt=f"{system_prompt}\n\n{prompt}",
            read_only=read_only,
            ephemeral=ephemeral,
        )
    if kind == "antigravity_cli":
        binary = resolve_cli(kind, agent["endpoint"])
        if not binary:
            return False, "", f"未找到 Antigravity CLI（agy）：{agent['endpoint']}"
        return _run_antigravity_cli(
            run_id=run_id,
            binary=binary,
            workspace_path=workspace_path,
            prompt=f"{system_prompt}\n\n{prompt}",
        )
    api_key = secrets.get(agent["id"], "")
    return _run_openai_compat(
        endpoint=agent["endpoint"],
        model=agent["model"],
        api_key=api_key,
        prompt=prompt,
        system_prompt=system_prompt,
    )


def _member_role_spec(data: Path, member: Data) -> Data:
    spec = dict(resolve_role(data, str(member["role"])))
    override_mode = str(member.get("promptMode", "")).strip()
    override_text = str(member.get("promptText", "")).strip()
    if override_mode in ("default", "append", "override"):
        base_prompt = str(
            spec.get("defaultPrompt") or spec.get("effectivePrompt") or ""
        )
        spec["promptMode"] = override_mode
        spec["promptText"] = override_text
        spec["effectivePrompt"] = resolve_prompt(
            base_prompt, override_mode, override_text
        )
    return spec


def _is_reviewer_member(member: Data) -> bool:
    return str(member.get("role", "")) in (
        "code_reviewer",
        "reviewer",
        "design_reviewer",
    ) or bool(member.get("structuredVerdict"))


def _run_pipeline_worker(
    *,
    data: Path,
    group_id: str,
    run_id: str,
    mode: str,
    requirement: str,
    targets: list[Data],
    workspace_path: str,
    secrets: dict[str, str],
) -> None:
    try:
        group = get_group(data, {"id": group_id})
        members: list[Data] = group["members"]
        reviewer = next(
            (m for m in members if m["role"] in ("code_reviewer", "reviewer")),
            next((m for m in members if _is_reviewer_member(m)), None),
        )

        if mode == "chat":
            for member in targets:
                if _is_cancelled(run_id):
                    _update_run(data, run_id, state="stopped", activeMemberId="")
                    return
                _update_run(data, run_id, activeMemberId=member["id"])
                role_spec = _member_role_spec(data, member)
                read_only = role_spec["accessMode"] != "workspace_write"
                ephemeral = bool(role_spec.get("structuredVerdict"))
                msg = _insert_message(
                    data,
                    group_id=group_id,
                    sender_kind="agent",
                    member_id=member["id"],
                    member_name=member["displayName"],
                    role=member["role"],
                    content="正在执行…",
                    status="running",
                    run_id=run_id,
                    mode=mode,
                )
                ok, reply, err = _execute_member(
                    data=data,
                    run_id=run_id,
                    member=member,
                    workspace_path=workspace_path,
                    prompt=requirement,
                    system_prompt=build_execution_prompt(role_spec),
                    read_only=read_only,
                    ephemeral=ephemeral,
                    secrets=secrets,
                )
                diff = capture_workspace_diff(workspace_path) if not read_only else ""
                if ok:
                    verdict, _, _ = (
                        parse_review_verdict(reply)
                        if role_spec.get("structuredVerdict")
                        else ("", [], "")
                    )
                    _update_message(
                        data,
                        msg["id"],
                        content=reply,
                        status="succeeded",
                        verdict=verdict,
                        diffText=diff,
                    )
                else:
                    _update_message(
                        data,
                        msg["id"],
                        content="执行失败" if not _is_cancelled(run_id) else "已终止",
                        status="cancelled" if _is_cancelled(run_id) else "failed",
                        error=err,
                    )
                    _update_run(
                        data,
                        run_id,
                        state="stopped" if _is_cancelled(run_id) else "failed",
                        activeMemberId="",
                    )
                    return
            _update_run(data, run_id, state="accepted", activeMemberId="")
            return

        if mode == "review_once":
            target = (
                next((m for m in targets if _is_reviewer_member(m)), None)
                or reviewer
                or targets[0]
            )
            role_spec = _member_role_spec(data, target)
            diff = capture_workspace_diff(workspace_path)
            _update_run(
                data,
                run_id,
                round=1,
                activeMemberId=target["id"],
                latestDiff=diff,
            )
            msg = _insert_message(
                data,
                group_id=group_id,
                sender_kind="agent",
                member_id=target["id"],
                member_name=target["displayName"],
                role=target["role"],
                content="正在独立只读审查…",
                status="running",
                run_id=run_id,
                mode=mode,
            )
            review_prompt = (
                f"用户要求（只审一次，严禁修改代码）：\n{requirement}\n\n"
                f"当前工作区差异快照：\n{diff or '（无 git 差异或未绑定 git 目录）'}"
            )
            ok, reply, err = _execute_member(
                data=data,
                run_id=run_id,
                member=target,
                workspace_path=workspace_path,
                prompt=review_prompt,
                system_prompt=build_execution_prompt(role_spec),
                read_only=True,
                ephemeral=True,
                secrets=secrets,
            )
            if not ok:
                _update_message(
                    data,
                    msg["id"],
                    content="审查失败" if not _is_cancelled(run_id) else "已终止",
                    status="cancelled" if _is_cancelled(run_id) else "failed",
                    error=err,
                )
                _update_run(
                    data,
                    run_id,
                    state="stopped" if _is_cancelled(run_id) else "failed",
                    activeMemberId="",
                )
                return
            verdict, _, _ = parse_review_verdict(reply)
            _update_message(
                data,
                msg["id"],
                content=reply,
                status="succeeded",
                verdict=verdict or "needs_info",
                diffText=diff,
            )
            _update_run(
                data,
                run_id,
                state="awaiting_accept",
                latestVerdict=verdict or "needs_info",
                activeMemberId="",
            )
            return

        # repair_review mode: autonomous dev -> independent read-only review -> rework loop
        dev = next(
            (m for m in targets if m["role"] in ("developer", "tester")), None
        ) or next((m for m in members if m["role"] == "developer"), targets[0])
        blocking_feedback: list[str] = []

        for round_num in range(1, MAX_AUTO_ROUNDS + 1):
            if _is_cancelled(run_id):
                _update_run(data, run_id, state="stopped", activeMemberId="")
                return
            if _is_paused(run_id):
                _update_run(data, run_id, state="paused", activeMemberId="")
                _insert_message(
                    data,
                    group_id=group_id,
                    sender_kind="system",
                    content=f"已暂停后续自动交接（准备进入第 {round_num} 轮开发）",
                    run_id=run_id,
                    mode=mode,
                )
                return

            _update_run(data, run_id, round=round_num, activeMemberId=dev["id"])
            dev_msg = _insert_message(
                data,
                group_id=group_id,
                sender_kind="agent",
                member_id=dev["id"],
                member_name=dev["displayName"],
                role=dev["role"],
                content=f"第 {round_num} 轮 · 正在开发与自测…",
                status="running",
                run_id=run_id,
                mode=mode,
            )
            if blocking_feedback:
                dev_prompt = (
                    f"原始需求：\n{requirement}\n\n"
                    f"第 {round_num - 1} 轮独立审查提出的阻塞项，请逐项修复并重新测试：\n"
                    + "\n".join(f"- {item}" for item in blocking_feedback)
                )
            else:
                dev_prompt = f"用户需求：\n{requirement}"

            dev_role_spec = _member_role_spec(data, dev)
            ok, dev_reply, dev_err = _execute_member(
                data=data,
                run_id=run_id,
                member=dev,
                workspace_path=workspace_path,
                prompt=dev_prompt,
                system_prompt=build_execution_prompt(dev_role_spec),
                read_only=(dev_role_spec["accessMode"] != "workspace_write"),
                ephemeral=False,
                secrets=secrets,
            )
            diff = capture_workspace_diff(workspace_path)
            if not ok:
                _update_message(
                    data,
                    dev_msg["id"],
                    content="开发执行失败" if not _is_cancelled(run_id) else "已终止",
                    status="cancelled" if _is_cancelled(run_id) else "failed",
                    error=dev_err,
                    diffText=diff,
                )
                _update_run(
                    data,
                    run_id,
                    state="stopped" if _is_cancelled(run_id) else "failed",
                    activeMemberId="",
                    latestDiff=diff,
                )
                return

            _update_message(
                data,
                dev_msg["id"],
                content=dev_reply,
                status="succeeded",
                diffText=diff,
            )
            _update_run(data, run_id, latestDiff=diff)

            if not reviewer or reviewer["id"] == dev["id"]:
                _insert_message(
                    data,
                    group_id=group_id,
                    sender_kind="system",
                    content="未配置独立的审查者成员，开发阶段已完成，等待人工验收。",
                    run_id=run_id,
                    mode=mode,
                )
                _update_run(data, run_id, state="awaiting_accept", activeMemberId="")
                return

            if _is_cancelled(run_id):
                _update_run(data, run_id, state="stopped", activeMemberId="")
                return
            if _is_paused(run_id):
                _update_run(data, run_id, state="paused", activeMemberId="")
                _insert_message(
                    data,
                    group_id=group_id,
                    sender_kind="system",
                    content=f"已暂停自动交接（第 {round_num} 轮代码已交付，待恢复后送审）",
                    run_id=run_id,
                    mode=mode,
                )
                return

            _insert_message(
                data,
                group_id=group_id,
                sender_kind="system",
                content=(
                    f"自动交接：已将第 {round_num} 轮交付快照交给 "
                    f"@{reviewer['displayName']} 进行独立只读复核"
                ),
                run_id=run_id,
                mode=mode,
            )
            _update_run(data, run_id, activeMemberId=reviewer["id"])
            rev_msg = _insert_message(
                data,
                group_id=group_id,
                sender_kind="agent",
                member_id=reviewer["id"],
                member_name=reviewer["displayName"],
                role=reviewer["role"],
                content=f"第 {round_num} 轮 · 正在独立只读审查…",
                status="running",
                run_id=run_id,
                mode=mode,
            )
            rev_prompt = (
                f"用户原始需求：\n{requirement}\n\n"
                f"第 {round_num} 轮代码差异快照：\n{diff or '（无 git 差异）'}\n\n"
                f"开发者交付说明（仅供参考，请以代码与测试证据为准）：\n{dev_reply[:2000]}"
            )
            rev_role_spec = _member_role_spec(data, reviewer)
            ok, rev_reply, rev_err = _execute_member(
                data=data,
                run_id=run_id,
                member=reviewer,
                workspace_path=workspace_path,
                prompt=rev_prompt,
                system_prompt=build_execution_prompt(rev_role_spec),
                read_only=True,
                ephemeral=True,
                secrets=secrets,
            )
            if not ok:
                _update_message(
                    data,
                    rev_msg["id"],
                    content="审查执行失败" if not _is_cancelled(run_id) else "已终止",
                    status="cancelled" if _is_cancelled(run_id) else "failed",
                    error=rev_err,
                )
                _update_run(
                    data,
                    run_id,
                    state="stopped" if _is_cancelled(run_id) else "failed",
                    activeMemberId="",
                )
                return

            verdict, blocking, summary = parse_review_verdict(rev_reply)
            if not verdict:
                _update_message(
                    data,
                    rev_msg["id"],
                    content=rev_reply,
                    status="succeeded",
                    verdict="needs_info",
                    diffText=diff,
                )
                _insert_message(
                    data,
                    group_id=group_id,
                    sender_kind="system",
                    content="审查报告缺少结构化结论块，已暂停自动放行，等待人工核对。",
                    run_id=run_id,
                    mode=mode,
                )
                _update_run(
                    data,
                    run_id,
                    state="awaiting_accept",
                    latestVerdict="needs_info",
                    activeMemberId="",
                )
                return

            _update_message(
                data,
                rev_msg["id"],
                content=rev_reply,
                status="succeeded",
                verdict=verdict,
                diffText=diff,
            )
            _update_run(data, run_id, latestVerdict=verdict)

            if verdict == "approved":
                _insert_message(
                    data,
                    group_id=group_id,
                    sender_kind="system",
                    content=(
                        f"第 {round_num} 轮复核通过：{summary or '无阻塞项'}。"
                        "已停止自动执行，请验收当前版本。"
                    ),
                    run_id=run_id,
                    mode=mode,
                )
                _update_run(data, run_id, state="awaiting_accept", activeMemberId="")
                return

            if verdict == "needs_info":
                _insert_message(
                    data,
                    group_id=group_id,
                    sender_kind="system",
                    content=f"审查需要补充信息：{summary or '请查看审查意见'}，已暂停自动返修。",
                    run_id=run_id,
                    mode=mode,
                )
                _update_run(data, run_id, state="awaiting_accept", activeMemberId="")
                return

            # changes_required
            blocking_feedback = blocking or [summary or "审查提出需要修改"]
            if round_num < MAX_AUTO_ROUNDS:
                _insert_message(
                    data,
                    group_id=group_id,
                    sender_kind="system",
                    content=(
                        f"第 {round_num} 轮存在 {len(blocking_feedback)} 个阻塞项，"
                        f"自动交回 @{dev['displayName']} 进入第 {round_num + 1} 轮返修。"
                    ),
                    run_id=run_id,
                    mode=mode,
                )
            else:
                _insert_message(
                    data,
                    group_id=group_id,
                    sender_kind="system",
                    content=(
                        f"已达自动返修上限（{MAX_AUTO_ROUNDS} 轮），仍有阻塞项。"
                        "已暂停自动执行，等待人工决定。"
                    ),
                    run_id=run_id,
                    mode=mode,
                )
                _update_run(data, run_id, state="awaiting_accept", activeMemberId="")
                return
    except Exception as exc:  # noqa: BLE001
        _update_run(data, run_id, state="failed", activeMemberId="")
        _insert_message(
            data,
            group_id=group_id,
            sender_kind="system",
            content=f"后台执行异常：{exc}",
            run_id=run_id,
            mode=mode,
            error=str(exc),
        )
    finally:
        with _LOCK:
            _CANCELLED_RUNS.discard(run_id)
            _PAUSED_RUNS.discard(run_id)


def get_chat_state(data: Path, params: Data) -> Data:
    group_id = text(params.get("groupId"), 128).strip()
    group = get_group(data, {"id": group_id})
    with closing(_connect(data)) as db, db:
        ensure_tables(db)
        msg_rows = db.execute(
            """
            SELECT id, group_id, sender_kind, member_id, member_name, role, content,
                   status, run_id, mode, verdict, diff_text, error, created_at, updated_at
            FROM group_messages
            WHERE group_id=?
            ORDER BY created_at ASC
            """,
            (group_id,),
        ).fetchall()
        run_row = db.execute(
            """
            SELECT id, group_id, control_epoch, state, mode, requirement, round,
                   max_rounds, active_member_id, latest_diff, latest_verdict,
                   created_at, updated_at
            FROM group_runs
            WHERE group_id=?
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (group_id,),
        ).fetchone()
    return {
        "group": group,
        "messages": [_row_to_message(r) for r in msg_rows],
        "activeRun": _row_to_run(run_row) if run_row else None,
    }


def send_chat(data: Path, params: Data) -> Data:
    group_id = text(params.get("groupId"), 128).strip()
    content = text(params.get("content"), 8000).strip()
    mode = str(params.get("mode", "chat")).strip()
    if mode not in ("chat", "repair_review", "review_once"):
        raise ValueError("不支持的协作模式")
    raw_secrets = params.get("_secrets")
    secrets = (
        {str(k): str(v) for k, v in raw_secrets.items()}
        if isinstance(raw_secrets, dict)
        else {}
    )
    group = get_group(data, {"id": group_id})
    members: list[Data] = group["members"]
    targets = parse_mentions(content, members)

    user_msg = _insert_message(
        data,
        group_id=group_id,
        sender_kind="user",
        member_name="你",
        content=content,
        status="sent",
        mode=mode,
    )

    if mode == "chat" and not targets:
        return {"message": user_msg, "run": None, "targets": []}

    if mode in ("repair_review", "review_once") and not targets:
        if mode == "review_once":
            rev = next((m for m in members if _is_reviewer_member(m)), None)
            targets = [rev] if rev else [members[0]]
        else:
            dev = next((m for m in members if m["role"] == "developer"), None)
            targets = [dev] if dev else [members[0]]

    run_id = uuid.uuid4().hex
    now = _now()
    with closing(_connect(data)) as db, db:
        ensure_tables(db)
        db.execute(
            """
            INSERT INTO group_runs
            (id, group_id, control_epoch, state, mode, requirement, round, max_rounds,
             active_member_id, latest_diff, latest_verdict, created_at, updated_at)
            VALUES (?, ?, 1, 'running', ?, ?, 0, ?, '', '', '', ?, ?)
            """,
            (run_id, group_id, mode, content, MAX_AUTO_ROUNDS, now, now),
        )

    worker = threading.Thread(
        target=_run_pipeline_worker,
        kwargs={
            "data": data,
            "group_id": group_id,
            "run_id": run_id,
            "mode": mode,
            "requirement": content,
            "targets": targets,
            "workspace_path": group["workspacePath"],
            "secrets": secrets,
        },
        daemon=True,
    )
    worker.start()

    return {
        "message": user_msg,
        "run": _get_run(data, run_id),
        "targets": [m["displayName"] for m in targets],
    }


def stop_run(data: Path, params: Data) -> Data:
    run_id = text(params.get("runId"), 128).strip()
    run = _get_run(data, run_id)
    if not run:
        raise ValueError("找不到该执行记录")
    with _LOCK:
        _CANCELLED_RUNS.add(run_id)
        proc = _ACTIVE_PROCS.get(run_id)
        ag_ctx = _ACTIVE_AG_SESSIONS.get(run_id)
    if proc is not None:
        _kill_proc(proc)
    if ag_ctx is not None:
        ag_sid, ag_prompt = ag_ctx
        set_cancel_marker(
            data,
            conversation_id=ag_sid,
            run_id=run_id,
            reason="Relay 已终止本轮任务",
            prompt_text=ag_prompt,
        )
    _update_run(
        data,
        run_id,
        state="stopped",
        activeMemberId="",
        controlEpoch=int(run["controlEpoch"]) + 1,
    )
    _insert_message(
        data,
        group_id=run["groupId"],
        sender_kind="system",
        content="已请求终止执行并冻结后续自动交接。",
        run_id=run_id,
        mode=run["mode"],
    )
    return {"run": _get_run(data, run_id)}


def pause_run(data: Path, params: Data) -> Data:
    run_id = text(params.get("runId"), 128).strip()
    run = _get_run(data, run_id)
    if not run:
        raise ValueError("找不到该执行记录")
    with _LOCK:
        _PAUSED_RUNS.add(run_id)
    _update_run(
        data,
        run_id,
        state="paused",
        controlEpoch=int(run["controlEpoch"]) + 1,
    )
    return {"run": _get_run(data, run_id)}


def accept_run(data: Path, params: Data) -> Data:
    run_id = text(params.get("runId"), 128).strip()
    run = _get_run(data, run_id)
    if not run:
        raise ValueError("找不到该执行记录")
    if run["state"] != "awaiting_accept":
        raise ValueError("当前状态不可验收")
    _update_run(data, run_id, state="accepted", activeMemberId="")
    _insert_message(
        data,
        group_id=run["groupId"],
        sender_kind="system",
        content="用户已验收本轮交付结果。",
        run_id=run_id,
        mode=run["mode"],
    )
    return {"run": _get_run(data, run_id)}


def chat_dispatch(data: Path, method: str, params: Data) -> Data:
    if method == "chat.state":
        return get_chat_state(data, params)
    if method == "chat.send":
        return send_chat(data, params)
    if method == "chat.stop":
        return stop_run(data, params)
    if method == "chat.pause":
        return pause_run(data, params)
    if method == "chat.accept":
        return accept_run(data, params)
    raise ValueError("不支持的群聊消息操作")
