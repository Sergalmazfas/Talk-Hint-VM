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

A question-cap test is not an end-to-end intake acceptance test: require an
actual proposed action/card at the cap with unanswered details, not just
absence of a fourth question mark.

**Why:** independent limits/readiness checks passed while their composition
left a real owner at a terminal refusal. A written failure report did not
prevent that behaviour from being published.

**How to apply:** exercise the whole conversation-to-card path with unknowns,
bad provenance pointers and an unapproved opening. Keep uncertainty visible;
never satisfy the card test by fabricating a fact, waiver or call approval.
