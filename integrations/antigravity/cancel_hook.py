"""Scoped Antigravity Hook that terminates only cancelled Relay turns.

Usage (configured in the Antigravity project hook):
    python3 cancel_hook.py /path/to/relay-user-data/antigravity_cancel.json

Reads the hook event JSON from stdin. Always fails open to `{}` for unrelated
conversations, missing files, or malformed input so normal development is unaffected.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


def evaluate_hook(registry_path: Path, event: object) -> dict[str, object]:
    if not isinstance(event, dict) or not registry_path.is_file():
        return {}
    conversation_id = str(event.get("conversationId", "")).strip().lower()
    if not conversation_id:
        return {}
    try:
        registry = json.loads(registry_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(registry, dict):
        return {}
    cancelled = registry.get("cancelled")
    if not isinstance(cancelled, dict):
        return {}
    entry = None
    for key, val in cancelled.items():
        if str(key).strip().lower() == conversation_id and isinstance(val, dict):
            entry = val
            break
    if entry is None:
        return {}
    prompt_guard = str(entry.get("prompt", "")).strip()
    if prompt_guard:
        last_input = str(event.get("lastUserInput", "")).strip()
        if last_input and last_input != prompt_guard:
            return {}
    reason = str(entry.get("reason", "Relay 已终止本轮任务")).strip()
    return {
        "terminationBehavior": "terminate",
        "injectSteps": [{"errorMessage": {"userMessage": reason}}],
    }


def main() -> None:
    if len(sys.argv) < 2:
        print("{}")
        return
    try:
        event = json.load(sys.stdin)
    except json.JSONDecodeError:
        print("{}")
        return
    result = evaluate_hook(Path(sys.argv[1]), event)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
