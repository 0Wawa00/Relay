"""Generate or verify both language bindings from the local v1 schema."""

import argparse
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from jsonschema import Draft7Validator

SOURCE = Path("contracts/v1")
GENERATED = Path("contracts/generated")


def generate(output: Path) -> None:
    schema = SOURCE / "relay.schema.json"
    Draft7Validator.check_schema(json.loads(schema.read_text()))
    subprocess.run(
        [
            ".venv/bin/datamodel-codegen",
            "--input",
            schema,
            "--input-file-type",
            "jsonschema",
            "--output",
            output / "relay.py",
            "--output-model-type",
            "pydantic_v2.BaseModel",
            "--target-python-version",
            "3.12",
            "--formatters",
            "builtin",
            "--disable-timestamp",
            "--enum-field-as-literal",
            "all",
            "--field-constraints",
            "--strict-types",
            "int",
            "str",
            "bool",
            "--strict-refs",
        ],
        check=True,
    )
    subprocess.run(
        ["node_modules/.bin/json2ts", "-i", schema, "-o", output / "relay.ts"],
        check=True,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="refresh checked-in types")
    args = parser.parse_args()
    with TemporaryDirectory() as directory:
        output = Path(directory)
        generate(output)
        if args.write:
            GENERATED.mkdir(parents=True, exist_ok=True)
        for name in ("relay.py", "relay.ts"):
            target = GENERATED / name
            data = (output / name).read_bytes()
            if args.write:
                target.write_bytes(data)
            elif not target.is_file() or target.read_bytes() != data:
                raise SystemExit(f"{target} is missing or stale. Run make contracts.")
        if args.write:
            return

        # Check the actual JSON literals against the generated TS union as well
        # as validating their wire shape with Ajv in the runtime tests.
        fixtures = (SOURCE / "valid.json").read_text()
        samples = output / "examples.ts"
        samples.write_text(
            'import type { RelayMessage } from "./relay";\n'
            f"const examples: Record<string, RelayMessage> = {fixtures};\n"
        )
        subprocess.run(
            [
                "node_modules/.bin/tsc",
                "--strict",
                "--noEmit",
                "--target",
                "es2022",
                "--module",
                "nodenext",
                samples,
                "tests/contract/protocol.test.mts",
            ],
            check=True,
        )


if __name__ == "__main__":
    main()
