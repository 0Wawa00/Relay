"""Unit tests for stdlib Codex App Server WebSocket helpers and diagnostics."""

from __future__ import annotations

import struct
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services"))

from relayd.native_codex import (
    encode_ws_frame,
    extract_last_assistant_text,
    inspect_codex_desktop,
    inspect_socket_state,
)


def test_encode_ws_frame_masks_client_payload() -> None:
    payload = b'{"method":"initialize"}'
    frame = encode_ws_frame(payload)
    assert frame[0] == 0x81  # FIN + text opcode
    assert (frame[1] & 0x80) == 0x80  # masked per RFC 6455
    assert (frame[1] & 0x7F) == len(payload)
    mask = frame[2:6]
    unmasked = bytes(b ^ mask[i & 3] for i, b in enumerate(frame[6:]))
    assert unmasked == payload


def test_encode_ws_frame_extended_length() -> None:
    payload = b"a" * 300
    frame = encode_ws_frame(payload)
    assert frame[0] == 0x81
    assert (frame[1] & 0x7F) == 126
    (length,) = struct.unpack("!H", frame[2:4])
    assert length == 300
    mask = frame[4:8]
    unmasked = bytes(b ^ mask[i & 3] for i, b in enumerate(frame[8:]))
    assert unmasked == payload


def test_extract_last_assistant_text() -> None:
    thread = {
        "turns": [
            {
                "items": [
                    {"type": "userMessage", "text": "hi"},
                    {"type": "agentMessage", "text": "first reply"},
                ]
            },
            {
                "items": [
                    {
                        "type": "agent_message",
                        "content": [{"type": "text", "text": "latest reply"}],
                    }
                ]
            },
        ]
    }
    assert extract_last_assistant_text(thread) == "latest reply"
    assert extract_last_assistant_text({"turns": []}) == ""


def test_inspect_socket_state_variants(tmp_path: Path) -> None:
    missing = tmp_path / "missing.sock"
    assert inspect_socket_state(missing) == "missing"

    dangling = tmp_path / "dangling.sock"
    dangling.symlink_to(tmp_path / "gone-target")
    assert inspect_socket_state(dangling) == "dangling"

    present = tmp_path / "present.sock"
    present.write_text("", encoding="utf-8")
    assert inspect_socket_state(present) == "present"


def test_inspect_codex_desktop_running_app_without_socket_is_unavailable(
    tmp_path: Path,
) -> None:
    fake_app = tmp_path / "ChatGPT.app"
    fake_app.mkdir()
    missing_sock = tmp_path / "app-server-control.sock"
    with (
        patch(
            "relayd.native_codex.find_codex_desktop_app",
            return_value=(fake_app, "26.1218.51550"),
        ),
        patch("relayd.native_codex._is_desktop_app_running", return_value=True),
        patch("relayd.native_codex.find_codex_binary", return_value="/usr/bin/codex"),
        patch("relayd.native_codex.query_daemon_version", return_value={}),
    ):
        info = inspect_codex_desktop(str(missing_sock))
    assert info["status"] == "unavailable"
    assert info["diagnostics"]["appInstalled"] is True
    assert info["diagnostics"]["appRunning"] is True
    assert info["diagnostics"]["socketState"] == "missing"
    assert info["diagnostics"]["handshakeOk"] is False
    assert "stdio://" in info["detail"]


def test_inspect_codex_desktop_dangling_socket_reports_restart(
    tmp_path: Path,
) -> None:
    dangling = tmp_path / "app-server-control.sock"
    dangling.symlink_to(tmp_path / "nonexistent-target")
    with (
        patch("relayd.native_codex.find_codex_desktop_app", return_value=(None, "")),
        patch("relayd.native_codex._is_desktop_app_running", return_value=False),
        patch("relayd.native_codex.find_codex_binary", return_value="/usr/bin/codex"),
        patch("relayd.native_codex.query_daemon_version", return_value={}),
    ):
        info = inspect_codex_desktop(str(dangling))
    assert info["status"] == "unavailable"
    assert info["diagnostics"]["socketState"] == "dangling"
    assert info["diagnostics"]["handshakeOk"] is False
    assert "daemon restart" in info["detail"]
