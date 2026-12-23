"""Replay trusted Sidecar observations separately from untrusted model output."""

from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from contracts.generated.relay import CoderResultRecord, RunContext


class Identity(BaseModel):
    """Values sampled outside the model, refreshed on every connection."""

    model_config = ConfigDict(
        frozen=True,
        strict=True,
        str_min_length=1,
        extra="forbid",
    )
    account: str
    version: str
    connection: str
    session: str
    kind: Literal["ordinary", "dedicated"]


class Metadata(BaseModel):
    """Only the two fields used from conversationMetadata.metadata."""

    model_config = ConfigDict(strict=True, str_min_length=1)
    rootConversationId: str
    workspaceUris: list[str] = Field(min_length=1)


@dataclass(frozen=True)
class Binding:
    identity: Identity
    project: Path
    directory_id: tuple[int, int]
    revision: int
    scope_id: str
    writable: frozenset[str]

    def matches(self, current: Identity, metadata: object) -> bool:
        try:
            observed = Metadata.model_validate(metadata)
            stat = self.project.stat()
            return (
                current == self.identity
                and self.directory_id == (stat.st_dev, stat.st_ino)
                and observed.rootConversationId == self.identity.session
                and self.project.is_dir()
                and self.project.resolve(strict=True) == self.project
                and observed.workspaceUris == [self.project.as_uri()]
            )
        except (OSError, RuntimeError, ValidationError):
            return False


def bind(
    selected: Identity,
    current: Identity,
    project: Path,
    metadata: object,
    *,
    scope_id: str,
    previous_revision: int,
    confirmed: bool,
    writable: frozenset[str] = frozenset(),
) -> Binding:
    """Require an explicit selection even when the Sidecar created this session."""
    if confirmed is not True or not scope_id.strip() or previous_revision < 0:
        raise ValueError("missing or invalid project grant")
    if not project.is_absolute():
        raise ValueError("expected an absolute project path")
    root = project.resolve(strict=True)
    stat = root.stat()
    binding = Binding(
        selected,
        root,
        (stat.st_dev, stat.st_ino),
        previous_revision + 1,
        scope_id,
        writable,
    )
    if not binding.matches(current, metadata):
        raise ValueError("session or workspace mismatch")
    return binding


class Support(StrEnum):
    AVAILABLE = "available"
    LIMITED = "limited"
    UNAVAILABLE = "unavailable"
    UNKNOWN = "unknown"


class Probe(BaseModel, frozen=True, extra="forbid"):
    """Each result belongs to exactly one binding and one evidence collection."""

    binding: Binding
    source: Support = Support.UNKNOWN
    resume: Support = Support.UNKNOWN
    submit: Support = Support.UNKNOWN
    delivery: Support = Support.UNKNOWN
    writes: Support = Support.UNKNOWN
    tests: Support = Support.UNKNOWN

    def blockers(self, current: Binding) -> tuple[str, ...]:
        if current != self.binding:
            return ("stale_binding",)
        return tuple(
            f"{key}:{status}"
            for key, status in (
                ("source", self.source),
                ("resume", self.resume),
                ("submit", self.submit),
                ("delivery", self.delivery),
                ("writes", self.writes),
                ("tests", self.tests),
            )
            if status is not Support.AVAILABLE
        )


Origin = Literal["tool", "final", "user", "system", "echo", "file", "log"]


@dataclass(frozen=True)
class Observation:
    """Host-side facts. Never populate these from the delivery payload."""

    identity: Identity
    current_binding: Binding
    metadata: object
    run: RunContext
    origin: Origin
    action: str
    terminal: bool
    tools_idle: bool
    candidate_snapshot: str
    current_snapshot: str
    changes: dict[str, str]  # Observed change ID to workspace-relative file.


class Outcome(StrEnum):
    IGNORED = "ignored"
    STALE = "stale"
    BLOCKED = "blocked"
    WAITING = "waiting"
    CONFIRM = "needs_confirmation"
    INVALID = "invalid"
    DUPLICATE = "duplicate"
    ACCEPTED = "accepted"


@dataclass(frozen=True)
class Decision:
    outcome: Outcome
    record: CoderResultRecord | None = None


class RunReplay:
    """One simulated coder execution. No persistence or scheduling side effects."""

    def __init__(self, binding: Binding, run: RunContext, probe: Probe):
        if (
            run.role.root != "coder"
            or run.bindingRevision.root != binding.revision
            or run.scopeId.root != binding.scope_id
        ):
            raise ValueError("run does not match coder grant")
        self.binding = binding
        self.run = run.model_copy(deep=True)
        self.probe = probe
        self.frozen = False
        self.accepted: CoderResultRecord | None = None

    def freeze(self) -> None:
        self.frozen = True

    def _current(self, event: Observation) -> bool:
        return (
            event.current_binding == self.binding
            and event.run == self.run
            and self.binding.matches(event.identity, event.metadata)
        )

    def _blocked(self) -> bool:
        return self.frozen or bool(self.probe.blockers(self.binding))

    def permits_write(self, event: Observation, relative: str) -> bool:
        """Simulate a project-only write check. This cannot sandbox a real host."""
        return (
            event.origin == "tool"
            and event.action == "write"
            and event.terminal is False
            and self._current(event)
            and not self._blocked()
            and self.accepted is None
            and self._in_scope(relative)
        )

    def _in_scope(self, relative: str) -> bool:
        if relative not in self.binding.writable:
            return False
        target = Path(relative)
        if (
            not target.parts
            or target.is_absolute()
            or ".." in target.parts
            or any(part.casefold() == ".git" for part in target.parts)
        ):
            return False
        candidate = self.binding.project / target
        try:
            if candidate.resolve() != candidate:
                return False
            if not candidate.exists():
                return not candidate.is_symlink()
            return candidate.is_file() and candidate.stat().st_nlink == 1
        except (OSError, RuntimeError, ValueError):
            return False

    def deliver(self, event: Observation, payload: object) -> Decision:
        if event.origin not in ("tool", "final"):
            return Decision(Outcome.IGNORED)
        if event.origin == "tool" and event.action != "coder.deliver":
            return Decision(Outcome.IGNORED)
        if not self._current(event):
            return Decision(Outcome.STALE)
        if self.accepted is not None:
            return Decision(Outcome.DUPLICATE)
        if self._blocked():
            return Decision(Outcome.BLOCKED)
        if event.terminal is not True or event.tools_idle is not True:
            return Decision(Outcome.WAITING)
        if event.origin == "final" and event.action != "coder.deliver":
            return Decision(Outcome.CONFIRM)
        if (
            event.candidate_snapshot != event.current_snapshot
            or event.candidate_snapshot == self.run.snapshotId.root
        ):
            return Decision(Outcome.STALE)
        try:
            record = CoderResultRecord.model_validate(
                {
                    **self.run.model_dump(exclude={"scopeId", "role", "snapshotId"}),
                    "kind": "coder.deliver",
                    "snapshotId": event.candidate_snapshot,
                    "result": payload,
                }
            )
        except ValidationError:
            return Decision(Outcome.INVALID)
        changes = [item.root for item in record.result.changeIds]
        if (
            not changes
            or len(changes) != len(set(changes))
            or set(changes) != event.changes.keys()
        ):
            return Decision(Outcome.INVALID)
        if not all(self._in_scope(path) for path in event.changes.values()):
            return Decision(Outcome.BLOCKED)
        self.accepted = record
        return Decision(Outcome.ACCEPTED, record)
