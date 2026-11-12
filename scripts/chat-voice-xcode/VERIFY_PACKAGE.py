#!/usr/bin/env python3
"""Read-only verification; no network, keys, code execution or automatic build."""
import hashlib
import json
from pathlib import Path, PurePosixPath

root = Path(__file__).resolve().parent
manifest = json.loads((root / "manifest.json").read_text())
for item in manifest["files"]:
    path = PurePosixPath(item["path"])
    if path.is_absolute() or ".." in path.parts:
        raise SystemExit("FAIL: unsafe manifest path")
    file = root / str(path)
    if file.is_symlink() or not file.is_file():
        raise SystemExit(f"FAIL: missing/linked file: {path}")
    data = file.read_bytes()
    if len(data) != item["bytes"] or hashlib.sha256(data).hexdigest() != item["sha256"]:
        raise SystemExit(f"FAIL: changed file: {path}")
print(f"PASS: {len(manifest['files'])} file hashes; source {manifest['source_commit']}")
print("This verifies package integrity, NOT an Xcode build or physical iPhone audio.")
