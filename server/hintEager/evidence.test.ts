import { expect, it } from "vitest";
import { hintRevisionEvidence, recordTurnAck } from "./evidence";
import { hintUsageSnapshots } from "./usage";
import { authorizedHintSource } from "../callLab/source";
import { hintMeasurements } from "../callLab/measurements";
import { hintJournalFailure } from "../callLab/hintJournal";
import { SharedHintSession } from "./controller";

it.each(["deepHint", "liveHint"] as const)("%s records exactly the RU/revision/turn it sent, without a new model request", async provider => {
  const frames: any[] = [];
  const raw = JSON.stringify({ options: [{ en: "What is the price?", translation: "Сколько стоит?" }] });
  let requests = 0;
  const s = new SharedHintSession("CA" + "a".repeat(32), provider, {
    context: () => "{}", emit: f => frames.push(f), reserve: async () => {}, settle: async () => {},
    brain: async r => { requests++; r.delta(raw); return { completed: true, raw,
      charge: { model: "fixture", microUsd: 0, estimated: false, cancelled: false } }; },
  });
  s.flux("EndOfTurn", "What information do you need?", 7);
  await s.drain();
  expect(requests).toBe(1);
  const sent = s.events.filter(e => e.stage === "card_sent");
  const wire = frames.filter(f => f.type === "suggestion");
  expect(wire.length).toBeGreaterThan(0);
  for (const frame of wire) expect(sent).toContainEqual(expect.objectContaining({
    hintId: frame.hintId, hintRevision: frame.hintRevision, translation: frame.translation,
    sourceTurnIndex: frame.sourceTurnIndex, utteranceId: frame.utteranceId, text: frame.en,
  }));
  s.stop();
});

it("retains RU/revision/turn and a single turn ACK without pretending it identifies a revision", () => {
  const events: any[] = [
    { stage: "card_sent", attemptId: "a", utteranceId: 12, epoch: 1, hintRevision: 1,
      sourceTurnIndex: 4, at: 10, text: "Price?", translation: "", englishComplete: true },
    { stage: "card_sent", attemptId: "a", utteranceId: 12, epoch: 1, hintRevision: 2,
      sourceTurnIndex: 4, at: 20, text: "Price?", translation: "Цена?", englishComplete: true, phase: "final" },
  ];
  expect(recordTurnAck(events, 12, 25)).toBe(true);
  expect(recordTurnAck(events, 12, 26)).toBe(false);
  expect(recordTurnAck(events, "12")).toBe(false);
  expect(recordTurnAck(events, 99)).toBe(false);
  const hints = hintUsageSnapshots(events);
  expect(hints).toHaveLength(1);
  expect(hints[0]).toMatchObject({ translation: "Цена?", sourceTurnIndex: 4, hintRevision: 2,
    sentAt: 10, utteranceAcknowledgement: { at: 25, hintRevision: null,
      basis: "utterance_ack_not_revision_or_screen" } });
  const source = authorizedHintSource({ user_id: "owner", lab_mode: "hint",
    started_at: "2026-12-07T12:00:00Z", ended_at: "2026-12-07T12:01:00Z",
    transcript: "Guest: Price?", call_sid: "TEST_ONLY", metadata: {
      liveHint: { events, hintSnapshots: hints }, hintPipeline: "flux-eager-shared",
    } }, { enabled: true, owner_id: "owner", environment: "development",
    activated_at: "2026-12-07T00:00:00Z" }, "development");
  expect(source?.hints[0]).toMatchObject({ translation: "Цена?", hint_revision: 2,
    utterance_id: 12, source_turn_index: 4, delivered_at: null });
  expect(source?.hint_revision_evidence).toHaveLength(3);
  const measurements = hintMeasurements(source);
  expect(measurements.shared_utterances_acknowledged).toBe(1);
  expect(measurements.acknowledged).toBe(0);
  expect(measurements.hints_ui_claimed).toBeNull();
  expect(measurements.stt_final_to_ack_ms.samples).toBe(0);
});
it("marks historical missing RU/turn/revision as null, strips raw and options' extra fields", () => {
  const ev = hintRevisionEvidence([{ stage: "card_sent", attemptId: "a", text: "Hi", rawResponse: "PRIVATE",
    options: [{ en: "Hi", translation: "Да", secret: "PRIVATE" }], ackedAt: 10, utteranceId: 3 }]);
  expect(ev[0]).toMatchObject({ translation: null, hintRevision: null, sourceTurnIndex: null,
    ackBasis: "utterance_ack_not_revision_or_screen" });
  expect(JSON.stringify(ev)).not.toContain("PRIVATE");
});
it("bounds worker evidence without modifying persisted events", () => {
  const events = Array.from({ length: 500 }, (_, hintRevision) => ({ stage: "card_sent",
    hintRevision, text: "x".repeat(500), translation: "я".repeat(500) }));
  expect(Buffer.byteLength(JSON.stringify(hintRevisionEvidence(events)))).toBeLessThanOrEqual(12000);
  expect(events).toHaveLength(500);
  expect(hintRevisionEvidence(events).at(-1)?.hintRevision).toBe(499);
});
it("does not lose known snapshot ACKs when the separate revision-history tail is truncated", () => {
  const measurements = hintMeasurements({ hints: [
    { outcome: "sent", utterance_id: 1, utterance_acknowledgement: { at: 10 } },
    { outcome: "sent", utterance_id: 2, utterance_acknowledgement: { at: 20 } },
  ], hint_revision_evidence: [{ stage: "card_ack", utteranceId: 2 }], hint_revision_evidence_truncated: true });
  expect(measurements.shared_utterances_acknowledged).toBe(2);
  expect(measurements.shared_ack_history_truncated).toBe(true);
  expect(measurements.hints_ui_claimed).toBeNull();
});
it("rejected/restored candidates do not turn into extra delivered hints", () => {
  const events = [{ stage: "card_sent", attemptId: "a", englishComplete: true, at: 1 },
    { stage: "card_rejected", attemptId: "a" }, { stage: "card_restored", attemptId: "a" }];
  expect(hintUsageSnapshots(events)).toEqual([]);
  expect(hintRevisionEvidence(events)).toHaveLength(2);
});
it("logs only known journal codes, not tokens, SQL values or provider response bodies", () => {
  expect(hintJournalFailure(Error("HINT_JOURNAL_WRITE_403"))).toBe("HINT_JOURNAL_WRITE_403");
  expect(hintJournalFailure({ code: "42501", message: "PRIVATE SQL" })).toBe("SQLSTATE_42501");
  expect(hintJournalFailure(Error("PRIVATE credentials in SDK error"))).toBe("HINT_JOURNAL_TRANSPORT_ERROR");
  expect(hintJournalFailure(Error("HINT_JOURNAL_PRIVATE_PAYLOAD"))).toBe("HINT_JOURNAL_TRANSPORT_ERROR");
});
