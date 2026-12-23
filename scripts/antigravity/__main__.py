"""Check a sanitized POC-02 dedicated-session export. Never read a native session."""

import argparse
import json
from pathlib import Path

from .history import Proof, capability_matrix


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("proof", type=Path)
    args = parser.parse_args()
    try:
        matrix = capability_matrix(Proof.model_validate_json(args.proof.read_bytes()))
    except (OSError, ValueError):
        parser.error("Cannot verify the supplied offline proof")
    print(json.dumps({"source": "historical replay", "capabilities": matrix}, indent=2))


if __name__ == "__main__":
    main()
