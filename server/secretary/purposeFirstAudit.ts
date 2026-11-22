import { approvedTelephonePlan, identityQuestion } from "./purposeFirst";

const normalized = (s: string) => s.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
/** Text audit is NOT proof of audible playback, or of why the remote person hung up. */
export function purposeFirstAudit(instruction: string, turns: { speaker: string; text: string }[],
  end?: { reason?: string; durationMs?: number }) {
  const expected = approvedTelephonePlan(instruction)?.secretaryOpening?.firstPhrase ?? null;
  const firstGuest = turns.find(t => ["guest", "user"].includes(t.speaker) && t.text.trim())?.text ?? "";
  const askedIdentity = identityQuestion(firstGuest) ?? null;
  const first = turns.find(t => ["secretary", "agent"].includes(t.speaker) && t.text.trim())?.text ?? null;
  const actual = first ? normalized(first) : null, wanted = expected ? normalized(expected) : null;
  const prefix = actual && wanted ? actual.indexOf(wanted) : -1;
  const exact = actual && wanted ? actual === wanted : null;
  const extraBeforePurpose = prefix >= 0 ? prefix > 0 : null;
  const reason = end?.reason ?? null;
  const who = reason === "user_hangup" ? "other_party" :
    reason === "agent_hangup" ? "secretary" : null;
  return {
    expectedFirstPhrase: expected, firstTranscriptText: first, exactTextMatch: exact,
    firstGuestIdentityQuestion: askedIdentity,
    extraBeforePurpose, audiblePlaybackVerified: null,
    evidenceKind: "saved_transcript_not_audio",
    ending: { providerReason: reason, initiator: who,
      durationMs: Number.isFinite(end?.durationMs) && end!.durationMs! >= 0 ? end!.durationMs : null,
      causeOfHangup: null },
    // A review proposal, never a product mutation or an automatic call.
    improvement: exact === false && !askedIdentity ? {
      id: "opening-match", ownerDecision: "pending",
      text: "opening-match — да/нет: убрать отклонение от утверждённой первой фразы",
      evidence: { expected, actual: first },
    } : null,
  };
}
