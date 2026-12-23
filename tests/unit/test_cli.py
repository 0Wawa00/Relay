import subprocess
import sys
from importlib.metadata import version
from pathlib import Path


def test_installed_module(tmp_path: Path) -> None:
    result = subprocess.run(
        [sys.executable, "-I", "-m", "relayd", "--version"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=True,
    )
    assert result.stdout.strip() == f"relayd {version('relayd')}"
    assert not result.stderr
