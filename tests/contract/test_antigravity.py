import hashlib
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

import pytest

from contracts.generated.relay import RunContext
from scripts.antigravity.history import Proof, capability_matrix
from scripts.antigravity.probe import (
    Binding,
    Identity,
    Observation,
    Origin,
    Outcome,
    Probe,
    RunReplay,
    Support,
    bind,
)


@pytest.fixture
def identity() -> Identity:
    return Identity(
        account="fixture", version="1", connection="c1", session="s1", kind="dedicated"
    )


@pytest.fixture
def project(tmp_path: Path) -> Path:
    root = tmp_path / "test project"
    root.mkdir()
    return root.resolve()


def metadata(project: Path) -> dict[str, object]:
    return {"rootConversationId": "s1", "workspaceUris": [project.as_uri()]}


@pytest.fixture
def binding(identity: Identity, project: Path) -> Binding:
    return bind(
        identity,
        identity,
        project,
        metadata(project),
        scope_id="scope1",
        previous_revision=3,
        confirmed=True,
        writable=frozenset({"src/export.py"}),
    )


@pytest.fixture
def event(identity: Identity, project: Path, binding: Binding) -> Observation:
    run = RunContext.model_validate(
        {
            "schemaVersion": 1,
            "taskId": "task1",
            "runId": "run1",
            "role": "coder",
            "requirementId": "v1",
            "snapshotId": "B0",
            "controlEpoch": 2,
            "bindingRevision": 4,
            "scopeId": "scope1",
            "correlationId": "once1",
        }
    )
    return Observation(
        identity,
        binding,
        metadata(project),
        run,
        "tool",
        "coder.deliver",
        True,
        True,
        "A1",
        "A1",
        {"patch1": "src/export.py"},
    )


@pytest.fixture
def payload() -> dict[str, object]:
    return {
        "summary": "Handle empty exports",
        "changeIds": ["patch1"],
        "responses": [],
        "testIds": ["unit1"],
        "limitations": [],
    }


def simulated_support(binding: Binding) -> Probe:
    ok = Support.AVAILABLE
    return Probe(
        binding=binding,
        source=ok,
        resume=ok,
        submit=ok,
        delivery=ok,
        writes=ok,
        tests=ok,
    )


@pytest.fixture
def replay(binding: Binding, event: Observation) -> RunReplay:
    return RunReplay(binding, event.run, simulated_support(binding))


@pytest.mark.parametrize("kind", ["ordinary", "dedicated"])
def test_explicit_selection_and_capability_evidence(
    identity: Identity, project: Path, kind: str
) -> None:
    selected = identity.model_copy(update={"kind": kind})
    with pytest.raises(ValueError):
        bind(
            selected,
            selected,
            project,
            metadata(project),
            scope_id="grant",
            previous_revision=0,
            confirmed=False,
        )
    bound = bind(
        selected,
        selected,
        project,
        metadata(project),
        scope_id="grant",
        previous_revision=0,
        confirmed=True,
    )
    assert bound.revision == 1
    assert "writes:unknown" in Probe(binding=bound).blockers(bound)
    assert simulated_support(bound).blockers(replace(bound, revision=2)) == (
        "stale_binding",
    )


@pytest.mark.parametrize(
    "field", ["account", "version", "connection", "session", "kind"]
)
def test_changed_identity_invalidates_delivery(
    replay: RunReplay, event: Observation, payload: dict[str, object], field: str
) -> None:
    changed = event.identity.model_copy(update={field: "ordinary"})
    assert (
        replay.deliver(replace(event, identity=changed), payload).outcome
        == Outcome.STALE
    )


@pytest.mark.parametrize(
    "raw",
    [
        {},
        {"rootConversationId": "s1", "workspaceUris": "file:///other"},
        {"rootConversationId": "other", "workspaceUris": ["file:///other"]},
    ],
)
def test_malformed_metadata_is_not_a_binding(binding: Binding, raw: object) -> None:
    assert not binding.matches(binding.identity, raw)


def test_no_fallback_to_another_session_or_workspace(
    binding: Binding, project: Path
) -> None:
    good = metadata(project)
    for bad in [
        {**good, "rootConversationId": "other"},
        {**good, "workspaceUris": [project.parent.as_uri()]},
        {**good, "workspaceUris": [project.as_uri(), project.parent.as_uri()]},
    ]:
        assert not binding.matches(binding.identity, bad)


