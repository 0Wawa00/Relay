"""Minimal stdlib RFC 6455 WebSocket-over-Unix-Socket client for Codex App Server.

Architecture note (verified against ChatGPT.app 26.1218.51550 & Codex 0.179/0.180):
- ChatGPT.app launches its own bundled `codex app-server --listen stdio://` over a
  private anonymous pipe; external apps cannot attach to that private stdio pipe.
- The shared Unix domain socket (`$CODEX_HOME/app-server-control/app-server-control.sock`)
  is created only by the official managed daemon (`codex app-server daemon start`,
  which runs `codex app-server --listen unix:// --managed-daemon`).
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import plistlib
import shutil
import socket
import struct
import subprocess
import time
from pathlib import Path
from typing import Any

Data = dict[str, Any]

_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def codex_home() -> Path:
    raw = os.environ.get("CODEX_HOME", "").strip()
    return Path(raw).expanduser() if raw else Path.home() / ".codex"


def default_codex_socket() -> Path:
    return codex_home() / "app-server-control/app-server-control.sock"


def _desktop_app_candidates() -> list[Path]:
    home = Path.home()
    return [
        Path("/Applications/ChatGPT.app"),
        Path("/Applications/Codex.app"),
        home / "Applications/ChatGPT.app",
        home / "Applications/Codex.app",
    ]


def find_codex_desktop_app() -> tuple[Path | None, str]:
    """Return (app_path, version) for an installed Codex/ChatGPT desktop app."""
    for candidate in _desktop_app_candidates():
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


def _is_desktop_app_running(app_path: Path | None) -> bool:
    if not app_path:
        return False
    exe_dir = str(app_path / "Contents/MacOS")
    try:
        proc = subprocess.run(
            ["pgrep", "-f", exe_dir],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=3.0,
            check=False,
        )
        return proc.returncode == 0 and bool(proc.stdout.strip())
    except (OSError, subprocess.TimeoutExpired):
        return False


def find_codex_binary() -> str | None:
    """Find a codex CLI capable of managing `codex app-server daemon`."""
    search_parts = [p for p in os.environ.get("PATH", "").split(os.pathsep) if p]
    home = Path.home()
    for extra in (
        str(home / ".local/bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
    ):
        if extra not in search_parts:
            search_parts.append(extra)
    found = shutil.which("codex", path=os.pathsep.join(search_parts))
    if found:
        return found
    for app_path in _desktop_app_candidates():
        bundled = (
            app_path / "Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
        )
        if bundled.is_file() and os.access(bundled, os.X_OK):
            return str(bundled)
    return None


def query_daemon_version(codex_bin: str | None = None) -> Data:
    """Run official `codex app-server daemon version` to read authoritative metadata."""
    binary = codex_bin or find_codex_binary()
    if not binary:
        return {}
    try:
        proc = subprocess.run(
            [binary, "app-server", "daemon", "version"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=5.0,
            check=False,
        )
        if proc.returncode != 0 or not proc.stdout.strip():
            return {}
        payload = json.loads(proc.stdout.strip())
        return payload if isinstance(payload, dict) else {}
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError):
        return {}


def inspect_socket_state(path: Path) -> str:
    """Distinguish missing, dangling (broken symlink), and present socket paths."""
    if path.exists():
        return "present"
    if path.is_symlink():
        return "dangling"
    return "missing"


def resolve_codex_socket(configured: str = "") -> Path | None:
    if configured and configured.strip():
        candidate = Path(configured.strip()).expanduser()
        if candidate.exists():
            return candidate
        return None
    daemon_info = query_daemon_version()
    raw_sock = str(daemon_info.get("socketPath", "")).strip()
    if raw_sock:
        candidate = Path(raw_sock).expanduser()
        if candidate.exists():
            return candidate
    default = default_codex_socket()
    if default.exists():
        return default
    return None


def encode_ws_frame(payload: bytes, opcode: int = 0x1) -> bytes:
    """Encode a single FIN masked RFC 6455 client frame."""
    header = bytearray([0x80 | (opcode & 0x0F)])
    length = len(payload)
    if length < 126:
        header.append(0x80 | length)
    elif length < 65536:
        header.append(0x80 | 126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(0x80 | 127)
        header.extend(struct.pack("!Q", length))
    mask = os.urandom(4)
    header.extend(mask)
    masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
    return bytes(header) + masked


def _recv_exact(sock: socket.socket, n: int) -> bytes:
    chunks: list[bytes] = []
    remaining = n
    while remaining > 0:
        data = sock.recv(remaining)
        if not data:
            raise ConnectionError("Codex App Server 已断开连接")
        chunks.append(data)
        remaining -= len(data)
    return b"".join(chunks)


class CodexDesktopClient:
    """JSON-RPC client connected to the local Codex App Server Unix socket."""

    def __init__(self, socket_path: Path, timeout: float = 10.0) -> None:
        self.socket_path = socket_path
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(timeout)
        self.sock.connect(str(socket_path))
        self._handshake()
        self.seq = 0
        self.events: list[Data] = []
        self.hello: Data = self.rpc(
            "initialize",
            clientInfo={
                "name": "relay_desktop",
                "title": "Relay Desktop",
                "version": "0.1.0",
            },
            capabilities={"experimentalApi": True},
            timeout=timeout,
        )
        self._send_json({"method": "initialized"})

    def _handshake(self) -> None:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        expected = base64.b64encode(
            hashlib.sha1((key + _WS_GUID).encode("ascii")).digest()
        ).decode("ascii")
        req = (
            "GET / HTTP/1.1\r\n"
            "Host: localhost\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self.sock.sendall(req.encode("ascii"))
        buf = bytearray()
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("WebSocket 握手失败：连接已关闭")
            buf.extend(chunk)
        head = buf.split(b"\r\n\r\n", 1)[0].decode("latin-1")
        if "101" not in head.splitlines()[0]:
            raise ConnectionError(f"WebSocket 握手被拒绝：{head.splitlines()[0]}")
        if expected.lower() not in head.lower():
            raise ConnectionError("WebSocket 握手校验失败")
        self._extra = bytes(buf.split(b"\r\n\r\n", 1)[1])

    def _read_bytes(self, n: int) -> bytes:
        if self._extra:
            take = self._extra[:n]
            self._extra = self._extra[n:]
            if len(take) == n:
                return take
            return take + _recv_exact(self.sock, n - len(take))
        return _recv_exact(self.sock, n)

    def _recv_frame(self, timeout: float = 30.0) -> tuple[int, bytes]:
        parts: list[bytes] = []
        frame_opcode = 0
        while True:
            # Wait for start of the next frame with the caller's poll timeout.
            self.sock.settimeout(max(0.2, timeout))
            b0, b1 = self._read_bytes(2)
            # Once a frame begins, give the body a full timeout so large frames never corrupt state.
            self.sock.settimeout(max(15.0, timeout))
            fin = (b0 & 0x80) != 0
            opcode = b0 & 0x0F
            if opcode != 0:
                frame_opcode = opcode
            masked = (b1 & 0x80) != 0
            length = b1 & 0x7F
            if length == 126:
                (length,) = struct.unpack("!H", self._read_bytes(2))
            elif length == 127:
                (length,) = struct.unpack("!Q", self._read_bytes(8))
            mask = self._read_bytes(4) if masked else b""
            payload = self._read_bytes(length) if length > 0 else b""
            if masked:
                payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
            if opcode == 0x9:
                self.sock.sendall(encode_ws_frame(payload, opcode=0xA))
                continue
            if opcode == 0x8:
                raise ConnectionError("Codex App Server 关闭了会话")
            if opcode == 0xA:
                continue
            parts.append(payload)
            if fin:
                return frame_opcode, b"".join(parts)

    def _send_json(self, obj: Data) -> None:
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.sock.sendall(encode_ws_frame(raw, opcode=0x1))

    def recv_json(self, timeout: float = 30.0) -> Data:
        opcode, payload = self._recv_frame(timeout=timeout)
        if opcode != 0x1:
            return {}
        data: Any = json.loads(payload.decode("utf-8", errors="replace"))
        return data if isinstance(data, dict) else {}

    def rpc(self, method: str, timeout: float = 60.0, **params: Any) -> Data:
        self.seq += 1
        req_id = self.seq
        self._send_json({"method": method, "params": params, "id": req_id})
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            data = self.recv_json(timeout=deadline - time.monotonic())
            if "method" in data:
                self.events.append(data)
                continue
            if data.get("id") == req_id:
                if "error" in data:
                    err = data["error"]
                    msg = (
                        err.get("message", str(err))
                        if isinstance(err, dict)
                        else str(err)
                    )
                    raise RuntimeError(msg)
                result = data.get("result")
                return result if isinstance(result, dict) else {}
        raise TimeoutError(f"Codex App Server 请求超时：{method}")

    def close(self) -> None:
        try:
            self.sock.sendall(encode_ws_frame(b"", opcode=0x8))
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass


def inspect_codex_desktop(configured: str = "") -> Data:
    """Return accurate layered diagnostics for Codex Desktop & managed App Server daemon.

    Strictly separates:
    1. appInstalled / appVersion
    2. appRunning (diagnostic only; NEVER implies availability)
    3. socketState (missing | dangling | present) & daemonStatus
    4. handshakeOk (true ONLY after live WebSocket + JSON-RPC initialize)
    """
    app_path, app_version = find_codex_desktop_app()
    app_running = _is_desktop_app_running(app_path)
    codex_bin = find_codex_binary()
    daemon_info = query_daemon_version(codex_bin)
    daemon_status = str(daemon_info.get("status", "")).strip()
    daemon_version = str(daemon_info.get("appServerVersion", "")).strip()

    if configured and configured.strip():
        socket_path = Path(configured.strip()).expanduser()
    else:
        raw_sock = str(daemon_info.get("socketPath", "")).strip()
        socket_path = (
            Path(raw_sock).expanduser() if raw_sock else default_codex_socket()
        )

    socket_state = inspect_socket_state(socket_path)
    diagnostics: Data = {
        "appInstalled": app_path is not None,
        "appPath": str(app_path) if app_path else "",
        "appVersion": app_version,
        "appRunning": app_running,
        "socketPath": str(socket_path),
        "socketState": socket_state,
        "daemonStatus": daemon_status or "not_running",
        "daemonVersion": daemon_version,
        "handshakeOk": False,
        "canStartDaemon": bool(codex_bin) and not (configured and configured.strip()),
    }

    if socket_state == "missing":
        app_label = (
            f"{app_path.name} {app_version}".strip() if app_path else "Codex 桌面应用"
        )
        if app_running:
            detail = (
                f"已检测到 {app_label} 正在运行，但其内置 app-server 使用私有 stdio:// 管道，无法外部接入。"
                "官方共享控制套接字未创建（托管 daemon 未启动）。"
                "可点击「启动官方 Daemon」或运行 `codex app-server daemon start`。"
            )
        elif app_path:
            detail = (
                f"已安装 {app_label}，托管控制套接字尚未创建。"
                "可点击「启动官方 Daemon」或运行 `codex app-server daemon start`。"
            )
        else:
            detail = (
                "未检测到 Codex 桌面应用与控制套接字。"
                "如需使用原生 App Server，请运行 `codex app-server daemon start`。"
            )
        return {
            "status": "unavailable",
            "detail": detail,
            "endpoint": str(socket_path),
            "diagnostics": diagnostics,
        }

    if socket_state == "dangling":
        return {
            "status": "unavailable",
            "detail": (
                f"检测到失效的控制套接字链接（{socket_path}），可能因系统重启或后台进程退出。"
                "请点击「启动官方 Daemon」或运行 `codex app-server daemon restart`。"
            ),
            "endpoint": str(socket_path),
            "diagnostics": diagnostics,
        }

    client: CodexDesktopClient | None = None
    try:
        client = CodexDesktopClient(socket_path, timeout=5.0)
        ua = str(client.hello.get("userAgent", "")).strip()
        diagnostics["handshakeOk"] = True
        version_note = daemon_version or ua
        detail = (
            f"官方托管 App Server 握手成功 · {version_note}"
            "（共享 ~/.codex 配置与登录；与 ChatGPT.app 私有 stdio 子进程独立）"
        )
        return {
            "status": "available",
            "detail": detail,
            "endpoint": str(socket_path),
            "diagnostics": diagnostics,
        }
    except (OSError, TimeoutError, ConnectionError, RuntimeError) as exc:
        return {
            "status": "error",
            "detail": f"控制套接字存在但协议握手失败：{exc}",
            "endpoint": str(socket_path),
            "diagnostics": diagnostics,
        }
    finally:
        if client is not None:
            client.close()


def probe_codex_desktop(configured: str = "") -> tuple[str, str, str]:
    """Compatibility wrapper returning (status, detail, endpoint)."""
    info = inspect_codex_desktop(configured)
    return str(info["status"]), str(info["detail"]), str(info["endpoint"])


def start_codex_daemon() -> Data:
    """Explicitly start the official managed Codex App Server daemon and re-probe."""
    binary = find_codex_binary()
    if not binary:
        raise ValueError("未找到可用的 codex 可执行文件，无法启动官方托管 Daemon")
    try:
        proc = subprocess.run(
            [binary, "app-server", "daemon", "start"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=25.0,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise ValueError("启动 Codex 托管 Daemon 超时") from exc
    except OSError as exc:
        raise ValueError(f"启动 Codex 托管 Daemon 失败：{exc}") from exc

    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or f"退出码 {proc.returncode}").strip()
        raise ValueError(f"启动 Codex 托管 Daemon 失败：{err[:400]}")

    # Wait briefly for socket creation and perform real handshake verification.
    deadline = time.monotonic() + 8.0
    last = inspect_codex_desktop()
    while time.monotonic() < deadline and last["status"] != "available":
        time.sleep(0.4)
        last = inspect_codex_desktop()
    return last


def _text_from_items(items: Any) -> str:
    if not isinstance(items, list):
        return ""
    for item in reversed(items):
        if not isinstance(item, dict):
            continue
        item_type = str(item.get("type", "")).lower()
        if item_type in ("agentmessage", "agent_message", "assistantmessage"):
            text_val = item.get("text")
            if isinstance(text_val, str) and text_val.strip():
                return text_val.strip()
            content = item.get("content")
            if isinstance(content, list):
                parts = [
                    str(c.get("text", ""))
                    for c in content
                    if isinstance(c, dict) and c.get("text")
                ]
                joined = "\n".join(p.strip() for p in parts if p.strip())
                if joined:
                    return joined
    return ""


def extract_last_assistant_text(thread: Data) -> str:
    """Extract the latest assistant text from a thread/read response."""
    turns = thread.get("turns")
    if not isinstance(turns, list):
        return ""
    for turn in reversed(turns):
        if not isinstance(turn, dict):
            continue
        found = _text_from_items(turn.get("items"))
        if found:
            return found
    return ""


def run_codex_desktop_turn(
    *,
    socket_path: Path,
    workspace_path: str,
    prompt: str,
    read_only: bool,
    ephemeral: bool,
    thread_title: str,
    is_cancelled: Any,
    on_started: Any = None,
    timeout: int = 180,
) -> tuple[bool, str, str, str]:
    """Run one turn on the managed Codex App Server and return (ok, text, err, thread_id)."""
    client: CodexDesktopClient | None = None
    thread_id = ""
    try:
        client = CodexDesktopClient(socket_path, timeout=15.0)
        cwd = (
            workspace_path
            if workspace_path and Path(workspace_path).is_dir()
            else str(Path.cwd())
        )
        sandbox = "read-only" if read_only else "workspace-write"
        started = client.rpc(
            "thread/start",
            cwd=cwd,
            ephemeral=ephemeral,
            sandbox=sandbox,
            approvalPolicy="never",
        )
        thread_obj = started.get("thread")
        if not isinstance(thread_obj, dict) or not thread_obj.get("id"):
            return False, "", "Codex App Server 未返回有效 threadId", ""
        thread_id = str(thread_obj["id"])
        if not ephemeral and thread_title:
            try:
                client.rpc("thread/name/set", threadId=thread_id, name=thread_title)
            except (RuntimeError, TimeoutError):
                pass
        if on_started:
            on_started(thread_id)

        turn_res = client.rpc(
            "turn/start",
            threadId=thread_id,
            input=[{"type": "text", "text": prompt}],
        )
        turn_obj = turn_res.get("turn")
        turn_id = str(turn_obj.get("id", "")) if isinstance(turn_obj, dict) else ""

        deadline = time.monotonic() + timeout
        completed = False
        reply_from_events = ""
        while time.monotonic() < deadline:
            if is_cancelled():
                if turn_id:
                    try:
                        client.rpc(
                            "turn/interrupt",
                            threadId=thread_id,
                            turnId=turn_id,
                            timeout=5.0,
                        )
                    except (RuntimeError, TimeoutError, OSError):
                        pass
                return False, "", "任务已被用户终止", thread_id

            for ev in list(client.events):
                method = ev.get("method")
                params = ev.get("params", {})
                if not isinstance(params, dict):
                    continue
                if method == "item/completed" and params.get("threadId") in (
                    None,
                    thread_id,
                ):
                    text_val = _text_from_items([params.get("item")])
                    if text_val:
                        reply_from_events = text_val
                if method == "turn/completed" and params.get("threadId") == thread_id:
                    t = params.get("turn", {})
                    if isinstance(t, dict) and (not turn_id or t.get("id") == turn_id):
                        completed = True
                        status = str(t.get("status", ""))
                        if status in ("failed", "interrupted"):
                            return (
                                False,
                                "",
                                f"Codex 原生轮次状态：{status}",
                                thread_id,
                            )
                        turn_text = _text_from_items(t.get("items"))
                        if turn_text:
                            reply_from_events = turn_text
                        break
            if completed:
                break
            try:
                ev = client.recv_json(timeout=min(1.5, deadline - time.monotonic()))
                if "method" in ev:
                    client.events.append(ev)
            except TimeoutError:
                continue

        if not completed:
            return False, "", f"Codex 原生执行超时（超过 {timeout} 秒）", thread_id

        reply = reply_from_events
        if not reply and not ephemeral:
            thread_data = client.rpc(
                "thread/read", threadId=thread_id, includeTurns=True
            )
            thread_body = thread_data.get("thread", {})
            reply = (
                extract_last_assistant_text(thread_body)
                if isinstance(thread_body, dict)
                else ""
            )
        if not reply:
            return False, "", "Codex 原生轮次完成，但未读取到文本回复", thread_id
        return True, reply, "", thread_id
    except (OSError, TimeoutError, ConnectionError, RuntimeError) as exc:
        return False, "", f"Codex 原生调用失败：{exc}", thread_id
    finally:
        if client is not None:
            client.close()
