import type { SecretaryEvidence } from "./secretaryReview";

const fold = (s: string) => s.toLocaleLowerCase("ru").replace(/ё/g, "е");
const words = (s: string) => fold(s).match(/[a-zа-я0-9]+/g) ?? [];
const canonical = (s: string) => words(s).join(" ");
const conditional = /\b(?:if|unless|provided|assuming)\b|in case|если|при условии|в случае|\bsi\b/i;
const shortReply = /^(?:(?:yes|yeah|yep|sure|ok|okay|no|да|нет|конечно|sí|claro)[\s,.!?]*)+$/i;

/** Full mixed-speaker transcript indices, NEVER secretary-only indices. */
export function numberedTranscript(e: Pick<SecretaryEvidence, "transcript">) {
  return e.transcript.map((row, turn) => ({ ...row, turn }));
}
export function conditionalAnswerContexts(e: Pick<SecretaryEvidence, "transcript">) {
  return e.transcript.flatMap((row, turn) => {
    if (row.speaker !== "guest" || !shortReply.test(row.text.trim())) return [];
    const preceding = e.transcript.slice(0, turn).findLastIndex(t => t.speaker === "secretary");
    if (preceding < 0 || !conditional.test(e.transcript[preceding].text)) return [];
    return [{ turn, quote: row.text, questionTurn: preceding, questionQuote: e.transcript[preceding].text,
      limitation: "Условный ответ: подтверждает только ответ внутри этого условия, не наличие предмета/договорённости." }];
  });
}
export function losesAnswerCondition(row: { turn: number; text: string }, e: SecretaryEvidence) {
  return conditionalAnswerContexts(e).some(c => c.turn === row.turn) && !conditional.test(row.text);
}
function activeStandards(e: SecretaryEvidence) {
  const change = e.deploymentAssignment?.change;
  return [
    ...(e.currentReviewCard?.criteria ?? []).map(c => ({ id: c.id, text: c.text })),
    ...(change ? [{ id: change.id, text: change.hypothesis }, { id: `${change.id}:after`, text: change.after },
      ...Object.entries(change.checks).flatMap(([role, checks]) =>
        checks.map((text, i) => ({ id: `${role}:${i}`, text })))] : []),
  ];
}
/** Conservative deterministic guard. Paraphrases still require independent semantic QA. */
export function repeatsCurrentStandard(proposal: { id: string; text: string }, e: SecretaryEvidence) {
  const normalized = canonical(proposal.text);
  return activeStandards(e).some(c => {
    if (canonical(c.id) === canonical(proposal.id) || canonical(c.text) === normalized) return true;
    const a = new Set(words(c.text).filter(w => w.length > 3).map(w => w.slice(0, 5)));
    const b = new Set(words(proposal.text).filter(w => w.length > 3).map(w => w.slice(0, 5)));
    const shared = Array.from(b).filter(w => a.has(w)).length;
    if (a.size >= 3 && b.size >= 3 && shared / Math.min(a.size, b.size) >= .85) return true;
    // Catch the observed DATE/VISIT-DATE paraphrase without rejecting every
    // new proposal merely related to dates (e.g. timezone verification).
    const dateRule = /день|дат[ауые]|date|\bday\b/i.test(c.text) && /визит|врем|visit|time|arrival/i.test(c.text);
    const simpleDateRestatement = /(?:день|дат[ауые]|date|\bday\b)/i.test(proposal.text) &&
      /визит|врем|visit|arrival/i.test(proposal.text) &&
      !words(proposal.text).some(w => !/^(день|дат|визит|врем|уточн|спрос|запра|сбор|перед|звон|при|для|обяз|нуж|всег|ука|треб|если|в|и|до|на|с|по|к|чтоб|без|не|day|date|visit|time|ask|collect|require|before|call|when|is|a|the|for|of|at|to|owner|arrival|confirm)/.test(w));
    return dateRule && simpleDateRestatement;
  });
}

const repeatClaim = /\s*(?<![а-яa-z])(дважды|два раза|2 раза|трижды|три раза|3 раза|несколько раз|twice|three times)(?![а-яa-z])/i;
/** "Refused twice" needs that many secretary turns containing the cited words. */
export function dropUnprovenRepeats(letter: any, transcript: SecretaryEvidence["transcript"]) {
  if (!letter || typeof letter !== "object") return letter;
  const check = (row: any, key: "text" | "fact") => {
    const match = typeof row?.[key] === "string" ? repeatClaim.exec(row[key]) : null;
    if (!match) return row;
    const needed = /три|трижды|3|three/i.test(match[1]) ? 3 : 2;
    const quote = canonical(String(row.quote ?? ""));
    const seen = quote ? transcript.filter(t => t.speaker === "secretary" && canonical(t.text).includes(quote)).length : 0;
    return seen >= needed ? row : { ...row, [key]: `${row[key].replace(repeatClaim, "").trim()} (число повторов не подтверждено)` };
  };
  return { ...letter,
    ...(Array.isArray(letter.learned) ? { learned: letter.learned.map((r: any) => check(r, "text")) } : {}),
    ...(letter.broken ? { broken: check(letter.broken, "text") } : {}),
    ...(letter.improvement ? { improvement: check(letter.improvement, "text") } : {}),
    ...(Array.isArray(letter.planFact) ? { planFact: letter.planFact.map((r: any) => check(r, "fact")) } : {}),
  };
}

/** Presentation object only: provider raw/document text is retained unchanged. */
export function normalizeCompactLetter(value: any) {
  if (!value || typeof value !== "object" || typeof value.improvement?.id !== "string") return value;
  return { ...value, improvement: { ...value.improvement, id: value.improvement.id.trim().toUpperCase() } };
}
