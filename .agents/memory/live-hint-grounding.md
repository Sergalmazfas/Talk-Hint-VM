---
name: Live hint grounding
description: Behavioral rules for live suggestions must cover every suggestion path, including LLM-bypassing fast paths.
---

**Rule:** live suggestions must never assert facts about the Owner or real-world state without a source, and any such behavioral rule must be enforced on EVERY path that can produce a suggestion — the main prompt builder, any secondary/legacy prompt assemblies, and non-LLM fast paths (canned/library lines need serve-time gating, since a prompt rule cannot reach them).

**Why:** a prompt-only fix looked complete but two live paths bypassed the main builder and the library fast path bypassed the LLM entirely; hints confidently asserted "still not working" and guessed the user's device.

**State precedence:** current explicit Owner statement > current call transcript > saved contexts/cards > older call state — stale contact memory must not pull suggestions back.

**How to apply:** when adding any new suggestion source, trace where its prompt (or canned content) comes from and wire the grounding rules or a serve-time gate into it, with tests against the real assembled output.

**Owner-confirmed behavior:** On 2026-10-24 the owner confirmed that Hint worked
very quickly during a real iPhone support call and, when information was unknown,
offered two or three possible replies instead of inventing facts.

**Why:** The owner explicitly approved this uncertainty-handling behavior.

**How to apply:** Preserve grounded alternatives when facts are missing. This
confirmation applies to Hint, not to Secretary or its live audio monitoring.

**Owner rule — call purpose:** A profession, profile card, contact name/number
or past call is background, never the reason for the current call. Without an
explicit current purpose, preparation asks briefly; a plain dial starts with a
neutral opening, not a guessed pitch.

**Why:** In a no-plan McDonald's call, Hint used the owner's AI-development
background as a sales pitch. The owner required this separation.

**How to apply:** Cover chat/PREP intake as well as every live suggestion source.
Do not solve missing intent by guessing from stored cards.

**Verification rule:** bracket syntax and strong anti-hallucination wording are
not proof of grounding. Review the assertion *outside* every gap: `[Yes/no]`
does not make an unconfirmed positive verb safe. Guest follow-up fragments
without intervening Owner speech do not confirm the preceding suggested answer.

**Why:** chronological replays still produced unconfirmed state/history claims
after several prompt refinements, even though the requested phone answer worked.
Schema success, a populated gap and one correct sensitive test case hid semantic
failures elsewhere.

**How to apply:** judge each emitted reply against evidence available before
that turn, including streaming revisions; keep grammatical completeness,
schema acceptance and factual grounding as separate acceptance results.
Do not close an investigation because one headline metric passed.

**Owner rule — presentation:** One current Hint stays at the bottom, including
the prepared opening; translation is collapsible. A Guest greeting must not
discard that opening.

**Why:** The owner found the missing first phrase and multiple competing blocks
unhelpful during the successful lost-case call.

**How to apply:** Keep this call-specific display rule separate from transcripts
and never infer that showing a phrase proves the owner said it.
