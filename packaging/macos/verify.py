"""Check the unpacked release boundary and exercise the bundled worker."""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

bundle = Path(sys.argv[1]).resolve(strict=True)
subprocess.run(["codesign", "--verify", "--strict", "--deep", bundle], check=True)
root = bundle / "Contents/Resources"
for path in root.rglob("*"):
    if path.is_symlink() and not path.resolve().is_relative_to(bundle):
        raise SystemExit(f"Unexpected link: {path}")
    if path.name in {
        "node_modules",
        "poc",
        "fixtures",
        ".env",
        ".git",
        "__pycache__",
        "site-packages",
    } or path.suffix in {".db", ".sqlite", ".sqlite3", ".log", ".pem"}:
        raise SystemExit(f"Unexpected payload: {path}")
with tempfile.TemporaryDirectory() as directory:
    result = subprocess.run(
        [
            root / "python/bin/python3.12",
            "-I",
            "-B",
            "-S",
            root / "relayd/server.py",
            directory,
        ],
        cwd=directory,
        env={"LANG": "en_US.UTF-8"},
        check=True,
        capture_output=True,
        text=True,
        input='{"id":1,"method":"system.status","params":{}}\n{"id":2,"method":"local.list","params":{}}\n',
    )
    status, tasks = map(json.loads, result.stdout.splitlines())
    if (
        not status["result"]["python"].startswith("3.12.")
        or tasks["result"]["tasks"] != []
    ):
        raise SystemExit("Invalid initial workspace")
    print("Verified", bundle.name, status["result"])
