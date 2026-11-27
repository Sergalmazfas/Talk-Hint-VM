import { secretarySpeechWords } from "../../shared/secretarySpeech";
import type { SecretaryEvidence } from "./secretaryReview";

const norm = (s: string) => s.normalize("NFKC").replace(/[’]/g, "'").replace(/\s+/g, " ").trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function countedSpeechWords(text: string, values: string[] = []) {
  let measured = text;
  for (const value of Array.from(new Set(values)).filter(Boolean).sort((a, b) => b.length - a.length)) {
    measured = measured.replace(new RegExp(`(^|[^\\p{L}])${escape(value)}(?:['’]s)?(?=$|[^\\p{L}])`, "giu"), "$1 ");
  }
  // Redaction placeholders are known excluded values, not invented proper names.
  measured = measured.replace(/\[(?:ENTITY|CONTACT|PERSON)_\d+\]/g, " ");
  return secretarySpeechWords(measured, "", true);
}
export function speechAudit(e: SecretaryEvidence, knownValues: string[] = []) {
  const plan: any = e.intakeSource?.plan;
  // Exact server-generated IVR dispatch markers are not spoken utterances.
  // Keep their original turn ids in the evidence; never renumber the transcript.
  const controlTurns = e.transcript.flatMap((t, turn) => t.speaker === "secretary" &&
    /^Катя нажала [0-9*#]+ \(команда отправлена(?:; принятие меню пока неизвестно)?\)\.$/.test(t.text)
    ? [turn] : []);
  const rows = e.transcript.flatMap((t, turn) => t.speaker === "secretary" && !controlTurns.includes(turn) ? [{
    turn, quote: t.text, words: countedSpeechWords(t.text, knownValues),
    overLimit: countedSpeechWords(t.text, knownValues) > 8,
  }] : []);
  const expected = e.purposeFirst?.expectedFirstPhrase ?? plan?.secretaryOpening?.firstPhrase ?? null;
  const matched = expected ? rows.find(r => norm(r.quote) === norm(expected)) : undefined;
  const first = rows[0];
  const longest = [...rows].sort((a, b) => b.words - a.words || a.turn - b.turn)[0] ?? null;
  const planItems = (plan?.sayAsk ?? e.points).map((quote: string, index: number) => {
    const kind = plan?.sayAsk ? "sayAsk" : e.pointKinds?.[index] ?? "unknown";
    return { index, kind, quote, words: countedSpeechWords(quote, knownValues),
      overLimit: ["sayAsk", "say", "ask"].includes(kind) ? countedSpeechWords(quote, knownValues) > 8 : null };
  });
  const frame = plan?.taskFrame ?? null;
  const boundaryText = frame ? JSON.stringify(frame.ownerBoundary) : null;
  return {
    version: 1 as const, source: "saved transcript, not audible audio", limit: 8,
    counting: "secretarySpeechWords with explicit confirmed values; not syllables or model estimates",
    excludedValues: knownValues, turns: rows, longest, overLimitCount: rows.filter(r => r.overLimit).length,
    controlTurns,
    firstPhrase: { expected, first: first?.quote ?? null, turn: first?.turn ?? null,
      status: !expected || !first ? "не проверено" : norm(first.quote) === norm(expected) ? "совпала" : "не совпала",
      matchedAt: matched?.turn ?? null,
       probeBeforeApproved: !!expected && !!first && norm(first.quote) !== norm(expected) &&
         /^(hi|hello)[, .!?]*(?:(hi|hello)[, .!?]*)?$/i.test(first.quote) },
    planItems,
    intake: {
      openingApproval: frame?.openingApproval ?? null,
      visit: frame?.visit ?? null,
      ownerBoundary: frame?.ownerBoundary ?? null,
      evidenceLimit: frame ? null : "Исторический план без taskFrame: не доказано, что владелец не сообщал рамку/день вне сохранённого плана.",
    },
    boundary: { text: boundaryText, status: boundaryText ? "требует смысловой проверки" : "не проверено",
       candidates: boundaryText && Array.isArray(frame?.ownerBoundary?.allowed) ?
         rows.filter(r => frame.ownerBoundary.allowed.some((b: unknown) => typeof b === "string" && b.length >= 8 && r.quote.includes(b))) : [],
      rule: "Совпадение времени не доказывает зачитывание рамки. Нужны цитата рамки, реплика и фактический предшествующий вопрос." },
  };
}
export type SpeechAudit = ReturnType<typeof speechAudit>;
