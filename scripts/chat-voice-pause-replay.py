"""Offline threshold comparison ONLY; no audio, speech model or iPhone measurement."""
import json
import re
from pathlib import Path

root = Path(__file__).resolve().parents[1]
source = (root / "ios/TalkHint/Chat/ChatVoiceSpeechState.swift").read_text()
active = float(re.search(r"currentSeconds: Double = ([0-9.]+)", source)[1])
proposed = float(re.search(r"proposedSeconds: Double = ([0-9.]+)", source)[1])
pauses = [0.35, 0.55, 0.70, 0.90, 1.10]
result = {
    "source": "synthetic pause-duration replay, not real speech or native execution",
    "paid_requests": 0, "audio_recordings": 0, "active_seconds": active,
    "proposed_seconds": proposed,
    "fixtures": [{"inside_phrase_pause_seconds": gap,
                  "would_cut_0_6": gap >= 0.6, "would_cut_0_8": gap >= proposed,
                  "would_cut_1_2": gap >= active} for gap in pauses],
    "nominal_vad_saving_ms": {"0.8": round((active - proposed) * 1000),
                              "0.6": round((active - 0.6) * 1000)},
    "human_pause_safety": None,
    "note": "Neither candidate is proven safe on natural pauses; real iPhone testing is required. Katya timers unchanged.",
}
out = root / "generated-artifacts/chat-voice-vad-comparison.json"
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(result, ensure_ascii=False, indent=2))
print(json.dumps(result, ensure_ascii=False, indent=2))
