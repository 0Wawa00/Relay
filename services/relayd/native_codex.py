"""Minimal stdlib RFC 6455 WebSocket-over-Unix-Socket client for Codex App Server."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import socket
import struct
import time
from pathlib import Path
from typing import Any

Data = dict[str, Any]

_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def default_codex_socket() -> Path:
    return Path.home() / ".codex/app-server-control/app-server-control.sock"


def resolve_codex_socket(configured: str = "") -> Path | None:
    if configured and configured.strip():
        candidate = Path(configured.strip()).expanduser()
        if candidate.exists():
            return candidate
        return None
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
    """JSON-RPC client connected directly to the local Codex App Server socket."""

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
        # Keep any buffered frame bytes after HTTP headers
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
        self.sock.settimeout(max(0.2, timeout))
        parts: list[bytes] = []
        frame_opcode = 0
        while True:
            b0, b1 = self._read_bytes(2)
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
            if opcode == 0x9:  # ping -> pong
                self.sock.sendall(encode_ws_frame(payload, opcode=0xA))
                continue
            if opcode == 0x8:  # close
                raise ConnectionError("Codex App Server 关闭了会话")
            if opcode == 0xA:  # pong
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


def probe_codex_desktop(configured: str = "") -> tuple[str, str, str]:
    """Probe the local Codex App Server socket with a real initialize handshake."""
    path = resolve_codex_socket(configured)
    if not path:
        return (
            "unavailable",
            "未检测到运行中的 Codex 桌面控制套接字（请先启动 Codex 桌面应用）",
            str(configured.strip() or default_codex_socket()),
        )
    client: CodexDesktopClient | None = None
    try:
        client = CodexDesktopClient(path, timeout=5.0)
        ua = str(client.hello.get("userAgent", "")).strip()
        detail = f"原生 App Server 已连接 · {ua}" if ua else "原生 App Server 已连接"
        return "available", detail, str(path)
    except (OSError, TimeoutError, ConnectionError, RuntimeError) as exc:
        return "unavailable", f"无法连接 Codex App Server：{exc}", str(path)
    finally:
        if client is not None:
            client.close()


def extract_last_assistant_text(thread: Data) -> str:
    """Extract the latest assistant text from a thread/read response."""
    turns = thread.get("turns")
    if not isinstance(turns, list):
        return ""
    for turn in reversed(turns):
        if not isinstance(turn, dict):
            continue
        items = turn.get("items")
        if not isinstance(items, list):
            continue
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
    """Run one turn on the local Codex App Server and return (ok, text, err, thread_id)."""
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
                if ev.get("method") == "turn/completed":
                    params = ev.get("params", {})
                    if isinstance(params, dict) and params.get("threadId") == thread_id:
                        t = params.get("turn", {})
                        if isinstance(t, dict) and (
                            not turn_id or t.get("id") == turn_id
                        ):
                            completed = True
                            status = str(t.get("status", ""))
                            if status in ("failed", "interrupted"):
                                return (
                                    False,
                                    "",
                                    f"Codex 原生轮次状态：{status}",
                                    thread_id,
                                )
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

        thread_data = client.rpc("thread/read", threadId=thread_id, includeTurns=True)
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
