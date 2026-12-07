/** Private analysis evidence only. Never raw model output or proof of display.
 * Missing historical fields stay null; the old phone ACK identifies a TURN,
 * not which of its streamed/replacement cards/revisions the phone received. */
export function recordTurnAck(events: any[], utteranceId: unknown, now = Date.now()) {
  if (!Number.isSafeInteger(utteranceId) || (utteranceId as number) < 0) return false;
  const cards = events.filter(e => e.stage === "card_sent" && e.utteranceId === utteranceId);
  if (!cards.length || events.some(e => e.stage === "card_ack" && e.utteranceId === utteranceId)) return false;
  if (events.length >= 5000) return false;
  events.push({ stage: "card_ack", at: now, utteranceId, hintId: null, hintRevision: null,
    basis: "utterance_ack_not_revision_or_screen" });
  // Retain the historical field for existing consumers; scope is explicit.
  if (cards[0].ackedAt === undefined) cards[0].ackedAt = now;
  return true;
}

export function hintRevisionEvidence(events: any[]) {
  const projected = events.filter(e => ["card_sent", "card_restored", "card_ack"].includes(e.stage)).slice(-5000).map(e => ({
    stage: e.stage, at: e.at, hintId: e.hintId ?? e.attemptId ?? null,
    utteranceId: e.utteranceId ?? null, epoch: e.epoch ?? null,
    hintRevision: e.hintRevision ?? null, sourceTurnIndex: e.sourceTurnIndex ?? null,
    contentSourceTurnIndex: e.contentSourceTurnIndex ?? null,
    text: typeof e.text === "string" ? e.text.slice(0, 512) : null,
    translation: typeof e.translation === "string" ? e.translation.slice(0, 512) : null,
    options: Array.isArray(e.options) ? e.options.slice(0, 2).map((o: any) => ({
      en: typeof o.en === "string" ? o.en.slice(0, 512) : null,
      translation: typeof o.translation === "string" ? o.translation.slice(0, 512) : null,
    })) : null,
    phase: e.phase ?? null, provider: e.provider ?? null, model: e.model ?? null,
    retainedFromHintId: e.retainedFromHintId ?? null,
    ackedAt: e.ackedAt ?? null,
    ackBasis: e.stage === "card_ack" || e.ackedAt != null ? "utterance_ack_not_revision_or_screen" : null,
  }));
  // Full events remain in private call metadata. Bound the extra worker input
  // (whose WHOLE snapshot already has a separate 150KB fail-closed ceiling).
  const result: typeof projected = [];
  let bytes = 2;
  for (let i = projected.length - 1; i >= 0; i--) {
    bytes += Buffer.byteLength(JSON.stringify(projected[i])) + 1;
    if (bytes > 12_000) break;
    result.unshift(projected[i]);
  }
  return result;
}
