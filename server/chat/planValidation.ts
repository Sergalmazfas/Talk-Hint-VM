import type { ZodIssue } from "zod";
import { ChatError } from "./contracts";
import type { CallPlan } from "../../shared/callPlan";
import { taskFrameSchema } from "../../shared/taskFrame";
import { isDeepStrictEqual } from "node:util";
import type { TaskQuestionIssue } from "./taskIntake";

export type PlanValidation = {
  phase: "json" | "schema" | "intake";
  issues: ({ path: string; code: string; maximum?: number; minimum?: number; keys?: string[] }
    & Partial<Pick<TaskQuestionIssue, "reason" | "reasons" | "wordCount" | "questionCount">>)[];
  issueCount: number;
};
// Never log Zod messages/received values/arbitrary property names: these may contain PII.
const safeFields = new Set(["goal", "ownerFacts", "sayAsk", "expectedQuestions", "q", "answer",
  "unknowns", "disclosurePolicy", "allowed", "forbidden", "language", "executor", "voicemail",
  "targetPhone", "intakeOrigin", "intake", "plan", "action", "destination", "requiresIdentity",
  "answers", "field", "state", "evidence", "taskFrame", "visit", "dates", "localTime", "timeZone",
  "approximate", "ownerBoundary", "mode", "reportOnly", "timeWindows", "from", "to", "reportBack",
  "openingApproval", "kind"]);
