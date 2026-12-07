#!/usr/bin/env bash
set -euo pipefail
# Same explicitly audited NO-PG allowlist; recovery is pure/mocked providers.
bash scripts/test-mint-step2-offline.sh
npx vitest run server/hintEager/recovery.test.ts server/liveHint/runtime.test.ts --maxWorkers=1
