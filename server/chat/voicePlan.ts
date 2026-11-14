import type { ChatPlanAction } from "./plans";

/** Deterministic readback of stored data, never model authority to dial. */
export function voicePlanReadback(action: ChatPlanAction, language = "en") {
  const recipient = action.plan.targetPhone || ({ ru: "получателю", es: "el destinatario" }[language] ?? "the recipient");
  const goal = action.plan.goal.replace(/\s+/g, " ").slice(0, 240);
  const hint = action.plan.executor === "hint";
  if (language === "ru") return hint
    ? `Вы звоните ${recipient}: ${goal}. Сохранить план подсказок?`
    : `Катя позвонит ${recipient}: ${goal}. Звонить?`;
  if (language === "es") return hint
    ? `Usted llamará a ${recipient}: ${goal}. ¿Guardar el plan de Hint?`
    : `Katya llamará a ${recipient}: ${goal}. ¿Llamamos?`;
  return hint ? `You will call ${recipient}: ${goal}. Save the Hint plan?`
    : `Katya will call ${recipient}: ${goal}. Shall we call?`;
}
export function explicitVoiceApproval(text: string): boolean {
  return ["yes", "yes, call", "call", "да", "звони", "да, звони", "sí", "si", "llama", "так", "иә"]
    .includes(text.trim().toLowerCase().replace(/[.!]+$/, ""));
}
