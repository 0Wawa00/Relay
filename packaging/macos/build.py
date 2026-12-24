"""Build an ad-hoc signed Apple Silicon preview using Electron's bundled Node.js."""

import json
import platform
import plistlib
import shutil
import subprocess
import tempfile
from pathlib import Path

desktop = Path("apps/desktop")
electron = desktop / "node_modules/electron/dist"
if platform.system() != "Darwin" or platform.machine() != "arm64":
    raise SystemExit("Build Relay.app on Apple Silicon macOS.")
relayd_dist = desktop / "dist/relayd"
if not (relayd_dist / "main.js").is_file():
    raise SystemExit("Build apps/desktop first so dist/relayd/main.js exists.")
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
    relayd_target = resources / "relayd"
    shutil.copytree(relayd_dist, relayd_target)
    (relayd_target / "package.json").write_text(json.dumps({"type": "module"}))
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
