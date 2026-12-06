---
name: Grounding task-intake facts
description: Why source quotes and realistic synthetic owner replies matter in universal intake evaluation
---

Ground an extracted known fact against its verbatim source quote, not a second
translated or normalized value using substring equality. Source presence does
not prove the model selected all essential facts; evaluate semantic completeness separately.

**Why:** A correct source quote can coexist with a translated characteristic
label. Requiring both strings literally in the source caused false refusals
and repeated clarification, while passing formal grounding still allowed
prematurely ready plans.

**How to apply:** Keep source-grounding tests distinct from counterparty-readiness
evaluation. A synthetic owner must answer the actual new clarification rather
than repeat a canned unrelated answer; otherwise a stalled dialogue is not
evidence that the collector ignored a provided fact.

When the owner explicitly freezes the inputs and replies, preserve them instead
of quietly adding answers to make the run pass. Report a newly selected question
with no answer in that fixture separately from a model ignoring an answer it
actually received.

**Why:** A stronger readiness check can select a different missing characteristic;
unchanged canned replies then leave it unresolved. Structural readiness, fixture
coverage and fidelity to the original goal are separate checks, not one pass rate.
