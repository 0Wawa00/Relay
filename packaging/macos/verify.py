"""Check the unpacked release boundary and exercise the bundled Node.js worker."""

import json
import socket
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
relay_bin = bundle / "Contents/MacOS/Relay"
relayd_entry = root / "relayd/main.js"
if not relayd_entry.is_file():
    raise SystemExit(f"Missing relayd entry: {relayd_entry}")
with tempfile.TemporaryDirectory() as directory:
    sock_path = Path(directory) / "relayd.sock"
    proc = subprocess.Popen(
        [str(relay_bin), str(relayd_entry), directory, str(sock_path)],
        cwd=directory,
        env={"ELECTRON_RUN_AS_NODE": "1", "LANG": "en_US.UTF-8"},
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert proc.stdout is not None
        ready = proc.stdout.readline().strip()
        if not ready.startswith("READY "):
            stderr = proc.stderr.read() if proc.stderr else ""
            raise SystemExit(f"Worker failed to start: {ready!r} {stderr}")
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(5)
            client.connect(str(sock_path))
            client.sendall(
                b'{"id":1,"method":"system.status","params":{}}\n'
                b'{"id":2,"method":"local.list","params":{}}\n'
            )
            data = b""
            while data.count(b"\n") < 2:
                chunk = client.recv(4096)
                if not chunk:
                    break
                data += chunk
        responses = {
            obj["id"]: obj for obj in map(json.loads, data.decode().splitlines())
        }
        status = responses[1]["result"]
        tasks = responses[2]["result"]
        if (
            not status["runtime"].startswith("node-")
            or status["transport"] != "unix-socket"
            or tasks["tasks"] != []
        ):
            raise SystemExit(f"Invalid initial workspace: {status} {tasks}")
        print("Verified", bundle.name, status)
    finally:
        proc.terminate()
        proc.wait(timeout=5)
