from pathlib import Path

import pytest
from relayd.checks import inspect_copy, normalize_copy
from relayd.workspace import Data, workspace

INPUT = {
    "title": "Header",
    "name": "file.json",
    "requirement": "Preserve the header",
    "mode": "repair_review",
    "source": '{"key":1}  ',
    "commandId": "create",
}


def change(task: Data, action: str, **kwargs: object) -> Data:
    return {
        "id": task["id"],
        "commandId": action + str(task["revision"]),
        "action": action,
        "revision": task["revision"],
        **kwargs,
    }


def test_persistence_and_idempotent_creation(tmp_path: Path) -> None:
    first = workspace(tmp_path, "local.create", INPUT)
    assert workspace(tmp_path, "local.create", INPUT) == first
    assert len(workspace(tmp_path, "local.list", {})["tasks"]) == 1
    assert first["current"]["source"] == '{"key":1}\n'
    assert len(first["versions"]) == 2
    assert (
        workspace(tmp_path, "local.get", {"id": first["id"], "index": 0})["current"][
            "source"
        ]
        == INPUT["source"]
    )
    with pytest.raises(ValueError):
        workspace(tmp_path, "local.create", {**INPUT, "title": "changed"})


def test_return_revision_and_acceptance(tmp_path: Path) -> None:
    task = workspace(tmp_path, "local.create", INPUT)
    stale = change(task, "accept", digest=task["versions"][-1])
    task = workspace(
        tmp_path, "local.update", change(task, "return", message="Please revise")
    )
    with pytest.raises(ValueError):
        workspace(tmp_path, "local.update", stale)
    task = workspace(
        tmp_path, "local.update", change(task, "submit", source='{"new":1}\n')
    )
    with pytest.raises(ValueError):
        workspace(
            tmp_path, "local.update", change(task, "accept", digest=stale["digest"])
        )
    task = workspace(
        tmp_path, "local.update", change(task, "accept", digest=task["versions"][-1])
    )
    assert task["state"] == "accepted"
    with pytest.raises(ValueError):
        workspace(tmp_path, "local.update", change(task, "cancel"))


def test_review_never_modifies_input(tmp_path: Path) -> None:
    task = workspace(tmp_path, "local.create", {**INPUT, "mode": "review_once"})
    assert task["current"]["source"] == INPUT["source"]
    assert len(task["versions"]) == 1
    with pytest.raises(ValueError):
        workspace(tmp_path, "local.update", change(task, "submit", source="{}"))


@pytest.mark.parametrize(
    "name,source",
    [
        ("a.py", "if True:"),
        ("a.json", '{"a":1,"a":2}'),
        ("a.json", "NaN"),
        ("a.txt", "<<<<<<< current"),
    ],
)
def test_blockers_prevent_acceptance(tmp_path: Path, name: str, source: str) -> None:
    task = workspace(
        tmp_path, "local.create", {**INPUT, "name": name, "source": source}
    )
    assert task["state"] == "blocked"
    with pytest.raises(ValueError):
        workspace(
            tmp_path,
            "local.update",
            change(task, "accept", digest=task["versions"][-1]),
        )


def test_no_execution_and_preserve_significant_whitespace(tmp_path: Path) -> None:
    target = tmp_path / "unexpected"
    assert inspect_copy("a.py", f"open('{target}','w')\n") == []
    assert not target.exists()
    assert normalize_copy("a.md", "line  \r\n") == "line  \r\n"
