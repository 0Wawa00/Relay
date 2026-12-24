"""Unit tests for agent connections and collaborative group creation."""

from __future__ import annotations

import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services"))

from relayd.agents import agent_dispatch, detect_local_agents
from relayd.groups import group_dispatch


def test_detect_local_agents_shape() -> None:
    detected = detect_local_agents()
    kinds = {item["kind"] for item in detected}
    assert {
        "codex_desktop",
        "codex_cli",
        "antigravity_desktop",
        "antigravity_cli",
    } <= kinds
    assert "claude_cli" not in kinds
    for item in detected:
        assert item["status"] in (
            "available",
            "needs_login",
            "unavailable",
            "unverified",
            "error",
        )
        assert isinstance(item["detail"], str)
        assert isinstance(item["found"], bool)


def test_agent_crud_and_no_plaintext_secret(tmp_path: Path) -> None:
    saved = agent_dispatch(
        tmp_path,
        "agent.save",
        {
            "id": "api-1",
            "name": "Test API",
            "kind": "openai_compat",
            "endpoint": "https://example.com/v1/",
            "model": "gpt-4.1-mini",
            "hasSecret": True,
        },
    )["agent"]
    assert saved["id"] == "api-1"
    assert saved["endpoint"] == "https://example.com/v1"
    assert saved["hasSecret"] is True
    assert saved["status"] == "unverified"

    listed = agent_dispatch(tmp_path, "agent.list", {})["agents"]
    assert len(listed) == 1
    assert listed[0]["name"] == "Test API"

    with closing(sqlite3.connect(tmp_path / "workspace.sqlite3")) as db:
        cols = [r[1] for r in db.execute("PRAGMA table_info(agent_connections)")]
        assert "api_key" not in cols
        assert "secret" not in cols

    with pytest.raises(ValueError, match="http://"):
        agent_dispatch(
            tmp_path,
            "agent.save",
            {
                "name": "Bad URL",
                "kind": "openai_compat",
                "endpoint": "ftp://example.com",
                "model": "x",
            },
        )

    with pytest.raises(ValueError, match="模型名称"):
        agent_dispatch(
            tmp_path,
            "agent.save",
            {
                "name": "No Model",
                "kind": "openai_compat",
                "endpoint": "https://example.com/v1",
                "model": "",
            },
        )

    removed = agent_dispatch(tmp_path, "agent.remove", {"id": "api-1"})
    assert removed["removed"] is True
    assert agent_dispatch(tmp_path, "agent.list", {})["agents"] == []


def test_group_creation_with_inline_members_and_isolation(tmp_path: Path) -> None:
    data = tmp_path / "data"
    proj = tmp_path / "project"
    proj.mkdir()

    a1 = agent_dispatch(
        data,
        "agent.save",
        {
            "id": "ag-dev",
            "name": "Dev API",
            "kind": "openai_compat",
            "endpoint": "https://example.com/v1",
            "model": "model-dev",
        },
    )["agent"]
    a2 = agent_dispatch(
        data,
        "agent.save",
        {
            "id": "ag-rev",
            "name": "Rev API",
            "kind": "openai_compat",
            "endpoint": "https://example.com/v1",
            "model": "model-rev",
        },
    )["agent"]

    # Reject missing members / invalid role / unknown agent / duplicate names
    with pytest.raises(ValueError, match="至少添加一名"):
        group_dispatch(data, "group.create", {"name": "Empty", "members": []})

    with pytest.raises(ValueError, match="有效角色"):
        group_dispatch(
            data,
            "group.create",
            {
                "name": "Bad Role",
                "members": [
                    {"displayName": "A", "role": "invalid", "agentId": a1["id"]}
                ],
            },
        )

    with pytest.raises(ValueError, match="不存在"):
        group_dispatch(
            data,
            "group.create",
            {
                "name": "Bad Agent",
                "members": [
                    {"displayName": "A", "role": "developer", "agentId": "missing"}
                ],
            },
        )

    with pytest.raises(ValueError, match="重复"):
        group_dispatch(
            data,
            "group.create",
            {
                "name": "Dup",
                "members": [
                    {"displayName": "Dev", "role": "developer", "agentId": a1["id"]},
                    {"displayName": "dev", "role": "reviewer", "agentId": a2["id"]},
                ],
            },
        )

    with pytest.raises(ValueError, match="不存在"):
        group_dispatch(
            data,
            "group.create",
            {
                "name": "Bad Dir",
                "workspacePath": str(tmp_path / "does-not-exist"),
                "members": [
                    {"displayName": "Dev", "role": "developer", "agentId": a1["id"]}
                ],
            },
        )

    # Confirm zero orphaned rows after failed creations
    assert group_dispatch(data, "group.list", {})["groups"] == []

    g1 = group_dispatch(
        data,
        "group.create",
        {
            "name": "Bug Fix Crew",
            "workspacePath": str(proj),
            "description": "Isolated repair group",
            "members": [
                {"displayName": "开发者", "role": "developer", "agentId": a1["id"]},
                {"displayName": "审查者", "role": "reviewer", "agentId": a2["id"]},
            ],
        },
    )["group"]
    assert g1["name"] == "Bug Fix Crew"
    assert g1["workspacePath"] == str(proj.resolve())
    assert len(g1["members"]) == 2
    assert g1["members"][0]["role"] == "developer"
    assert g1["members"][1]["role"] == "code_reviewer"
    assert g1["members"][1]["roleName"] == "代码评审者"

    g2 = group_dispatch(
        data,
        "group.create",
        {
            "name": "Review Only Group",
            "members": [
                {"displayName": "独审", "role": "reviewer", "agentId": a2["id"]},
            ],
        },
    )["group"]

    # Bound agent cannot be deleted while referenced by group members
    with pytest.raises(ValueError, match="正被"):
        agent_dispatch(data, "agent.remove", {"id": a1["id"]})

    # Revision conflict is rejected
    with pytest.raises(ValueError, match="已更新"):
        group_dispatch(
            data,
            "group.update",
            {
                "id": g1["id"],
                "revision": 99,
                "name": "Renamed",
                "members": [
                    {"displayName": "开发者", "role": "developer", "agentId": a1["id"]}
                ],
            },
        )

    # Cross-group isolation: removing g1 leaves g2 intact
    group_dispatch(data, "group.remove", {"id": g1["id"]})
    remaining = group_dispatch(data, "group.list", {})["groups"]
    assert [g["id"] for g in remaining] == [g2["id"]]
    assert len(remaining[0]["members"]) == 1

    # Now a1 is unbound and can be removed cleanly
    assert agent_dispatch(data, "agent.remove", {"id": a1["id"]})["removed"] is True
