/** Deterministic telephone rules (Walmart call, 27.12.2026). Text evidence only. */
import { departmentGreeting } from "./openingDecision";

const AI_MARKER = /\b(?:AI|automated|virtual|digital)\s+(?:\w+\s+)?(?:agent|assistant|operator)\b|искусственн\w* интеллект|виртуальн\w* (?:помощник|оператор|ассистент)/i;
const STOCK_OFFER = /\bcheck(?:ing)?\b.{0,40}\b(?:inventory|availability|stock|pric\w*|order)\b|\b(?:inventory|availability|stock|pricing)\b|\bhelp (?:you )?with (?:your|an) order\b|налич|стоимост|цен[уы]|заказ/i;
/** A store's automated assistant that offers to check availability, price or an order. */
export const aiStockOffer = (text: string) => AI_MARKER.test(text) && STOCK_OFFER.test(text);
/** The assistant offered it and no person has introduced themselves since. */
export function aiOperatorActive(guestTurns: string[]) {
  const at = guestTurns.findIndex((_, i) => aiStockOffer(guestTurns.slice(0, i + 1).join(" ")));
  return at >= 0 && !guestTurns.slice(at + 1).some(t =>
    !AI_MARKER.test(t) && (departmentGreeting(t) || /\bthis is [a-z]+|\bspeaking\b/i.test(t)));
}

export const AI_OPERATOR_POLICY = "AI store operator policy (overrides the FIRST PHRASE rule and the no-SMS rule, only for this): " +
  "you are talking to the store's automated assistant and it offers to check availability, price or an order. " +
  "Ask IT the authorized question first, naming the product from the task, for example: " +
  "\"Is [product] in stock at this store, and what's the price?\" Do not ask to be connected yet. " +
  "Ask for a person only if it says it cannot answer or its answer does not cover the question. " +
  "If it offers to text a link to the number you are calling from, answer \"Yes, please send it\", " +
  "unless the approved task forbids text messages. If a real person answers instead, this policy no longer applies. Never give another number, and never claim the text arrived.";

export const DEPARTMENT_ANSWERED_POLICY = "A live department employee has just answered after the transfer or hold. " +
  "Reply NOW: one short introduction and the authorized question. Do not stay silent and do not wait for a personal name.";

const REFUSED = /\b(?:(?:unable|not able) to|can(?:'|’)?t|cannot) (?:connect|transfer) (?:you|your call)\b|\b(?:try(?: calling)?|call(?: us)?) (?:back|again)(?: a (?:bit|little))? (?:later|at a later time)\b|\b(?:try|call)(?: us)? (?:back |again )later\b/i;
/** The other side gives up on connecting. High call volume with "please hold" is NOT a refusal. */
export function connectionRefused(text: string): boolean {
  const all = text.trim();
  if (!all || /\b(?:please (?:hold|stay|remain|wait)|stay on the line|remain on the line|next available|will be with you|be right with you|press|dial)\b/i.test(all)) return false;
  return all.split(/(?<=[.!?])\s+/).some(sentence => REFUSED.test(sentence) &&
    !/^\s*(?:if|in case)\b|\bif (?:we|you|the call)\b|\?\s*$|\bbut (?:I|we) can\b/i.test(sentence));
}
export const transcriptRefused = (turns: { role?: string; speaker?: string; text: string }[]) =>
  turns.filter(t => !/^(?:secretary|agent|assistant)$/i.test(t.speaker ?? t.role ?? ""))
    .slice(-2).some(t => connectionRefused(t.text));
export const REFUSED_SUMMARY = "Отдел не ответил, предложено перезвонить позже.";

const language = (text: string) => /[а-яё]/i.test(text) ? "ru" :
  /[¿¡]|\b(?:hola|gracias|está|todavía)\b/i.test(text) ? "es" : "en";
export function refusalFarewell(heard: string) {
  return { ru: "Хорошо, поняла. Спасибо, до свидания.", es: "De acuerdo, entiendo. Gracias, adiós.",
    en: "Okay, I understand. Thank you, goodbye." }[language(heard)];
}
export const stillThereQuestion = (text: string) =>
  /\bare you (?:still )?(?:there|with me|on the line)\b|\bcan you hear me\b|\bstill there\?|вы (?:ещ[её] )?(?:тут|здесь|на линии|слышите)|sigue ah[ií]/i.test(text);
export function presenceReply(heard: string, asked: boolean) {
  const l = language(heard);
  if (asked) return { ru: "Да, я здесь.", es: "Sí, sigo aquí.", en: "Yes, I'm still here." }[l];
  return { ru: "Я на линии.", es: "Sigo en la línea.", en: "I'm still on the line." }[l];
}

export type SecretaryCallFacts = {
  disconnectionReason: string | null; durationSeconds: number | null;
  /** Longest stretch with no speech from either side, from provider word clocks. */
  longestSilenceSeconds: number | null; departmentUnavailable: boolean;
};
export function secretaryCallFacts(turns: { speaker?: string; role?: string; text: string }[],
  provider?: any): SecretaryCallFacts {
  const duration = Number.isFinite(provider?.duration_ms) ? provider.duration_ms / 1000 : null;
  const spans = (Array.isArray(provider?.transcript_object) ? provider.transcript_object : [])
    .map((t: any) => [t?.words?.[0]?.start, t?.words?.at?.(-1)?.end])
    .filter(([a, b]: number[]) => Number.isFinite(a) && Number.isFinite(b))
    .sort((a: number[], b: number[]) => a[0] - b[0]);
  let longest: number | null = null, end: number | null = null;
  for (const [a, b] of spans) {
    if (end !== null) longest = Math.max(longest ?? 0, a - end);
    end = Math.max(end ?? 0, b);
  }
  if (end !== null && duration !== null) longest = Math.max(longest ?? 0, duration - end);
  const reason = provider?.disconnection_reason;
  return {
    disconnectionReason: typeof reason === "string" && /^[a-z0-9_]{1,80}$/i.test(reason) ? reason : null,
    durationSeconds: duration === null ? null : Math.round(duration),
    longestSilenceSeconds: longest === null ? null : Math.round(Math.max(0, longest)),
    departmentUnavailable: transcriptRefused(turns),
  };
}
export function secretaryCallFactLines(facts: SecretaryCallFacts | undefined): string[] {
  if (!facts) return [];
  return [
    ...(facts.departmentUnavailable ? [`Итог: ${REFUSED_SUMMARY.replace(/^О/, "о")}`] : []),
    `Конец звонка (Retell disconnection_reason): ${facts.disconnectionReason ?? "не получен"}.`,
    `Самая длинная пауза без речи (ожидание): ${facts.longestSilenceSeconds === null ? "не измерено" : `${facts.longestSilenceSeconds} с`}.`,
  ];
}
