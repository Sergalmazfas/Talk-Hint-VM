#!/usr/bin/env bash
set -euo pipefail
# Audited explicit allowlist only: no directories/globs, PG integration,
# TEMP TABLE/TRUNCATE or runtime DB connections. The real existing-table
# verifier is a separate opt-in scripts/mint-step2-bind.ts --dev-bind.
npx vitest run \
  server/callPlans/ownerFacts.test.ts \
  server/callPlans/target.test.ts \
  server/callPlans/questionnaire.test.ts \
  server/callPlans/routes.test.ts \
  server/callPlans/callPlan.test.ts \
  server/chat/hintTarget.test.ts \
  server/chat/planValidation.test.ts \
  server/chat/actionsWorkflow.test.ts \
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
