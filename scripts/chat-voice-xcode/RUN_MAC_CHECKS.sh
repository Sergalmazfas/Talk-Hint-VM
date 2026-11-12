#!/bin/bash
# Unpaid native fixtures + AppDev build; no AppDev Run/install, backend or provider calls.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
[[ "$(uname -s)" == Darwin ]] || { echo "Requires macOS/Xcode; no native check ran." >&2; exit 2; }
for tool in python3 xcodegen xcodebuild xcrun; do
  command -v "$tool" >/dev/null || { echo "Missing $tool; stop and report." >&2; exit 2; }
done
python3 VERIFY_PACKAGE.py
python3 -m unittest discover -s ios/tests -p 'test_chat*_source_contract.py'
bash ios/scripts/validate-native.sh
OUT="$(mktemp -d "$ROOT/generated-artifacts/appdev-handoff.XXXXXX")"
xcodebuild -project ios/TalkHint.xcodeproj -scheme TalkHintAppDev \
  -configuration AppDev -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$OUT/DerivedData" CODE_SIGNING_ALLOWED=NO build \
  2>&1 | tee "$OUT/build.log"
python3 - "$OUT/DerivedData/Build/Products/AppDev-iphonesimulator/TalkHintAppDev.app/Info.plist" \
  "$ROOT/manifest.json" <<'PY'
import json, plistlib, sys
with open(sys.argv[1], "rb") as f:
    info = plistlib.load(f)
manifest = json.load(open(sys.argv[2]))
schemes = [v for group in info.get("CFBundleURLTypes", []) for v in group.get("CFBundleURLSchemes", [])]
assert info.get("CFBundleIdentifier") == "app.talkhint.chatdev", "Wrong bundle ID"
assert schemes == ["talkhint-chatdev"], f"Wrong callback schemes: {schemes}"
assert info.get("TalkHintDevOrigin") == manifest["dev_origin"], "Wrong/missing Dev origin"
print("PASS: AppDev bundle ID, sole callback scheme and Dev origin")
PY
echo "Build complete; AppDev not installed/launched. Logs: $OUT"
echo "Stop here. No paid probes, Publish, Archive, TestFlight or phone calls."
