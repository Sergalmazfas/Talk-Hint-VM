# Confirmed short Hint replies

The live stream can serve an entire prepared identity answer locally, without a
new Brain/TTS/STT service. This is a deliberately conservative deterministic
selector, not a general Q&A cache and not an interpretation of free-text policy.

## Eligibility

- The immutable snapshot was bound to this owner AND CallSid. Its original
  creation, binding and expiry are valid, its TTL is at most 24 hours, and its
  canonical plan hash matches. Legacy snapshots without these fields use Brain.
- The current goal equals the plan goal and has not changed and changed back
  since binding. The selector is per stream, not a shared per-user answer cache.
- The English Hint plan contains exactly one matching prepared name question
  and a non-null complete answer. Full-name and first-name requests cannot
  silently substitute for each other. Other question types use Brain.
- A literal `Owner's [first/full] name is <complete answer>.` owner fact supports
  it, and that same literal fact is explicitly allowed. A question, placeholder,
  duplicate/contradictory name or unknown name does not qualify.
- ANY forbidden-policy entry refuses the fast path: even an apparently
  unrelated ban requires Brain to interpret it. Broad permissions are not
  interpreted as literal identity disclosure approval.
- Previous speech must be fully understood by the restricted selector: only
  independently recognized simple owner/guest greetings are accepted.
  Prior answers, corrections, arbitrary conversation, repeated questions and
  unresolved/carryover questions go to Brain, including when an owner utterance
  exactly matches unrestricted `sayAsk` text. A shown hint is not owner speech.
- No physical/current state, pickup time, identity guess, fuzzy name extraction,
  truncation or new outgoing question is generated.

The original lost-case fixture is intentionally NOT made eligible by weakening
its policy. Clean synthetic variants establish the narrow safe capability;
company and person names are fixture data, never routing rules.

## Live integration

`hintReplyPolicy.ts` supplies the shared serving gate. Both legacy and
English-first modes use the same selector before Brain/library selection.
Successful local answers skip suggestion generation, not the existing separate
guest-caption translation. Captions do not delay local-answer readiness.
The normal freshness, cooldown, duplicate, wait-state and delivery checks remain.
Settings, mode, goal and transcript are rechecked before delivery; an answer
invalidated during asynchronous checks is dropped, never sent from old facts.

No new model or paid service is introduced. This does NOT mean live captions
are free. This work does not authorize any paid experiment or deployment.

## Evidence and clocks

```sh
npx tsx server/hintPolygon/caseOpeningAB.ts --fixtures
npx vitest run server/__tests__/confirmedPlanReply.test.ts server/__tests__/hintReplyPolicy.test.ts server/hintPolygon/caseOpeningAB.test.ts server/callPlans server/__tests__/candidatePipeline.test.ts server/__tests__/hintCarryover.test.ts server/__tests__/liveHintDelivery.test.ts --maxWorkers=1
npm run check
```

The free runner writes `generated-artifacts/hint-confirmed-plan/fixtures.json`
and a self-contained `report.html` with a downloadable embedded JSON.
Fallback rows only classify routing; they never execute Brain. The old paid
A/B evidence and its ledger are untouched.

The monotonic local `selectionMs` measures validated full-answer selection,
not speech end, STT, transport or screen rendering. JSON includes actual source
hashes and plan provenance. Live websocket payloads identify
`source: confirmed_call_plan`, plan/hash and selected indices. Persisted latency
entries preserve STT-final, ready, send and optional device-ACK timestamps.
Local selection is excluded from Brain p50/p95 and reported separately; it must
never be presented as model acceleration. No ACK means rendering is unverified.
