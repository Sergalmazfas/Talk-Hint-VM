import type { ZodIssue } from "zod";
import { ChatError } from "./contracts";
import type { CallPlan } from "../../shared/callPlan";
import { taskFrameSchema } from "../../shared/taskFrame";

export type PlanValidation = {
  phase: "json" | "schema" | "intake";
  issues: { path: string; code: string; maximum?: number; minimum?: number; keys?: string[] }[];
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
  return JSON.stringify({ error: "PLAN_NOT_CREATED", validation,
    instruction: "Correct SAME full plan with propose_call_plan ONCE. Flat fields; optional sibling intake. sayAsk<=15x500 chars; plan<=12000. For bundled_questions split into ONE-question items, each <=8 words excluding names,numbers,amounts,addresses,email. Boundary/deadline/no-payment facts stay SILENT in taskFrame/ownerFacts. expectedQuestions.answer=spoken <=8 words ONLY if asked, not meta-instructions or owner callback; unknown=null. Keep conditions, not long explanations. Speak ABOUT owner, never I/we will arrive. Keep EXACT agreed first phrase and taskFrame unchanged. Preserve facts, corrections, bans, recipient/phone/executor/language. Add no questions/facts or permissions. Missing essentials: ask owner. Never truncate." });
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
