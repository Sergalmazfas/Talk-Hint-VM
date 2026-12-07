/** One usage candidate per real card, NOT one per streaming revision. Prefix-only
 * cards have unknown text for usage scoring: two generic words are not proof. */
export function hintUsageSnapshots(events: any[]) {
  const cards = new Map<string, any>();
  for (const e of events) {
    // A rejected streamed candidate is not a usable hint; a later successful
    // repair re-adds this same slot. Restoring an old card is not a new hint.
    if (e.stage === "card_rejected") { cards.delete(e.hintId ?? e.attemptId); continue; }
    if (e.stage !== "card_sent") continue;
    const id = e.attemptId as string;
    const old = cards.get(id);
    if (!old || e.englishComplete) cards.set(id, {
      hintId: id, utteranceId: e.utteranceId,
      sentAt: old?.englishComplete && old.text === e.text ? old.sentAt : e.at,
      text: e.englishComplete ? e.text : undefined,
      englishComplete: !!e.englishComplete, phase: e.phase, outcome: "sent" as const,
      translation: typeof e.translation === "string" ? e.translation : null,
      options: e.options ?? null, hintRevision: e.hintRevision ?? null,
      epoch: e.epoch ?? null, sourceTurnIndex: e.sourceTurnIndex ?? null,
    });
  }
  return Array.from(cards.values()).map(card => {
    const ack = events.find(e => e.utteranceId === card.utteranceId &&
      (e.stage === "card_ack" || e.stage === "card_sent" && e.ackedAt != null));
    return { ...card, utteranceAcknowledgement: ack ? {
      at: ack.stage === "card_ack" ? ack.at : ack.ackedAt,
      basis: "utterance_ack_not_revision_or_screen", hintRevision: null,
    } : null };
  }).sort((a, b) => a.sentAt - b.sentAt);
}
