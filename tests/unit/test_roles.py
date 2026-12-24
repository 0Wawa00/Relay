"""Unit tests for built-in roles, 3-mode prompt config, and custom roles."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services"))

from relayd.agents import agent_dispatch
from relayd.groups import group_dispatch
from relayd.roles import (
    build_execution_prompt,
    resolve_prompt,
    resolve_role,
    role_dispatch,
)


def test_resolve_prompt_three_modes() -> None:
    default = "BASE PROMPT"
    assert resolve_prompt(default, "default", "ignored") == "BASE PROMPT"
    appended = resolve_prompt(default, "append", "必须附带单测")
    assert appended.startswith("BASE PROMPT")
    assert "必须附带单测" in appended
    overridden = resolve_prompt(default, "override", "CUSTOM ONLY")
    assert overridden == "CUSTOM ONLY"


def test_builtin_roles_configure_and_reset(tmp_path: Path) -> None:
    roles = role_dispatch(tmp_path, "role.list", {})["roles"]
    ids = {r["id"] for r in roles}
    assert {
        "architect",
        "design_reviewer",
        "developer",
        "code_reviewer",
        "tester",
        "general",
    } <= ids

    # append mode
    updated = role_dispatch(
        tmp_path,
        "role.configure",
        {"id": "developer", "promptMode": "append", "promptText": "禁止修改表结构"},
    )["role"]
    assert updated["promptMode"] == "append"
    assert "开发者" in updated["effectivePrompt"]
    assert "禁止修改表结构" in updated["effectivePrompt"]

    # override mode
    over = role_dispatch(
        tmp_path,
        "role.configure",
        {"id": "architect", "promptMode": "override", "promptText": "只输出接口契约"},
    )["role"]
    assert over["promptMode"] == "override"
    assert over["effectivePrompt"] == "只输出接口契约"

    # empty override/append rejected
    with pytest.raises(ValueError, match="不能为空"):
        role_dispatch(
            tmp_path,
            "role.configure",
            {"id": "developer", "promptMode": "override", "promptText": "   "},
        )
    with pytest.raises(ValueError, match="追加"):
        role_dispatch(
            tmp_path,
            "role.configure",
            {"id": "developer", "promptMode": "append", "promptText": ""},
        )

    # reset restores default
    reset = role_dispatch(tmp_path, "role.reset", {"id": "developer"})["role"]
    assert reset["promptMode"] == "default"
    assert "禁止修改表结构" not in reset["effectivePrompt"]

    # structured verdict suffix preserved for review roles even under override
    over_rev = role_dispatch(
        tmp_path,
        "role.configure",
        {
            "id": "code_reviewer",
            "promptMode": "override",
            "promptText": "自定义审查标准",
        },
    )["role"]
    exec_prompt = build_execution_prompt(over_rev)
    assert "自定义审查标准" in exec_prompt
    assert '"verdict"' in exec_prompt


def test_custom_role_crud_and_group_binding(tmp_path: Path) -> None:
    custom = role_dispatch(
        tmp_path,
        "role.createCustom",
        {
            "name": "安全审计员",
            "description": "检查越权与凭据泄漏",
            "accessMode": "read_only",
            "promptText": "只读扫描敏感信息和越权漏洞。",
            "structuredVerdict": True,
        },
    )["role"]
    assert custom["source"] == "custom"
    assert custom["id"].startswith("custom_")
    assert '"verdict"' in build_execution_prompt(custom)

    # legacy alias maps to code_reviewer
    assert resolve_role(tmp_path, "reviewer")["id"] == "code_reviewer"

    agent = agent_dispatch(
        tmp_path,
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
        tmp_path,
        "group.create",
        {
            "name": "Security Review",
            "members": [
                {
                    "displayName": "安全专家",
                    "role": custom["id"],
                    "agentId": agent["id"],
                }
            ],
        },
    )["group"]
    assert group["members"][0]["roleName"] == "安全审计员"
    assert group["members"][0]["roleSource"] == "custom"

    with pytest.raises(ValueError, match="正被"):
        role_dispatch(tmp_path, "role.removeCustom", {"id": custom["id"]})

    group_dispatch(tmp_path, "group.remove", {"id": group["id"]})
    assert (
        role_dispatch(tmp_path, "role.removeCustom", {"id": custom["id"]})["removed"]
        is True
    )


def test_per_group_member_prompt_override_does_not_mutate_global(
    tmp_path: Path,
) -> None:
    from relayd.chat import _member_role_spec

    agent = agent_dispatch(
        tmp_path,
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
        tmp_path,
        "group.create",
        {
            "name": "Scoped Prompt Group",
            "members": [
                {
                    "displayName": "开发",
                    "role": "developer",
                    "agentId": agent["id"],
                    "promptMode": "override",
                    "promptText": "仅在本群聊中生效的专属指令",
                }
            ],
        },
    )["group"]
    member = group["members"][0]
    assert member["promptMode"] == "override"
    assert _member_role_spec(tmp_path, member)["effectivePrompt"] == (
        "仅在本群聊中生效的专属指令"
    )
    # Global role stays untouched at default
    global_dev = resolve_role(tmp_path, "developer")
    assert global_dev["promptMode"] == "default"
    assert "仅在本群聊中生效的专属指令" not in global_dev["effectivePrompt"]
