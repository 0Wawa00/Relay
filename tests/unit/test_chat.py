"""Unit tests for @mention parsing, review verdict parsing, and chat state safety."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services"))

from relayd.agents import agent_dispatch
from relayd.chat import (
    capture_workspace_diff,
    chat_dispatch,
    parse_mentions,
    parse_review_verdict,
)
from relayd.groups import group_dispatch


def test_parse_mentions_longest_first_and_boundaries() -> None:
    members = [
        {"id": "1", "displayName": "开发"},
        {"id": "2", "displayName": "开发专家"},
        {"id": "3", "displayName": "审查者"},
    ]
    matched = parse_mentions("请 @开发专家 和 @审查者 看看，邮箱 a@开发.com", members)
    assert [m["id"] for m in matched] == ["2", "3"]
    assert parse_mentions("普通消息没有点名", members) == []


def test_parse_review_verdict_strict() -> None:
    v, b, s = parse_review_verdict(
        '看起来不错。\n```json\n{"verdict": "approved", "blocking": [], "summary": "OK"}\n```'
    )
    assert (v, b, s) == ("approved", [], "OK")

    # Contradictory approved + blocking must become changes_required
    v2, b2, _ = parse_review_verdict(
        '```json\n{"verdict": "approved", "blocking": ["missing test"], "summary": "ok"}\n```'
    )
    assert v2 == "changes_required"
    assert b2 == ["missing test"]

    # Plain prose without JSON block must NOT auto-approve
    v3, b3, _ = parse_review_verdict("Looks approved and totally fine to merge!")
    assert (v3, b3) == ("", [])


def test_capture_workspace_diff_in_git_repo(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(
        ["git", "config", "user.email", "test@example.com"], cwd=repo, check=True
    )
    subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
    f = repo / "calc.py"
    f.write_text("def add(a, b):\n    return a - b\n", encoding="utf-8")
    subprocess.run(["git", "add", "calc.py"], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True)

    f.write_text("def add(a, b):\n    return a + b\n", encoding="utf-8")
    diff = capture_workspace_diff(str(repo))
    assert "calc.py" in diff
    assert "-    return a - b" in diff
    assert "+    return a + b" in diff


def test_plain_chat_without_mention_does_not_spawn_run(tmp_path: Path) -> None:
    data = tmp_path / "data"
    agent = agent_dispatch(
        data,
        "agent.save",
        {
            "id": "a1",
            "name": "API",
            "kind": "openai_compat",
            "endpoint": "https://example.com/v1",
            "model": "gpt-4.1-mini",
        },
    )["agent"]
    group = group_dispatch(
        data,
        "group.create",
        {
            "name": "Chat Group",
            "members": [
                {"displayName": "开发者", "role": "developer", "agentId": agent["id"]},
                {"displayName": "审查者", "role": "reviewer", "agentId": agent["id"]},
            ],
        },
    )["group"]
    res = chat_dispatch(
        data,
        "chat.send",
        {"groupId": group["id"], "content": "大家好，先记录一下背景", "mode": "chat"},
    )
    assert res["run"] is None
    assert res["targets"] == []
    state = chat_dispatch(data, "chat.state", {"groupId": group["id"]})
    assert len(state["messages"]) == 1
    assert state["messages"][0]["senderKind"] == "user"
    assert state["activeRun"] is None
