#!/usr/bin/env bash
set -euo pipefail
# Explicit previously audited NO-PG allowlist + pure/mocked evidence/journal.
bash scripts/test-mint-step3-offline.sh
npx vitest run server/hintEager/evidence.test.ts \
  server/callLab/hintJournal.test.ts server/callLab/hintSummary.test.ts \
  server/callLab/measurements.test.ts server/callLab/ownerCoverage.test.ts \
  server/chat/readableAnswers.test.ts server/chat/copyControls.test.ts --maxWorkers=1