export class PlanValidationError extends ChatError {
  constructor(public validation: PlanValidation) {
    super(validation.phase === "intake" ? "INVALID_INTAKE_ASSESSMENT" : "INVALID_CALL_PLAN", 422);
  }
}
export function planValidation(phase: PlanValidation["phase"], issues?: ZodIssue[]): PlanValidation {
  return { phase, issueCount: issues?.length ?? 1, issues: issues ? issues.slice(0, 24).map(issue => {
    const item: PlanValidation["issues"][number] = {
      path: issue.path.map(p => typeof p === "number" ? String(p) : safeFields.has(String(p)) ? p : "[unknown]").join(".") || "$",
      code: issue.code,
    };
    if ("maximum" in issue && typeof issue.maximum === "number") item.maximum = issue.maximum;
    if ("minimum" in issue && typeof issue.minimum === "number") item.minimum = issue.minimum;
    if ("keys" in issue && Array.isArray(issue.keys))
      item.keys = Array.from(new Set(issue.keys.map(k => safeFields.has(k) ? k : "[unknown]")));
    return item;
  }) : [{ path: "$", code: "invalid_json_object" }] };
}
/** A format correction is not permission to redirect a call or remove prohibitions. */
export function protectCorrection(originalArguments: string, corrected: CallPlan) {
  let original: any;
  try { original = JSON.parse(originalArguments); } catch { return; }
  if (!original || typeof original !== "object") return;
  if (original.plan && !original.goal) original = original.plan;
  const issues: PlanValidation["issues"] = [];
  for (const field of ["targetPhone", "executor", "language", "voicemail"] as const) {
    const old = original[field];
    const valid = field === "targetPhone" ? typeof old === "string" && /^\+[1-9]\d{6,14}$/.test(old)
      : field === "executor" ? ["hint", "secretary"].includes(old)
      : field === "language" ? ["en", "ru", "es", "kk", "uk"].includes(old) : ["leave", "skip"].includes(old);
    if (valid && old !== corrected[field]) issues.push({ path: field, code: "changed_during_format_correction" });
  }
  const bans = original.disclosurePolicy?.forbidden;
  if (original.secretaryOpening?.firstPhrase &&
    original.secretaryOpening.firstPhrase !== corrected.secretaryOpening?.firstPhrase)
    issues.push({ path: "secretaryOpening.firstPhrase", code: "changed_during_format_correction" });
  // A format repair is not a new owner decision. Never widen or discard the signed task frame.
  if (original.taskFrame && JSON.stringify(taskFrameSchema.safeParse(original.taskFrame).data) !== JSON.stringify(corrected.taskFrame))
    issues.push({ path: "taskFrame", code: "changed_during_format_correction" });
  const normalized = (s: string) => s.replace(/\s+/g, " ").trim();
  if (Array.isArray(bans) && bans.some(b => typeof b === "string" && normalized(b)
    && !normalized(corrected.disclosurePolicy.forbidden.join(" ")).includes(normalized(b))))
    issues.push({ path: "disclosurePolicy.forbidden", code: "removed_during_format_correction" });
  if (issues.length) throw new PlanValidationError({ phase: "schema", issues, issueCount: issues.length });
}
/** Sent back only to the model that just proposed the data; never a privileged tool. */
export function correctionFeedback(validation: PlanValidation) {
  const target = validation.issues.find(i => i.code === "bundled_questions" && /^sayAsk\.\d+$/.test(i.path));
  return JSON.stringify({ error: "PLAN_NOT_CREATED", validation,
    ...(target ? { repairScope: { field: "sayAsk", index: Number(target.path.split(".")[1]),
      allowSplit: true, preserveOtherItemsAndFields: true, preserveIntake: true },
      targetedInstruction: "Change ONLY this sayAsk item; you may replace it with one or more short items. Keep every preceding/following item and ALL other fields, including intake, EXACTLY unchanged. Do not discard facts or constraints. If that requires changing other fields, ask the owner instead." } : {}),
    instruction: "Correct SAME full plan with propose_call_plan ONCE. Flat fields; optional sibling intake. sayAsk<=15x500 chars; plan<=12000. For bundled_questions split into ONE-question items; aim around 8 words excluding names,numbers,codes,amounts,addresses,email, never reject/truncate for length alone. Boundary/deadline/no-payment facts stay SILENT in taskFrame/ownerFacts. expectedQuestions.answer=short supported speech ONLY if asked; unknown=null. Keep conditions, not long explanations. Speak ABOUT owner, never I/we will arrive. Keep EXACT agreed first phrase and taskFrame unchanged. Preserve facts, corrections, bans, recipient/phone/executor/language. Add no questions/facts or permissions. Respect the remaining question budget; at zero preserve unknowns in the review card, never refuse it for missing details. Never truncate." });
}
export type SayAskRepairScope = { plan: CallPlan; index: number; intake: unknown };
/** A local repair may split its ONE item, never rewrite neighbours, facts or permissions. */
export function protectSayAskRepair(scope: SayAskRepairScope, corrected: CallPlan, intake: unknown) {
  const { sayAsk: before, ...originalFields } = scope.plan;
  const { sayAsk: after, ...correctedFields } = corrected;
  const issues: PlanValidation["issues"] = [];
  for (const key of Array.from(new Set([...Object.keys(originalFields), ...Object.keys(correctedFields)]))) {
    if (!isDeepStrictEqual((originalFields as any)[key], (correctedFields as any)[key]))
      issues.push({ path: safeFields.has(key) || key === "secretaryOpening" ? key : "$",
        code: "changed_outside_repair_target" });
  }
  if (!isDeepStrictEqual(scope.intake, intake))
    issues.push({ path: "intake", code: "changed_outside_repair_target" });
  const prefix = before.slice(0, scope.index), suffix = before.slice(scope.index + 1);
  if (scope.index < 0 || scope.index >= before.length || after.length < before.length ||
      !isDeepStrictEqual(after.slice(0, prefix.length), prefix) ||
      (suffix.length && !isDeepStrictEqual(after.slice(-suffix.length), suffix)))
    issues.push({ path: "sayAsk", code: "changed_outside_repair_target" });
  if (issues.length) throw new PlanValidationError({ phase: "schema", issues, issueCount: issues.length });
}
export function planFailureText(language: string, validation: PlanValidation, code = "INVALID_CALL_PLAN"): string {
  const over = validation.issues.find(i => i.code === "too_big" && i.path === "sayAsk");
  const lang = language.toLowerCase().split(/[-_]/)[0];
  const texts: Record<string, string> = {
    ru: `Не удалось создать карточку: ${over ? "в плане больше 15 пунктов." : "план не прошёл проверку формата."} Поручение Кате не передано, звонок не создан; план Hint не сохранён. Переписка сохранена. Код: INVALID_CALL_PLAN.`,
    en: "The plan card could not be created: plan validation failed. No Secretary task/call was created and no Hint plan was saved. Your conversation is preserved. Code: INVALID_CALL_PLAN.",
    es: "No se pudo crear la tarjeta: el plan no pasó la validación. No se creó ninguna tarea ni llamada y no se guardó el plan Hint. La conversación se conserva. Código: INVALID_CALL_PLAN.",
    kk: "Жоспар тексеруден өтпеді, карточка жасалмады. Тапсырма берілмеді, қоңырау жасалмады, Hint жоспары сақталмады. Хат алмасу сақталды. Код: INVALID_CALL_PLAN.",
    uk: "Не вдалося створити картку: план не пройшов перевірку. Доручення й дзвінок не створено, план Hint не збережено. Листування збережено. Код: INVALID_CALL_PLAN.",
  };
  const safeCode = ["INVALID_CALL_PLAN", "INVALID_INTAKE_ASSESSMENT", "MODEL_REQUEST_FAILED",
    "MODEL_RESPONSE_INCOMPLETE", "GENERATION_INTERRUPTED", "INVALID_PLAN_PROPOSAL", "CHAT_TOOL_LIMIT"].includes(code) ? code : "INVALID_CALL_PLAN";
  return (texts[lang] ?? texts.en).replace("INVALID_CALL_PLAN", safeCode);
}
