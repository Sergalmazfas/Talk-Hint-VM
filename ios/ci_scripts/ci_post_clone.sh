#!/bin/bash
# Xcode Cloud post-clone hook.
# TalkHint.xcodeproj is not committed (see .gitignore), so it is generated
# here from ios/project.yml. If CI_BUILD_NUMBER is set, it becomes
# CURRENT_PROJECT_VERSION (CFBundleVersion) for every target/configuration.
set -euo pipefail

log() { echo "[ci_post_clone] $*"; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IOS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PBXPROJ="$IOS_DIR/TalkHint.xcodeproj/project.pbxproj"

log "iOS directory: $IOS_DIR"

if command -v xcodegen >/dev/null 2>&1; then
  log "xcodegen already installed: $(xcodegen --version)"
else
  log "Installing xcodegen via Homebrew..."
  brew install xcodegen
  log "Installed: $(xcodegen --version)"
fi

cd "$IOS_DIR"
log "Running xcodegen generate..."
xcodegen generate --spec project.yml

if [[ ! -f "$PBXPROJ" ]]; then
  log "ERROR: $PBXPROJ was not generated" >&2
  exit 1
fi
log "Project generated: $PBXPROJ"

BUILD_NUMBER="${CI_BUILD_NUMBER:-}"
if [[ -z "$BUILD_NUMBER" ]]; then
  log "CI_BUILD_NUMBER is not set; keeping CURRENT_PROJECT_VERSION from project.yml"
  exit 0
fi
if ! [[ "$BUILD_NUMBER" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]]; then
  log "ERROR: CI_BUILD_NUMBER='$BUILD_NUMBER' is not a valid build number" >&2
  exit 1
fi

log "Setting CURRENT_PROJECT_VERSION = $BUILD_NUMBER for all targets..."
# agvtool needs VERSIONING_SYSTEM=apple-generic, which project.yml does not
# set, so edit the generated pbxproj directly.
sed -i '' -E "s/(CURRENT_PROJECT_VERSION = )[^;]*;/\1$BUILD_NUMBER;/g" "$PBXPROJ"

TOTAL="$(grep -c 'CURRENT_PROJECT_VERSION = ' "$PBXPROJ" || true)"
MATCHED="$(grep -c "CURRENT_PROJECT_VERSION = $BUILD_NUMBER;" "$PBXPROJ" || true)"
if [[ "$TOTAL" -eq 0 || "$TOTAL" -ne "$MATCHED" ]]; then
  log "ERROR: CURRENT_PROJECT_VERSION updated in $MATCHED of $TOTAL places" >&2
  exit 1
fi
log "CURRENT_PROJECT_VERSION = $BUILD_NUMBER set in $MATCHED build configurations"
log "Done."
