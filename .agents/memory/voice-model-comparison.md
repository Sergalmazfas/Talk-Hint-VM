---
name: Voice model comparison boundaries
description: Fair acoustic comparisons and cancellation/latency interpretation
---

Identical PCM alone does not make two voice experiments a before/after test:
continuous multilingual history and isolated fresh sessions are different conditions.
Native voice captions and a parallel transcription model also measure different
channels; neither proves exactly what the audio-to-audio model understood.

**Why:** a synthetic pause could be mistranscribed while the spoken reply used
some of its meaning; numeric formatting also inflated literal WER without
changing the actual number. Switching session isolation between runs hid the
effect of earlier language switches.

**How to apply:** disclose history, ASR source, token caps and numeric normalization.
Keep literal WER distinct from factual errors and from the model's spoken response.
In full-duplex benchmarks, inspect terminal status and input progress before
declaring a reply finished; cancellation of an early reply is not completion
of the user's entire thought. Preserve invalid measurement attempts and their cost.