@pytest.mark.parametrize(
    "operation", ["source", "resume", "submit", "delivery", "writes", "tests"]
)
@pytest.mark.parametrize(
    "state", [Support.LIMITED, Support.UNKNOWN, Support.UNAVAILABLE]
)
def test_each_capability_is_required(
    binding: Binding,
    event: Observation,
    operation: str,
    state: Support,
    payload: dict[str, object],
) -> None:
    probe = simulated_support(binding).model_copy(update={operation: state})
    assert probe.blockers(binding) == (f"{operation}:{state}",)
    replay = RunReplay(binding, event.run, probe)
    assert not replay.permits_write(
        replace(event, action="write", terminal=False), "src/export.py"
    )
    assert replay.deliver(event, payload).outcome == Outcome.BLOCKED


@pytest.mark.parametrize("origin", ["tool", "final"])
def test_one_explicit_delivery_per_run(
    replay: RunReplay, event: Observation, payload: dict[str, object], origin: Origin
) -> None:
    message = replace(event, origin=origin)
    accepted = replay.deliver(message, payload)
    assert accepted.outcome == Outcome.ACCEPTED
    assert accepted.record is not None
    assert accepted.record.runId == event.run.runId
    assert accepted.record.snapshotId.root == "A1"
    assert event.run.snapshotId.root == "B0"
    assert accepted.record.result.model_dump() == payload
    assert replay.deliver(event, payload).outcome == Outcome.DUPLICATE
    assert not replay.permits_write(
        replace(event, action="write", terminal=False), "src/export.py"
    )


@pytest.mark.parametrize("origin", ["user", "system", "echo", "file", "log"])
def test_passive_sources_cannot_deliver(
    replay: RunReplay, event: Observation, payload: dict[str, object], origin: Origin
) -> None:
    assert (
        replay.deliver(replace(event, origin=origin), payload).outcome
        == Outcome.IGNORED
    )
    assert replay.accepted is None


def test_unstructured_final_needs_confirmation(
    replay: RunReplay, event: Observation
) -> None:
    assert (
        replay.deliver(replace(event, origin="final", action="reply"), "done").outcome
        == Outcome.CONFIRM
    )
    assert (
        replay.deliver(replace(event, action="save"), "done").outcome == Outcome.IGNORED
    )


@pytest.mark.parametrize(
    "field,value",
    [
        ("taskId", "other"),
        ("runId", "r2"),
        ("scopeId", "other"),
        ("requirementId", "v2"),
        ("snapshotId", "A2"),
        ("controlEpoch", 3),
        ("bindingRevision", 5),
        ("correlationId", "expired"),
        ("role", "reviewer"),
    ],
)
def test_all_run_keys_are_bound(
    replay: RunReplay,
    event: Observation,
    payload: dict[str, object],
    field: str,
    value: object,
) -> None:
    other = RunContext.model_validate({**event.run.model_dump(), field: value})
    assert replay.deliver(replace(event, run=other), payload).outcome == Outcome.STALE


def test_pending_tools_snapshot_drift_and_freeze(
    replay: RunReplay, event: Observation, payload: dict[str, object]
) -> None:
    for pending in (replace(event, tools_idle=False), replace(event, terminal=False)):
        assert replay.deliver(pending, payload).outcome == Outcome.WAITING
    assert (
        replay.deliver(replace(event, current_snapshot="A2"), payload).outcome
        == Outcome.STALE
    )
    assert (
        replay.deliver(
            replace(event, current_snapshot="B0", candidate_snapshot="B0"), payload
        ).outcome
        == Outcome.STALE
    )
    replay.freeze()
    assert replay.deliver(event, payload).outcome == Outcome.BLOCKED
    assert not replay.permits_write(
        replace(event, terminal=False, action="write"), "src/export.py"
    )


@pytest.mark.parametrize(
    "patch",
    [
        {"taskId": "injected"},
        {"nextAgent": "other"},
        {"changeIds": []},
        {"changeIds": ["unknown"]},
        {"changeIds": ["patch1", "patch1"]},
        {
            "responses": [
                {"id": "f1", "state": "resolved", "explanation": "done", "evidence": []}
            ]
        },
    ],
)
def test_model_may_only_supply_valid_business_fields(
    replay: RunReplay,
    event: Observation,
    payload: dict[str, object],
    patch: dict[str, object],
) -> None:
    assert replay.deliver(event, {**payload, **patch}).outcome == Outcome.INVALID
    assert replay.accepted is None


def test_write_scope_at_dispatch_and_delivery(
    replay: RunReplay, event: Observation, project: Path, payload: dict[str, object]
) -> None:
    write = replace(event, terminal=False, action="write")
    assert replay.permits_write(write, "src/export.py")
    assert not replay.permits_write(write, "src/other.py")
    assert (
        replay.deliver(
            replace(event, changes={"patch1": "src/other.py"}), payload
        ).outcome
        == Outcome.BLOCKED
    )
    (project / "src").symlink_to(project.parent, target_is_directory=True)
    assert not replay.permits_write(write, "src/export.py")
    assert replay.deliver(event, payload).outcome == Outcome.BLOCKED


