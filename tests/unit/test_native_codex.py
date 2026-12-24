"""Unit tests for stdlib Codex App Server WebSocket helpers."""

from __future__ import annotations

import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services"))

from relayd.native_codex import encode_ws_frame, extract_last_assistant_text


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
