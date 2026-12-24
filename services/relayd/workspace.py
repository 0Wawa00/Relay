"""A local copy workspace. Each version is immutable and independent of its source."""

import difflib
import hashlib
import json
import sqlite3
import uuid
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .checks import inspect_copy, normalize_copy

Data = dict[str, Any]


def text(value: object, limit: int = 4000) -> str:
    if not isinstance(value, str) or not value.strip() or "\x00" in value:
        raise ValueError("请填写有效内容")
    if len(value.encode("utf-8")) > limit:
        raise ValueError(f"内容超过 {limit} 字节")
    return value


def event(task: Data, actor: str, message: str) -> None:
    task["events"].append(
        {
            "actor": actor,
            "message": message,
            "at": datetime.now(UTC).isoformat(),
            "version": len(task["versions"]),
        }
    )


def version(task: Data, source: str, actor: str) -> None:
    source = text(source, 65536)
    versions = task["versions"]
    if versions and source == versions[-1]["source"]:
        raise ValueError("内容没有变化，请修改后再提交")
    if len(versions) >= 30:
        raise ValueError("已达 30 个版本，请另建任务")
    versions.append(
        {
            "source": source,
            "digest": hashlib.sha256(source.encode()).hexdigest(),
            "findings": inspect_copy(task["name"], source),
        }
    )
    for issue in task.get("issues", []):
        issue["evidence"] = ""
    event(task, actor, f"已保存 {task['name']} · A{len(versions)}")
    issues = versions[-1]["findings"]
    count = sum(1 for item in issues if item["blocking"])
    task["state"] = "blocked" if count or task.get("issues") else "pending"
    event(
        task, "review", f"本地检查完成 · {count} 项阻塞，{len(issues) - count} 条建议"
    )


def create(params: Data) -> Data:
    mode = params["mode"]
    if mode not in ("repair_review", "review_once"):
        raise ValueError("不支持的任务模式")
    task: Data = {
        "id": uuid.uuid4().hex,
        "revision": 1,
        "title": text(params["title"], 240),
        "name": text(params["name"], 255),
        "mode": mode,
        "requirement": text(params["requirement"]),
        "events": [],
        "issues": [],
        "versions": [],
    }
    source = text(params["source"], 65536)
    event(task, "user", task["requirement"])
    version(task, source, "source")
    if mode == "repair_review":
        fixed = normalize_copy(task["name"], source)
        if fixed != source:
            version(task, fixed, "format")
    return task


def update(task: Data, p: Data) -> None:
    if p["revision"] != task["revision"]:
        raise ValueError("任务已更新，请刷新后重试")
    if task["state"] in ("accepted", "cancelled"):
        raise ValueError("任务已结束")
    action = p["action"]
    if task["state"] == "paused" and action not in ("resume", "cancel"):
        raise ValueError("请先恢复任务")
    if action == "pause":
        task["previousState"] = task["state"]
        task["state"] = "paused"
        event(task, "user", "已暂停本地任务")
    elif action == "resume" and task["state"] == "paused":
        task["state"] = task.pop("previousState")
        event(task, "user", "已恢复本地任务")
    elif action == "issue" and task["mode"] == "repair_review":
        issues = task.setdefault("issues", [])
        number = len(issues) + 1
        message = text(p["message"])
        issues.append(
            {
                "id": number,
                "message": message,
                "version": len(task["versions"]),
                "evidence": "",
            }
        )
        if task["state"] != "returned":
            task["state"] = "blocked"
        event(task, "issue", f"F{number} · {message}")
    elif action == "resolve":
        issue = next(
            (i for i in task.get("issues", []) if i["id"] == p["issueId"]), None
        )
        if (
            not issue
            or issue["evidence"]
            or issue["version"] >= len(task["versions"])
            or p["digest"] != task["versions"][-1]["digest"]
        ):
            raise ValueError("请在新版本上逐项复核")
        issue["evidence"] = text(p["message"])
        event(task, "resolve", f"F{issue['id']} · {issue['evidence']}")
        if (
            task["state"] == "blocked"
            and all(i["evidence"] for i in task["issues"])
            and not any(f["blocking"] for f in task["versions"][-1]["findings"])
        ):
            task["state"] = "pending"
    elif action == "comment":
        event(task, "note", text(p["message"]))
    elif action == "cancel":
        task["state"] = "cancelled"
        event(task, "user", "已终止任务")
    elif action == "accept":
        if task["state"] != "pending" or p["digest"] != task["versions"][-1]["digest"]:
            raise ValueError("有未解决的阻塞或版本已变化")
        task["state"] = "accepted"
        event(task, "user", "已确认当前版本")
    elif action == "return" and task["mode"] == "repair_review":
        task["state"] = "returned"
        event(task, "return", text(p["message"]))
    elif action == "submit" and task["mode"] == "repair_review":
        version(task, p["source"], "user")
    else:
        raise ValueError("当前任务不支持此操作")
    task["revision"] += 1


