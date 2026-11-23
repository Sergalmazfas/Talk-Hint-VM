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

For bounded findings, fixed named nullable positions were chosen instead of an
unbounded array: the provider enforces the number of positions, while code
losslessly converts non-null positions to the historical array form.

**Why:** Prompt-only array bounds failed real paid checks; native named positions
passed with the same receiver models. Explicitly absent metadata can be cited as
a source fact (for example, `source.entry=null`), without inventing a transcript
quote or guessing where a task came from.

**How to apply:** Keep unknown source fields null, preserve the raw native
response, and never replace source facts with inferred labels to satisfy a
validator. Authorized raw claims may reach the factual checker even when local
form validation failed; they must still remain unconfirmed in acceptance.

A provider implementation file in an installed framework does not prove the
provider's optional SDK dependencies are installed. Mocked model routing tests
also do not exercise that import path.

**Why:** a paid intake completed before an absent native-provider dependency
prevented the downstream worker from starting; no downstream model had run.

**How to apply:** before an authorized paid chain, construct the actual native
provider offline with a dummy key and network disabled. If an already-paid stage
is retained for continuation, reuse its authorized receipt and original usage
ledger; do not erase the spend or silently pay for the same stage again.

Keep structured HTTP status/category/request ID when a paid request throws,
separately from token usage and reservation status.

**Why:** a chain retained its financial reservation but discarded the provider
error. A later wire-schema inspection suggested a compatibility problem, yet
could not establish the actual HTTP failure or resolve the unknown charge.

**How to apply:** capture safe failure metadata on the first attempt. Do not
replay a paid request just to discover its error, or present a probable schema
issue as a confirmed provider rejection without the original evidence.
