"""Offline checks for normalized Codex observations. Never opens a host connection."""

from dataclasses import dataclass

from contracts.generated.relay import ReviewResult


@dataclass(frozen=True)
class QueueReceipt:
    thread: str
    message: str
    body: str

    def observe(self, thread: str, message: str, echoed: str | None) -> str:
        if (thread, message) != (self.thread, self.message):
            return "unrelated"
        if echoed is None:
            return "queued"
        return "confirmed" if echoed == self.body else "mismatch"


@dataclass(frozen=True)
class Review:
    main_thread: str
    thread: str
    request: str
    read_only: bool
    isolated_materials: bool
    history_size: int = 0
    memory_enabled: bool = False
    approval_enabled: bool = False

    def parse(
        self,
        *,
        returned_thread: str,
        entered: list[str],
        exited: str,
        completed: str,
        report: str,
        criteria: set[str],
        previous: set[str],
    ) -> ReviewResult:
        # The request ID is not necessarily the actual turn observed in review mode.
        if (
            not self.request
            or not self.thread
            or self.main_thread == self.thread
            or self.thread != returned_thread
            or self.history_size != 0
            or self.memory_enabled
            or self.approval_enabled
            or not self.read_only
            or not self.isolated_materials
        ):
            raise ValueError("unverified review isolation")
        if not completed or entered != [completed] or exited != completed:
            raise ValueError("ambiguous review activity")
        result = ReviewResult.model_validate_json(report)
        ids = [item.id.root for item in result.rechecks]
        if (
            not criteria
            or set(result.coverage) != criteria
            or any(item.criterion.root not in criteria for item in result.findings)
            or set(ids) != previous
            or len(ids) != len(previous)
        ):
            raise ValueError("incomplete review coverage")
        if result.verdict == "pass" and (
            result.findings
            or result.unverified
            or any(v != "met" for v in result.coverage.values())
            or any(
                item.state != "resolved" or not item.evidence
                for item in result.rechecks
            )
        ):
            raise ValueError("unsupported pass")
        return result