def view(task: Data, index: int = -1) -> Data:
    versions = task["versions"]
    current = versions[index]
    baseline = versions[0]["source"]
    diff = list(
        difflib.unified_diff(
            baseline.splitlines(keepends=True),
            current["source"].splitlines(keepends=True),
            fromfile="A1",
            tofile="current",
        )
    )
    return {
        **task,
        "versions": [v["digest"] for v in versions],
        "current": current,
        "diff": [
            line.removesuffix("\n") if line.endswith("\n") else line + " ⏎缺失"
            for line in diff
        ],
    }


def workspace(data: Path, method: str, p: Data) -> Data:
    data.mkdir(parents=True, exist_ok=True, mode=0o700)
    with closing(sqlite3.connect(data / "workspace.sqlite3")) as db, db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, body TEXT NOT NULL, modified INTEGER NOT NULL)"
        )
        db.execute(
            "CREATE TABLE IF NOT EXISTS commands (id TEXT PRIMARY KEY, digest TEXT NOT NULL, task TEXT NOT NULL)"
        )
        db.execute("BEGIN IMMEDIATE")
        if method == "local.list":
            rows = db.execute(
                """SELECT id,json_extract(body,'$.title'),json_extract(body,'$.state'),json_extract(body,'$.name') FROM tasks ORDER BY modified DESC"""
            )
            return {
                "tasks": [
                    {"id": k, "title": t, "state": s, "name": n} for k, t, s, n in rows
                ]
            }
        if method == "local.get":
            return view(load(db, p["id"]), p.get("index", -1))
        if method == "local.remove":
            task = load(db, p["id"])
            if task["revision"] != p["revision"]:
                raise ValueError("任务已变化，请刷新")
            db.execute("DELETE FROM tasks WHERE id=?", (p["id"],))
            db.execute("DELETE FROM commands WHERE task=?", (p["id"],))
            return {"removed": True}
        if method not in ("local.create", "local.update"):
            raise ValueError("不支持的操作")
        command = text(p["commandId"], 128)
        digest = hashlib.sha256(
            json.dumps([method, p], sort_keys=True).encode()
        ).hexdigest()
        prior = db.execute(
            "SELECT digest,task FROM commands WHERE id=?", (command,)
        ).fetchone()
        if prior:
            if digest != prior[0]:
                raise ValueError("命令标识重复")
            return view(load(db, prior[1]))
        if method == "local.create":
            task = create(p)
        else:
            task = load(db, p["id"])
            update(task, p)
        db.execute(
            "INSERT OR REPLACE INTO tasks VALUES (?,?,(SELECT coalesce(max(modified),0)+1 FROM tasks))",
            (task["id"], json.dumps(task, ensure_ascii=False)),
        )
        db.execute("INSERT INTO commands VALUES (?,?,?)", (command, digest, task["id"]))
        return view(task)


def load(db: sqlite3.Connection, key: str) -> Data:
    row = db.execute("SELECT body FROM tasks WHERE id=?", (key,)).fetchone()
    if not row:
        raise ValueError("找不到任务")
    task: Data = json.loads(row[0])
    task.setdefault("issues", [])
    return task
