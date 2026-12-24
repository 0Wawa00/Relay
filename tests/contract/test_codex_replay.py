import json
from dataclasses import replace
from typing import Any

import pytest

from scripts.codex_replay import QueueReceipt, Review

REVIEW = Review("main", "fresh", "start", True, True)
REPORT = {
    "verdict": "pass",
    "coverage": {"AC1": "met"},
    "rechecks": [{"id": "F1", "state": "resolved", "evidence": ["test1"]}],
    "findings": [],
    "unverified": [],
    "suggestions": [],
}


def parse(review: Review = REVIEW, **changes: Any) -> str:
    args: dict[str, Any] = {
        "returned_thread": "fresh",
        "entered": ["actual"],
        "exited": "actual",
        "completed": "actual",
        "criteria": {"AC1"},
        "previous": {"F1"},
        "report": json.dumps(REPORT),
    }
    return review.parse(**(args | changes)).verdict


def test_echo_cannot_substitute_for_a_review() -> None:
    sent = QueueReceipt("main", "stable", "report")
    assert sent.observe("main", "stable", None) == "queued"
    assert sent.observe("other", "stable", "report") == "unrelated"
    assert sent.observe("main", "other", "report") == "unrelated"
    assert sent.observe("main", "stable", "summary") == "mismatch"
    assert sent.observe("main", "stable", "report") == "confirmed"
    assert parse() == "pass"


@pytest.mark.parametrize(
    "review",
    [
        replace(REVIEW, main_thread="fresh"),
        replace(REVIEW, history_size=1),
        replace(REVIEW, memory_enabled=True),
        replace(REVIEW, approval_enabled=True),
        replace(REVIEW, read_only=False),
        replace(REVIEW, isolated_materials=False),
    ],
)
def test_reject_unverified_thread(review: Review) -> None:
    with pytest.raises(ValueError):
        parse(review)


@pytest.mark.parametrize(
    "changes",
    [
        {"returned_thread": "main"},
        {"entered": []},
        {"entered": ["actual", "other"]},
        {"exited": "other"},
        {"completed": "start"},
        {"report": "looks good"},
        {"criteria": {"AC1", "AC2"}},
        {"previous": {"F2"}},
        {"report": json.dumps({**REPORT, "unverified": ["missing"]})},
        {"report": json.dumps({**REPORT, "coverage": {"AC1": "failed"}})},
        {
            "report": json.dumps(
                {
                    **REPORT,
                    "rechecks": [{"id": "F1", "state": "resolved", "evidence": []}],
                }
            )
        },
    ],
)
def test_hold_ambiguous_or_incomplete_report(changes: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        parse(**changes)
