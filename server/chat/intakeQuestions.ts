type Turn = { role: string; text: string; action?: unknown };

/**
 * Conservative dialogue scope, not a profession classifier. Closed cards end the window;
 * an explicit new assignment starts a fresh one. No persistence/schema/transport change.
 */
export function intakeTaskStart(turns: Turn[]) {
  return turns.findLastIndex(t => t.role === "user" &&
    /позвони|попроси\s+катю|пусть\s+катя|катя[,\s]+(?:узнай|позвони)|подготов[^\n.!?]{0,35}(?:кат|звон)|новое\s+поручение|\b(?:please\s+call|call\s+(?:the|a|this|my)|prepare\s+a\s+call|llama|llame|prepara\s+una\s+llamada)\b/i.test(t.text));
}
export function intakeQuestionBudget(turns: Turn[]) {
  const start = intakeTaskStart(turns);
  if (start < 0 || turns.slice(start).some(t => t.role === "assistant" && t.action)) return null;
  const asked = turns.slice(start).filter(t => t.role === "assistant")
    .reduce((n, t) => n + (t.text.match(/\?/g)?.length ?? 0), 0);
  return { asked, remaining: Math.max(0, 3 - asked) };
}

export function boundedIntakeText(text: string, remaining: number, language: string, ready = false) {
  if (ready && remaining === 0) return reviewCardText([], language);
  if ((text.match(/\?/g)?.length ?? 0) <= remaining) return text;
  if (ready) return language === "ru" ? "Поручение подготовлено для проверки. Звонок не запущен."
    : language === "es" ? "El plan está listo para revisar. No se inició ninguna llamada."
    : "The plan is ready for review. No call was started.";
  return language === "ru"
    ? "Уточнения закончены; неизвестное нужно показать в карточке для проверки."
    : language === "es" ? "Las aclaraciones terminaron; los datos desconocidos deben aparecer en la tarjeta."
    : "Clarifications are finished; unknown details belong in the review card.";
}
export function reviewCardText(unknowns: string[], language: string) {
  const text = unknowns.length ? unknowns.join("; ") : language === "ru" ? "нет дополнительных данных" :
    language === "es" ? "sin datos adicionales" : "no additional details";
  return language === "ru" ? `Неизвестно: ${text}\nЗвонить так?` :
    language === "es" ? `Desconocido: ${text}\n¿Llamar así?` : `Unknown: ${text}\nCall as shown?`;
}
