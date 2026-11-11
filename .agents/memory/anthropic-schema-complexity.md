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
