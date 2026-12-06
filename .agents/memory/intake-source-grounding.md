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
