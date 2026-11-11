---
name: Anthropic grammar and opaque JSON
description: Native schema limits and why an HTTP success does not prove a usable role result.
---

Complex nested strict schemas can be rejected by Anthropic as a compiled grammar
that is too large, even though local schema validation and mocked tests pass.
Replacing the schema with a string containing JSON avoids that compilation limit
but does not validate the JSON *inside* the string. Real responses can contain
an extra closing brace even with `end_turn`; responses can also stop at
`max_tokens`.

**Why:** Owner-authorized saved-call tests exposed both failure modes. HTTP 200,
an executed model request and a valid role result are three different outcomes.

**How to apply:** Preserve the full response, stop reason and usage. Validate
every role locally; never repair malformed role JSON or mark an executed request
as completed. Prefer smaller native structures over opaque JSON strings.
Any additional paid validation needs its own remaining authorization; do not
silently restart an exhausted or ambiguous attempt.

Native JSON alone also does not enforce brevity limits that are absent from the
provider's actual schema. A prompt requesting short lists can still produce
arrays rejected by a tighter local validator.

**Why:** Real native receiver responses were syntactically valid but exceeded
local list bounds. The checker then received no validated intake, not an intake
that had genuinely found nothing.

**How to apply:** Keep raw role claims distinct from validation status. Do not
weaken validators, silently truncate findings, or describe rejected formatting
as absent factual work. Hard output bounds need a provider-supported native
representation; verify it before claiming the entire chain is ready.
