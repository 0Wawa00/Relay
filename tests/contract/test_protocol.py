import json
from pathlib import Path

import pytest
from jsonschema import Draft7Validator
from pydantic import ValidationError

from contracts.generated.relay import RelayMessage

SOURCE = Path(__file__).resolve().parents[2] / "contracts/v1"
SCHEMA = json.loads((SOURCE / "relay.schema.json").read_text())
Draft7Validator.check_schema(SCHEMA)
validator = Draft7Validator(SCHEMA)


def cases(group: str) -> dict[str, dict[str, object]]:
    examples: dict[str, dict[str, object]] = json.loads(
        (SOURCE / f"{group}.json").read_text()
    )
    assert examples
    return examples


@pytest.mark.parametrize("name, message", cases("valid").items())
def test_round_trip(name: str, message: dict[str, object]) -> None:
    validator.validate(message)
    parsed = RelayMessage.model_validate_json(json.dumps(message))
    assert parsed.model_dump(mode="json") == message, name


@pytest.mark.parametrize("name, message", cases("invalid").items())
def test_rejected(name: str, message: dict[str, object]) -> None:
    assert not validator.is_valid(message), name
    with pytest.raises(ValidationError):
        RelayMessage.model_validate_json(json.dumps(message))
