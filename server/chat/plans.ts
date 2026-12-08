import { callPlanSchema, checklistCallPlan, secretaryInstruction, type CallPlan } from "../../shared/callPlan";
import { confirmedHintOwnerFacts } from "../../shared/hintOwnerFacts";
import { planHash } from "../callPlans/store";
import { ChatError } from "./contracts";
import type { IntakeAssessment, IntakeWarning } from "./intake";
import { PlanValidationError, planValidation } from "./planValidation";
import { taskFrameFacts } from "../../shared/taskFrame";
import { withHintTarget } from "../callPlans/target";

/** A model may propose data, never approve it or acquire a dialing capability. */
export type ChatPlanAction = {
  plan: CallPlan;
  planHash: string;
  status: "proposed" | "confirmed";
  intake?: IntakeAssessment;
  warnings?: IntakeWarning[];
  voiceReadback?: { offset: number; length: number };
  /** Server-stamped transport boundary; never part of the model's plan or its hash. */
  voiceTransport?: "agata";
  result?: { id?: string; status?: string; expiresAt?: string; taskId?: string };
};
export function proposedPlan(raw: unknown, history: { role?: string; text: string }[] = []): ChatPlanAction {
  const parsed = callPlanSchema.safeParse(raw);
  if (!parsed.success) throw new PlanValidationError(planValidation("schema", parsed.error.issues));
  const checklist = checklistCallPlan(parsed.data);
  let plan = withHintTarget(checklist, history);
  if (plan.executor === "hint") {
    const ownerSources = [
      ...history.filter(m => m.role === "user").map(m => m.text),
      ...plan.ownerFacts,
    ];
    const verifiedFacts = confirmedHintOwnerFacts(plan.ownerAnswerFacts, ownerSources);
    if (verifiedFacts.length || plan.ownerAnswerFacts !== undefined) {
      plan = callPlanSchema.parse({ ...plan, ownerAnswerFacts: verifiedFacts });
    }
  }
  if (plan !== checklist) {
    const targeted = callPlanSchema.safeParse(plan);
    if (!targeted.success) throw new PlanValidationError(planValidation("schema", targeted.error.issues));
    plan = targeted.data;
  }
  if (!plan.sayAsk.length) {
    plan = callPlanSchema.parse({ ...plan, sayAsk: [plan.goal.slice(0, 500)] });
  }
  if (plan.executor === "secretary" && !plan.secretaryOpening) {
    const firstPhrase = plan.sayAsk[0] || plan.goal.slice(0, 500);
    const recipientFact = plan.ownerFacts.find(f => /^(?:Адресат|Получатель|Recipient|Company|Компания):/i.test(f));
    const recipient = recipientFact ? recipientFact.replace(/^[^:]+:\s*/, "").trim().slice(0, 450) : "Получатель";
    plan = callPlanSchema.parse({
      ...plan,
      secretaryOpening: { firstPhrase, recipient: recipient || "Получатель", address: null, phoneSource: null },
    });
  }
  if (plan.executor === "secretary" && plan.secretaryOpening) {
    const o = plan.secretaryOpening;
    // Existing iOS renders these signed fields; no unknown native field is needed to read the card.
    const presented = callPlanSchema.safeParse({ ...plan,
      sayAsk: [o.firstPhrase, ...plan.sayAsk.filter(s => s !== o.firstPhrase)],
      ownerFacts: [...plan.ownerFacts,
        `Адресат: ${o.recipient}`, `Адрес: ${o.address ?? "неизвестно"}`,
        `Источник номера: ${o.phoneSource ?? "неизвестно"}`].filter((s, i, all) => all.indexOf(s) === i),
    });
    if (!presented.success) throw new PlanValidationError(planValidation("schema", presented.error.issues));
    plan = presented.data;
  }
  if (plan.executor === "secretary" && plan.taskFrame) {
    const p = plan.taskFrame.preparation;
    const waived = p?.essentialFacts.filter(f => f.state !== "known").map(f => `${f.label}: ${f.state}`) ?? [];
    const first = p?.recipientFirstQuestions ?? [];
    const presented = callPlanSchema.safeParse({ ...plan,
      unknowns: Array.from(new Set([...plan.unknowns, ...waived,
        ...first.filter(q => q.status !== "known").map(q => `${q.question}: ${q.status}`)])),
      ownerFacts: [...plan.ownerFacts,
      ...first.filter(q => q.status === "known").map(q => `${q.question}: ${q.evidence}`),
      ...first.filter(q => q.status === "ownerSkip").map(q => `Владелец пропустил уточнение «${q.question}»: ${q.evidence}`),
      ...first.filter(q => q.status === "notNeeded").map(q => `Не требуется для цели: ${q.question}; ${q.evidence}`),
      ...(p?.proceedWithout ? [`Владелец разрешил уточнить без данных: ${p.proceedWithout}`] : []),
      ...taskFrameFacts(plan.taskFrame)].filter((s, i, all) => all.indexOf(s) === i) });
    if (!presented.success) throw new PlanValidationError(planValidation("schema", presented.error.issues));
    plan = presented.data;
  }
  if (!plan.sayAsk.length) throw new ChatError("PLAN_CHECKLIST_REQUIRED", 422);
  // Do not truncate or silently discard restrictions to fit Secretary's existing limit.
  if (plan.executor === "secretary") {
    if (!plan.targetPhone || !/^\+1\d{10}$/.test(plan.targetPhone))
      throw new ChatError("SECRETARY_PHONE_REQUIRED", 422);
    try { secretaryInstruction(plan); }
    catch { throw new ChatError("SECRETARY_PLAN_TOO_LONG", 422); }
  }
  return { plan, planHash: planHash(plan), status: "proposed" };
}

export interface ChatPlanBackend {
  saveHint(owner: string, requestId: string, plan: CallPlan): Promise<ChatPlanAction["result"]>;
  reviewSecretary(owner: string, plan: CallPlan, source?: { conversationId: string; messageId: string }): Promise<{
    phoneNumber: string; instruction: string; confirmationToken: string;
  }>;
}
/** Reuse existing storage and the native review authorization. No dialer import. */
export const nativePlanBackend: ChatPlanBackend = {
  async saveHint(owner, requestId, plan) {
    const { callPlans } = await import("../callPlans/runtime");
    const result = await (await callPlans()).save(owner, requestId, { ...plan, intakeOrigin: "app_chat" });
    return { id: result.id, status: result.status, expiresAt: new Date(result.expiresAt).toISOString() };
  },
  async reviewSecretary(owner, plan, source) {
    const instruction = secretaryInstruction(plan);
    const { signSecretaryConfirmation } = await import("../secretary/confirmation");
    return { phoneNumber: plan.targetPhone!, instruction,
      confirmationToken: signSecretaryConfirmation(owner, instruction, source) };
  },
};
