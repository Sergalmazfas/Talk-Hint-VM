import { performance } from "node:perf_hooks";
import { callPlanSchema, type CallPlan } from "../shared/callPlan";
import { planHash, PLAN_TTL_MS } from "./callPlans/store";

// A question ("Owner's name is ...?") is not a confirmed assertion.
const factKey = (s: string) => s.trim().toLowerCase().replace(/\.$/, "").replace(/\s+/g, " ");
const nameQuestion = (s: string) => /^(?:what is your (?:first |full )?name|what's your (?:first |full )?name|may i have your (?:first |full )?name|can i have your (?:first |full )?name)\??$/i.test(s.trim());
const nameKind = (s: string) => /\bfirst name\b/i.test(s) ? "first" : /\bfull name\b/i.test(s) ? "full" : "name";
type Turn = { speaker: string; text: string };
export type PlanReplyInput = {
  owner: string; callSid: string; goal: string; goalVersion: unknown;
  guest: string; history: Turn[]; now?: number;
};
export type ConfirmedPlanReply = {
  en: string; source: "confirmed_call_plan"; planId: string; planHash: string;
  factIndex: number; questionIndex: number; selectionMs: number;
};

/**
 * No fuzzy lookup or natural-language permission interpreter. This deliberately
 * supports only identity, not status/location/availability or other mutable facts.
 * Unknown grammar/policy/history goes to the existing Brain, never to a guess.
 * The instance belongs to ONE live stream; no per-user reusable answer cache.
 */
export class ConfirmedPlanReplies {
  private constructor(
    private readonly plan: CallPlan,
    private readonly binding: { owner: string; callSid: string; goalVersion: unknown },
    private readonly snapshot: { id: string; hash: string; expires: number; bound: number },
  ) {}

  static bind(raw: unknown, binding: { owner: string; callSid: string; goalVersion: unknown },
    now = Date.now()): ConfirmedPlanReplies | null {
    const s = raw as any;
    const parsed = callPlanSchema.safeParse(s?.plan);
    if (!parsed.success || parsed.data.executor !== "hint" || parsed.data.language !== "en" ||
        !binding.owner || !binding.callSid || typeof s?.id !== "string" || !s.id || s.hash !== planHash(parsed.data) ||
        s.ownerUserId !== binding.owner || s.callSid !== binding.callSid) return null;
    const created = Date.parse(s.createdAt), bound = Date.parse(s.boundAt), expires = Date.parse(s.expiresAt);
    if (!Number.isFinite(now) || !Number.isFinite(created) || !Number.isFinite(bound) || created > bound ||
        !Number.isFinite(expires) || expires > created + PLAN_TTL_MS ||
        bound > now || now >= expires || bound >= expires) return null;
    // Zod produces a detached copy: later mutations of the source cannot alter
    // the facts while retaining an old hash.
    return new ConfirmedPlanReplies(parsed.data, { ...binding },
      { id: s.id, hash: s.hash, expires, bound });
  }

  select(input: PlanReplyInput): ConfirmedPlanReply | null {
    const began = performance.now(), now = input.now ?? Date.now();
    const p = this.plan;
    if (!Number.isFinite(now) || input.owner !== this.binding.owner || input.callSid !== this.binding.callSid ||
        input.goalVersion !== this.binding.goalVersion || input.goal !== p.goal ||
        now < this.snapshot.bound || now >= this.snapshot.expires ||
        planHash(p) !== this.snapshot.hash || !nameQuestion(input.guest) ||
        p.disclosurePolicy.forbidden.length) return null;
    // A ban in free text may be broader than a keyword match. Do not attempt to
    // overrule it, even if it looks unrelated to identity.
    const candidates = p.expectedQuestions.map((qa, index) => ({ ...qa, index }))
      .filter(qa => nameQuestion(qa.q) && nameKind(qa.q) === nameKind(input.guest));
    if (candidates.length !== 1) return null;
    const qa = candidates[0], answer = qa.answer?.trim();
    if (!answer || answer.split(/\s+/).length > 10 || /[?!;\n]|\.\s+\S/.test(answer)) return null;
    const value = answer.replace(/\.$/, "");
    if (/^(?:unknown|unsure|unconfirmed|unspecified|anonymous|tbd|null|none|not (?:known|confirmed|provided|sure|available))$/i.test(value)) return null;
    // Names are never shortened. Unsupported scripts/answer wrappers fall back.
    if (!new RegExp("^[\\p{L}\\p{M}]+(?:[ '-][\\p{L}\\p{M}]+){0,7}$", "u").test(value)) return null;
    const labels = nameKind(qa.q) === "first" ? ["first name"] :
      nameKind(qa.q) === "full" ? ["full name"] : ["name", "first name", "full name"];
    const facts = labels.map(label => `Owner's ${label} is ${value}.`);
    const indices = p.ownerFacts.map((f, i) => facts.some(fact => factKey(f) === factKey(fact)) ? i : -1).filter(i => i >= 0);
    if (indices.length !== 1 || p.ownerFacts.some((f, i) =>
      i !== indices[0] && /\bname\b/i.test(f)) ||
      p.unknowns.some(f => /\bname\b/i.test(f)) ||
      !p.disclosurePolicy.allowed.some(f => factKey(f) === factKey(p.ownerFacts[indices[0]]))) return null;
    // Only context-neutral greetings are independently understood here.
    // sayAsk is arbitrary untrusted text: even an EXACT prepared phrase can
    // correct a name, answer the question, or withdraw disclosure permission.
    // A shown hint is NOT evidence that the owner said it.
    if (input.history.some(t => !["Owner", "Guest"].includes(t.speaker) ||
      !/^(?:hello|hi|good morning|good afternoon|good evening)[.!]?$/i.test(t.text.trim()))) return null;
    return { en: answer, source: "confirmed_call_plan", planId: this.snapshot.id,
      planHash: this.snapshot.hash, factIndex: indices[0], questionIndex: qa.index,
      selectionMs: performance.now() - began };
  }
}
