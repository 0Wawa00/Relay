"""Local preview transport over a private, inherited pair of pipes."""

import json
import sqlite3
import sys
from pathlib import Path
from typing import Any

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from relayd.agents import agent_dispatch
from relayd.chat import chat_dispatch
from relayd.groups import group_dispatch
from relayd.roles import role_dispatch
from relayd.workspace import workspace


def dispatch(data: Path, method: str, params: dict[str, Any]) -> dict[str, Any]:
    if method == "system.status":
        return {"python": sys.version.split()[0], "mode": "local"}
    if method.startswith("agent."):
        return agent_dispatch(data, method, params)
    if method.startswith("role."):
        return role_dispatch(data, method, params)
    if method.startswith("group."):
        return group_dispatch(data, method, params)
    if method.startswith("chat."):
        return chat_dispatch(data, method, params)
    return workspace(data, method, params)


def serve(data: Path) -> None:
    for line in sys.stdin:
        request_id = None
        try:
            request = json.loads(line)
            request_id = request["id"]
            result = dispatch(data, request["method"], request["params"])
            response = {"id": request_id, "result": result}
        except ValueError as exc:
            response = {"id": request_id, "error": str(exc)}
        except (KeyError, TypeError, OSError, IndexError, sqlite3.Error):
            response = {"id": request_id, "error": "后台处理失败，请检查本地存储并重试"}
        print(
            json.dumps({"jsonrpc": "2.0", **response}, ensure_ascii=False), flush=True
        )


if __name__ == "__main__":
    serve(Path(sys.argv[1]))
