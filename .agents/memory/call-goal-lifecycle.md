---
name: Call goal lifecycle
description: How the live-call goal is stored, displayed, updated mid-call, and cleared — and the leakage/race pitfalls.
---

# Call goal lifecycle

Rules (user-approved UX spec, Aug 2026):
- The goal is a **compact event in the conversation feed** (iOS feed card "GOAL"/"GOAL UPDATED", web `addGoalFeedEvent`), never a persistent banner/status line. It scrolls away with history.
- The assistant free-text input doubles as a mid-call goal editor: `ask_ai` runs a fail-safe LLM classifier (`detectGoalUpdate`); on a goal declaration the server adopts it, emits `goal_updated` to all of that user's sockets, and answers grounded in the new goal.
- A new call always starts WITHOUT the previous call's goal.

**Why:** the old design kept one closure-scoped `currentGoal` for the whole WS server — one user's goal could ground another user's hints (cross-user leak found in review), and a stale goal survived into the next call.
Calls may fail before any call screen exists; view teardown is not a reliable lifecycle boundary.

**How to apply:**
- Goal state is per-user (`goalsByUser` map keyed by authenticated userId). Never reintroduce a shared mutable goal.
- Clear it on EVERY call end path: Twilio stream `stop` AND `close` backstop server-side; clients also send `set_goal:""` on call end (covers calls that never opened a media stream).
- Native cleanup must not depend on the call screen having opened. Bind terminal cleanup to the call identity so a late callback cannot erase the next call's goal.
- Unused PREP intent belongs to the next outgoing call, not an incoming call or an unavailable mode. Such unrelated events must neither claim nor clear it.
- Async classifier results must compare-and-set against a goal snapshot so a late result can't overwrite a newer explicit set_goal.
- Feed events are deduped client-side (server re-echoes `goal_set` on reconnect since persisted selections are re-sent).
- Known accepted limitation: state is user-scoped, not call-scoped — two simultaneous calls by one user would share a goal.

**Prepared-plan boundary:** resolve a missing recipient from this task's evidence
before the owner reviews the card/hash. Do not enrich an already approved plan
in the save/bind layer, and never treat the owner's own phone as the recipient.
An unrelated old chat number may exclude a known owner number, not nominate the
next destination.

**Why:** a saved card can contain a support number only in prose while lacking a
structured target. Reusing any pending plan would attach the wrong purpose;
repairing it after approval would silently change the hash already held by the
phone. Both break the link between what the owner reviewed and what grounds Hint.

**How to apply:** verify the entire proposal → saved list → selected id/hash and
number → call metadata → brain context chain, not just that the draft exists.
Old approved snapshots remain immutable; missing/ambiguous targets need a newly
reviewed proposal or the existing explicit recipient selection.
