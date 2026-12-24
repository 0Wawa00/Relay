"""Build an ad-hoc signed Apple Silicon preview with an isolated uv Python."""

import json
import platform
import plistlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

desktop = Path("apps/desktop")
electron = desktop / "node_modules/electron/dist"
runtime = Path(sys.base_prefix)
if (
    platform.system() != "Darwin"
    or platform.machine() != "arm64"
    or not (runtime / "lib/libpython3.12.dylib").exists()
):
    raise SystemExit("Use a relocatable uv Python 3.12 on Apple Silicon.")
out = Path("build")
out.mkdir(exist_ok=True)
with tempfile.TemporaryDirectory(dir=out) as tmp:
    bundle = Path(tmp) / "Relay.app"
    shutil.copytree(electron / "Electron.app", bundle, symlinks=True)
    contents = bundle / "Contents"
    resources = contents / "Resources"
    plist = contents / "Info.plist"
    info = plistlib.loads(plist.read_bytes())
    info.update(
        CFBundleName="Relay",
        CFBundleDisplayName="Relay",
        CFBundleIdentifier="app.relay.local",
        CFBundleExecutable="Relay",
        CFBundleShortVersionString="0.1.0",
        CFBundleVersion="1",
    )
    plist.write_bytes(plistlib.dumps(info))
    (contents / "MacOS/Electron").rename(contents / "MacOS/Relay")
    (resources / "default_app.asar").unlink(missing_ok=True)
    iconset = Path(tmp) / "Relay.iconset"
    iconset.mkdir()
    subprocess.run(
        [
            "swift",
            "-module-cache-path",
            out / "swift-cache",
            "packaging/macos/icon.swift",
            iconset,
            "packaging/macos/relay-icon.png",
        ],
        check=True,
    )
    subprocess.run(
        ["iconutil", "-c", "icns", iconset, "-o", resources / info["CFBundleIconFile"]],
        check=True,
    )
    notices = resources / "Notices"
    notices.mkdir()
    for module in ("react", "react-dom", "lucide-react"):
        shutil.copy2(
            desktop / "node_modules" / module / "LICENSE", notices / f"{module}.txt"
        )
    scheduler = (desktop / "node_modules/react-dom").resolve().parent / "scheduler"
    shutil.copy2(scheduler / "LICENSE", notices / "scheduler.txt")
    app = resources / "app"
    for folder in ("dist/main", "dist/preload", "ui"):
        if folder.startswith("dist/"):
            target_dir = app / folder
            target_dir.mkdir(parents=True)
            shutil.copy2(desktop / folder / "index.cjs", target_dir)
        else:
            shutil.copytree(desktop / folder, app / folder)
    (app / "package.json").write_text(
        json.dumps({"name": "Relay", "version": "0.1.0", "main": "dist/main/index.cjs"})
    )
    for name in ("LICENSE", "LICENSES.chromium.html"):
        shutil.copy2(electron / name, resources / name)
    python = resources / "python"
    (python / "bin").mkdir(parents=True)
    shutil.copy2(runtime / "bin/python3.12", python / "bin/python3.12")
    shutil.copytree(
        runtime / "lib/python3.12",
        python / "lib/python3.12",
        ignore=shutil.ignore_patterns(
            "__pycache__",
            "site-packages",
            "test",
            "idlelib",
            "tkinter",
            "ensurepip",
            "_tkinter*",
        ),
    )
    shutil.copy2(runtime / "lib/libpython3.12.dylib", python / "lib")
    shutil.copytree(
        "services/relayd",
        resources / "relayd",
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    if Path("integrations").is_dir():
        shutil.copytree(
            "integrations",
            resources / "integrations",
            ignore=shutil.ignore_patterns("__pycache__"),
        )
    subprocess.run(["codesign", "--force", "--deep", "--sign", "-", bundle], check=True)
    subprocess.run(["codesign", "--verify", "--strict", "--deep", bundle], check=True)
    target = out / "Relay.app"
    if target.exists():
        target.rename(Path(tmp) / "previous.app")
    bundle.rename(target)
    print(target)
