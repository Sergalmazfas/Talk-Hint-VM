import type { CallPlan } from "../../shared/callPlan";

type Evidence = { role?: string; text: string };
/** Formatting only. No locale/country inference except an explicit NANP number. */
export function hintPhone(raw: string) {
  const digits = raw.replace(/\D/g, "");
  if (raw.trim().startsWith("+") && /^[1-9]\d{6,14}$/.test(digits)) return "+" + digits;
  if (/^1\d{10}$/.test(digits)) return "+" + digits;
  if (/^[2-9]\d{9}$/.test(digits)) return "+1" + digits;
  return undefined;
}
const numbers = (text: string) => Array.from(text.matchAll(/\+?\d[\d ()\u00a0.-]{7,23}\d/g))
  .map(m => ({ phone: hintPhone(m[0]), before: text.slice(Math.max(0, m.index! - 100), m.index) }))
  .filter((m): m is { phone: string; before: string } => !!m.phone);
const own = /\b(?:my(?:\s+own)?|owner(?:'s)?|personal)\s+(?:(?:mobile|phone|contact|account)\s+)*(?:number|phone)\b|(?:мой|моя|личный)\s+(?:собственн(?:ый|ая)\s+)?(?:номер|телефон)|номер\s+(?:владельца|моего\s+(?:телефона|аккаунта))/gi;
const recipient = /\b(?:support|recipient|destination)\s*(?:(?:phone|contact)\s*)?(?:number|phone)\b|номер\s+(?:поддержки|адресата)|(?:позвонить|позвони|звонить|набрать|набирать|вот\s+номер)|\b(?:call|dial)\b/gi;
const last = (pattern: RegExp, text: string) => Array.from(text.matchAll(pattern)).at(-1)?.index ?? -1;

/** Fill ONLY a missing recipient, before card/hash/approval. Never rewrite a
 * saved approved plan, choose between recipients, or infer from owner profile.
 * A labeled quote is evidence of the dial target, not proof the business is open
 * or that a public number is still current. */
export function withHintTarget(plan: CallPlan, history: Evidence[] = []): CallPlan {
  if (plan.executor !== "hint" || plan.targetPhone) return plan;
  const sources = [plan.goal, ...plan.ownerFacts];
  const texts = [...sources, ...history.map(t => t.text)];
  const ownerPhones = new Set((plan.ownerAnswerFacts ?? []).filter(f => f.kind === "phone")
    .map(f => hintPhone(f.value)).filter(Boolean));
  for (const text of texts) for (const n of numbers(text))
    if (last(own, n.before) > last(recipient, n.before)) ownerPhones.add(n.phone);
  const targets = new Set<string>();
  // Conversation history can EXCLUDE the owner's phone, never nominate an
  // unrelated old recipient absent from the current proposed task.
  for (const text of sources) for (const n of numbers(text)) {
    if (ownerPhones.has(n.phone) || last(recipient, n.before) < 0 ||
      last(own, n.before) > last(recipient, n.before) ||
      /(?:do not|don't|never|не)\s+(?:call|dial|звонить|звони|позвони|набирать|набрать)(?=\s|[.,;:!?]|$)/i.test(n.before) ||
      /\b(?:password|pin|otp|card|bank account|routing)\b|парол|номер\s+(?:карт|сч[её]т)/i.test(n.before)) continue;
    targets.add(n.phone);
  }
  return targets.size === 1 ? { ...plan, targetPhone: Array.from(targets)[0] } : plan;
}
