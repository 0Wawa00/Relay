"""Unit tests for production Antigravity Sidecar adapter and scoped cancel hook."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services"))

from relayd.native_antigravity import (
    bind_conversation,
    clear_cancel_marker,
    count_complete_lines,
    extract_planner_reply,
    read_transcript_steps,
    run_antigravity_desktop_turn,
    set_cancel_marker,
)

HOOK_SCRIPT = (
    Path(__file__).resolve().parents[2] / "integrations/antigravity/cancel_hook.py"
)


def test_bind_conversation_validates_uuid_and_workspace(tmp_path: Path) -> None:
    sid = "11111111-2222-3333-4444-555555555555"
    proj = tmp_path / "proj"
    proj.mkdir()
    other = tmp_path / "other"
    other.mkdir()

    meta_ok = json.dumps(
        {
            "response": {
                "conversationMetadata": {
                    "metadata": {
                        "rootConversationId": sid,
                        "workspaceUris": [proj.resolve().as_uri()],
                    }
                }
            }
        }
    )
    with (
        patch.dict("os.environ", {"ANTIGRAVITY_LS_ADDRESS": "127.0.0.1:9999"}),
        patch(
            "relayd.native_antigravity.resolve_agentapi",
            return_value="/usr/bin/agentapi",
        ),
        patch(
            "relayd.native_antigravity._run_agentapi",
            return_value=(True, meta_ok, ""),
        ),
    ):
        bound = bind_conversation(sid, str(proj))
        assert bound["conversationId"] == sid

        with pytest.raises(ValueError, match="不一致"):
            bind_conversation(sid, str(other))

    with pytest.raises(ValueError, match="UUID"):
        bind_conversation("not-a-uuid", str(proj))


def test_transcript_cursor_skips_partial_and_history(tmp_path: Path) -> None:
    log = tmp_path / "transcript.jsonl"
    log.write_text(
        json.dumps({"type": "PLANNER_RESPONSE", "content": "old reply"}) + "\n",
        encoding="utf-8",
    )
    start = count_complete_lines(log)
    assert start == 1

    # Append a new complete reply plus a trailing incomplete line
    with log.open("a", encoding="utf-8") as fh:
        fh.write(
            json.dumps({"type": "PLANNER_RESPONSE", "content": "new reply"}) + "\n"
        )
        fh.write('{"type": "PLANNER_RESPONSE", "content": "trun')

    steps = read_transcript_steps(log, start_line=start)
    assert len(steps) == 1
    assert extract_planner_reply(steps) == "new reply"


def test_cancel_hook_terminates_only_cancelled_turn(tmp_path: Path) -> None:
    sid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
    other = "ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee"
    set_cancel_marker(
        tmp_path,
        conversation_id=sid,
        run_id="run-1",
        reason="Relay stopped run-1",
        prompt_text="sleep 60",
    )
    reg = tmp_path / "antigravity_cancel.json"

    def run_hook(payload: str) -> dict[str, object]:
        proc = subprocess.run(
            [sys.executable, str(HOOK_SCRIPT), str(reg)],
            input=payload,
            capture_output=True,
            text=True,
            check=True,
        )
        obj: dict[str, object] = json.loads(proc.stdout)
        return obj

    # Matching cancelled conversation + prompt -> terminate
    res = run_hook(json.dumps({"conversationId": sid, "lastUserInput": "sleep 60"}))
    assert res.get("terminationBehavior") == "terminate"

    # Unrelated conversation -> fail open {}
    assert (
        run_hook(json.dumps({"conversationId": other, "lastUserInput": "sleep 60"}))
        == {}
    )

    # Same conversation, different prompt -> fail open {}
    assert (
        run_hook(json.dumps({"conversationId": sid, "lastUserInput": "continue work"}))
        == {}
    )

    # Malformed stdin -> fail open {}
    assert run_hook("{bad json") == {}

    clear_cancel_marker(tmp_path, conversation_id=sid, run_id="run-1")
    assert (
        run_hook(json.dumps({"conversationId": sid, "lastUserInput": "sleep 60"})) == {}
    )


def test_run_antigravity_desktop_turn_roundtrip(tmp_path: Path) -> None:
    sid = "12345678-1234-1234-1234-1234567890ab"
    proj = tmp_path / "proj"
    proj.mkdir()
    log = tmp_path / "transcript.jsonl"
    log.write_text("", encoding="utf-8")

    meta_ok = json.dumps(
        {
            "response": {
                "conversationMetadata": {
                    "metadata": {
                        "rootConversationId": sid,
                        "workspaceUris": [proj.resolve().as_uri()],
                    }
                }
            }
        }
    )

    def fake_api(_bin: str, args: list[str]) -> tuple[bool, str, str]:
        if args[0] == "get-conversation-metadata":
            return True, meta_ok, ""
        if args[0] == "send-message":
            with log.open("a", encoding="utf-8") as fh:
                fh.write(
                    json.dumps(
                        {"type": "PLANNER_RESPONSE", "content": "AG_SIDE_CAR_OK"}
                    )
                    + "\n"
                )
            return True, "{}", ""
        return False, "", f"unexpected: {args}"

    with (
        patch.dict("os.environ", {"ANTIGRAVITY_LS_ADDRESS": "127.0.0.1:9999"}),
        patch(
            "relayd.native_antigravity.resolve_agentapi",
            return_value="/usr/bin/agentapi",
        ),
        patch("relayd.native_antigravity.transcript_path", return_value=log),
        patch("relayd.native_antigravity._run_agentapi", side_effect=fake_api),
    ):
        ok, reply, err, out_sid = run_antigravity_desktop_turn(
            data_dir=tmp_path,
            run_id="r-1",
            conversation_id=sid,
            workspace_path=str(proj),
            title="Relay Test",
            prompt="hello",
            is_cancelled=lambda: False,
            timeout=10,
        )
    assert ok is True
    assert err == ""
    assert out_sid == sid
    assert reply == "AG_SIDE_CAR_OK"