@pytest.mark.parametrize("path", ["../outside", "/outside", ".git/config", ".", ""])
def test_unsafe_grant_cannot_expand_write_scope(
    binding: Binding, event: Observation, path: str
) -> None:
    grant = replace(binding, writable=frozenset({path}))
    replay = RunReplay(grant, event.run, simulated_support(grant))
    assert not replay.permits_write(
        replace(event, current_binding=grant, action="write", terminal=False), path
    )


@pytest.fixture
def proof() -> Proof:
    return Proof(
        session_sha256="a" * 64,
        prior_steps=2,
        history_before=2,
        reply_index=5,
        same_session=True,
        source_exact=True,
        report_exact=True,
        original="Preserve the header",
        trigger="Please review",
        codex_input="<request>\nPreserve the header\n</request>\nfixture-code\nreceipt1",
        code="fixture-code",
        snapshot=hashlib.sha256(b"fixture-code").hexdigest(),
        review="receipt1: reviewed",
        reply="receipt1: reviewed",
        receipt="receipt1",
    )


def test_history_is_not_authority(proof: Proof) -> None:
    matrix = capability_matrix(proof)
    assert set(matrix["ordinary"].values()) == {Support.UNKNOWN}
    assert matrix["dedicated"]["publish"] == Support.LIMITED
    for row in matrix.values():
        assert row["explicitDelivery"] == row["restrictWrites"] == Support.UNKNOWN


@pytest.mark.parametrize(
    "patch",
    [
        {"same_session": False},
        {"reply_index": 1},
        {"history_before": 1},
        {"reply": "changed"},
        {"code": "changed"},
        {"original": "changed"},
        {"receipt": "changed"},
        {"trigger": "Preserve the header"},
    ],
)
def test_inconsistent_proof_fails(proof: Proof, patch: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        capability_matrix(proof.model_copy(update=patch))


def test_replaced_project_directory_invalidates_binding(
    project: Path, binding: Binding
) -> None:
    project.rename(project.with_name("old project"))
    project.mkdir()
    assert not binding.matches(binding.identity, metadata(project))


@pytest.mark.parametrize(
    "field,value", [("bindingRevision", 3), ("role", "reviewer"), ("scopeId", "other")]
)
def test_run_must_match_original_grant(
    binding: Binding, event: Observation, field: str, value: object
) -> None:
    invalid = RunContext.model_validate({**event.run.model_dump(), field: value})
    with pytest.raises(ValueError):
        RunReplay(binding, invalid, simulated_support(binding))


def test_hard_link_does_not_grant_write_access(
    replay: RunReplay, event: Observation, project: Path
) -> None:
    (project / "src").mkdir()
    external = project.parent / "external"
    external.write_text("fixture")
    (project / "src/export.py").hardlink_to(external)
    assert not replay.permits_write(
        replace(event, terminal=False, action="write"), "src/export.py"
    )


@pytest.mark.parametrize("valid", [True, False])
def test_cli_never_prints_evidence(tmp_path: Path, proof: Proof, valid: bool) -> None:
    source = tmp_path / "proof.json"
    source.write_text(
        proof.model_dump_json() if valid else '{"original":"fixture-code"}'
    )
    result = subprocess.run(
        [sys.executable, "-m", "scripts.antigravity", str(source)],
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode == (0 if valid else 2)
    assert "fixture-code" not in result.stdout + result.stderr
    assert ("historical replay" in result.stdout) == valid


def test_grant_replacement_revokes_prior_run(
    replay: RunReplay, binding: Binding, event: Observation, payload: dict[str, object]
) -> None:
    rebound = replace(event, current_binding=replace(binding, revision=5))
    assert not replay.permits_write(
        replace(rebound, action="write", terminal=False), "src/export.py"
    )
    assert replay.deliver(rebound, payload).outcome == Outcome.STALE


@pytest.mark.parametrize("kind", ["ordinary", "dedicated"])
def test_session_type_alone_never_allows_repairs(
    binding: Binding, event: Observation, kind: str, payload: dict[str, object]
) -> None:
    identity = binding.identity.model_copy(update={"kind": kind})
    grant = replace(binding, identity=identity)
    message = replace(event, identity=identity, current_binding=grant)
    write = replace(message, action="write", terminal=False)
    observed = Probe(binding=grant, source=Support.AVAILABLE, submit=Support.AVAILABLE)
    partial = RunReplay(grant, event.run, observed)
    assert not partial.permits_write(write, "src/export.py")
    assert partial.deliver(message, payload).outcome == Outcome.BLOCKED
    simulated = RunReplay(grant, event.run, simulated_support(grant))
    assert simulated.permits_write(write, "src/export.py")
    assert simulated.deliver(message, payload).outcome == Outcome.ACCEPTED
