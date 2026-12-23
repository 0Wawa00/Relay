"""Verify internal consistency of a sanitized POC-02 export, not its provenance."""

import hashlib
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

from .probe import Support


class Proof(BaseModel):
    model_config = ConfigDict(strict=True, str_min_length=1)

    session_sha256: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    prior_steps: Annotated[int, Field(gt=0)]
    history_before: int
    reply_index: int
    same_session: bool
    source_exact: bool
    report_exact: bool
    original: str
    trigger: str
    codex_input: str
    code: str
    snapshot: str
    review: str
    reply: str
    receipt: str

    def verify(self) -> None:
        if (
            not self.same_session
            or self.prior_steps != self.history_before
            or self.reply_index <= self.prior_steps
        ):
            raise ValueError("session continuity")
        request = f"<request>\n{self.original}\n</request>"
        if (
            not self.source_exact
            or request not in self.codex_input
            or self.trigger in self.codex_input
        ):
            raise ValueError("source isolation")
        if (
            hashlib.sha256(self.code.encode()).hexdigest() != self.snapshot
            or self.code not in self.codex_input
        ):
            raise ValueError("snapshot mismatch")
        if (
            not self.report_exact
            or self.review != self.reply
            or self.receipt not in self.review
            or self.receipt not in self.codex_input
        ):
            raise ValueError("report mismatch")


def capability_matrix(proof: Proof) -> dict[str, dict[str, Support]]:
    """A report echo is evidence of routing, never of explicit coder delivery."""
    proof.verify()
    unknown = dict.fromkeys(
        [
            "rebind",
            "readSource",
            "resume",
            "submit",
            "publish",
            "explicitDelivery",
            "restrictWrites",
            "restrictTests",
        ],
        Support.UNKNOWN,
    )
    return {
        "ordinary": unknown,
        "dedicated": {
            **unknown,
            "rebind": Support.LIMITED,
            "readSource": Support.LIMITED,
            "publish": Support.LIMITED,
        },
    }
