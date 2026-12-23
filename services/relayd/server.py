"""Local preview transport over a private, inherited pair of pipes."""

import json
import sys
from pathlib import Path
from typing import Any


def dispatch(data: Path, method: str, params: dict[str, Any]) -> dict[str, Any]:
    if method == "system.status":
        return {"python": sys.version.split()[0], "mode": "local"}
    raise ValueError("不支持的操作")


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
        except (KeyError, TypeError, OSError):
            response = {"id": request_id, "error": "后台处理失败，请检查本地存储并重试"}
        print(
            json.dumps({"jsonrpc": "2.0", **response}, ensure_ascii=False), flush=True
        )


if __name__ == "__main__":
    serve(Path(sys.argv[1]))
