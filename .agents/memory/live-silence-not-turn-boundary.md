---
name: Native Live silent PCM
description: Why an audio packet gap cannot identify the end of a Live reply
---

Native Live may keep sending audio deltas containing silence between spoken
replies. Never infer a turn boundary from the absence of transport packets;
distinguish voiced PCM from packet delivery.

**Why:** a real synthetic barge-in test received the next reply's transcript,
but packet-gap-based epoch suppression kept that reply inaudible because
silent audio packets never stopped. A fixture with no silence packets hid it.

**How to apply:** replay continuous silent PCM in interruption tests. A
voiced-silence heuristic is still not a provider turn boundary or cancel
acknowledgement; do not claim exact old-tail separation without those events.
