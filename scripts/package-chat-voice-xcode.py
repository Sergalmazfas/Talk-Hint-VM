"""Create an explicit, source-pinned Mac handoff. Does not invoke Xcode or providers."""
import hashlib
import json
import subprocess
import zipfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


head = git("rev-parse", "HEAD").decode().strip()
base = git("rev-parse", "0300734a").decode().strip()
if git("diff", head, "--", "ios").strip():
    raise SystemExit("Native tree differs from HEAD; stop rather than mislabel provenance.")
name = "TalkHint_Voice_Sarah_Xcode_" + head[:8]
out = ROOT / "generated-artifacts" / (name + ".zip")
if out.exists():
    raise SystemExit(f"Already exists: {out.name}; no overwrite.")
files = {}
native_paths = git("ls-tree", "-r", "--name-only", head, "ios").decode().splitlines()
for path in native_paths:
    p = Path(path)
    if p.suffix.lower() in {".p8", ".p12", ".pem", ".key", ".mobileprovision"} or ".env" in p.name:
        raise SystemExit(f"Refusing credential file: {path}")
    data = git("show", f"{head}:{path}")
    if data.startswith(b"version https://git-lfs.github.com/spec"):
        raise SystemExit(f"Unresolved LFS object: {path}")
    files[path] = data
license_text = files["ios/TalkHint/Vendor/Orb/LICENSE"].decode().lower()
assert "mit" in license_text and "siddhant mehta" in license_text, "Missing original Orb copyright"
assert "metasidd" in files["ios/TalkHint/Vendor/Orb/README.md"].decode().lower(), "Missing upstream attribution"
for path in [
    "docs/chat-1a/APPROVED_SCREEN_MEASUREMENTS.md",
    "docs/chat-voice-dev-status.md", "docs/chat-voice-flash-dev.md",
    "docs/chat-voice-journal.md", "docs/chat-voice-provider-comparison.md",
    "scripts/chat-voice-pause-replay.py",
]:
    files[path] = git("show", f"{head}:{path}")
files["README_FOR_CLAUDE.md"] = (ROOT / "docs/chat-voice-xcode-handoff.md").read_bytes()
for file in ["VERIFY_PACKAGE.py", "RUN_MAC_CHECKS.sh"]:
    files[file] = (ROOT / "scripts/chat-voice-xcode" / file).read_bytes()
patch = git("diff", "--binary", base, head, "--", "ios")
subprocess.run(["git", "apply", "--check", "--reverse", "-"], input=patch, cwd=ROOT, check=True)
files["native-voice.patch"] = patch
files["reference/vad-comparison.json"] = (ROOT / "generated-artifacts/chat-voice-vad-comparison.json").read_bytes()
for file in ["manifest.json", "Sarah-numbers-ru.mp3", "Sarah-numbers-es.mp3", "Sarah-numbers-en.mp3"]:
    files["samples/" + file] = (ROOT / "generated-artifacts/chat-voice-flash-number-samples" / file).read_bytes()
manifest = {
    "source_commit": head,
    "native_tree": git("rev-parse", f"{head}:ios").decode().strip(),
    "patch_base_commit": base,
    "patch_scope": "ios only; full ios snapshot is the primary handoff",
    "reverse_patch_check": "passed, read-only",
    "created_utc": datetime.now(timezone.utc).isoformat(),
    "dev_origin": "https://e62acc35-f5e5-43be-91ea-c3ad7b36be85-00-3l7jbsd7n4zci.janeway.replit.dev",
    "native_file_count": len(native_paths),
    "xcode_build_here": False,
    "paid_calls_from_packaging": 0,
    "publish_authorized": False,
    "files": [{"path": p, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
              for p, data in sorted(files.items())],
}
files["manifest.json"] = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()
out.parent.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(out, "x", compression=zipfile.ZIP_DEFLATED) as z:
    for path, data in sorted(files.items()):
        info = zipfile.ZipInfo(name + "/" + path)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = (0o100755 if path.endswith(".sh") else 0o100644) << 16
        z.writestr(info, data)
with zipfile.ZipFile(out) as z:
    assert z.testzip() is None
print(json.dumps({"path": str(out.relative_to(ROOT)), "source": head,
                  "native_files": len(native_paths), "files": len(files),
                  "bytes": out.stat().st_size, "sha256": hashlib.sha256(out.read_bytes()).hexdigest()}))
