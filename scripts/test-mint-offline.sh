#!/usr/bin/env bash
set -euo pipefail
# Explicit audited allowlist. Never replace with server/callPlans/ or
# server/hintEager/ directory globs: those include real PG fixtures.
# In particular store.pg.test.ts (TEMP TABLE/TRUNCATE) and
# monthly.integration.test.ts (real ledger transaction) MUST NOT run here.
npx vitest run \
  server/callPlans/ownerFacts.test.ts \
  server/hintEager/gaps.test.ts \
  server/hintEager/controller.test.ts \
  server/hintEager/accounting.test.ts \
  server/hintEager/brains.test.ts \
  server/hintEager/budget.test.ts \
  server/hintEager/usage.test.ts \
  server/__tests__/liveGroundingRules.test.ts \
  server/__tests__/livePromptObjectionRules.test.ts \
  server/__tests__/trainingPrompts.test.ts \
  --maxWorkers=1
