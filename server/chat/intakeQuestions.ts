type Turn = { role: string; text: string; action?: unknown };

/**
 * Conservative dialogue scope, not a profession classifier. Closed cards end the window;
 * an explicit new assignment starts a fresh one. No persistence/schema/transport change.
 */
export function intakeQuestionBudget(turns: Turn[]) {
  const start = turns.findLastIndex(t => t.role === "user" &&
    /позвони|попроси\s+катю|пусть\s+катя|катя[,\s]+(?:узнай|позвони)|подготов[^\n.!?]{0,35}(?:кат|звон)|новое\s+поручение|\b(?:please\s+call|call\s+(?:the|a|this|my)|prepare\s+a\s+call|llama|llame|prepara\s+una\s+llamada)\b/i.test(t.text));
  if (start < 0 || turns.slice(start).some(t => t.role === "assistant" && t.action)) return null;
  const asked = turns.slice(start).filter(t => t.role === "assistant")
    .reduce((n, t) => n + (t.text.match(/\?/g)?.length ?? 0), 0);
  return { asked, remaining: Math.max(0, 3 - asked) };
}

export function boundedIntakeText(text: string, remaining: number, language: string, ready = false) {
  if ((text.match(/\?/g)?.length ?? 0) <= remaining) return text;
  if (ready) return language === "ru" ? "Поручение подготовлено для проверки. Звонок не запущен."
    : language === "es" ? "El plan está listo para revisar. No se inició ninguna llamada."
    : "The plan is ready for review. No call was started.";
  return language === "ru"
    ? "Лимит уточнений по этому поручению исчерпан. Остались неизвестные сведения; задача пока не готова."
    : language === "es" ? "Se agotaron las preguntas de aclaración. Quedan datos desconocidos; la tarea no está lista."
    : "The clarification limit for this assignment is exhausted. Unknown details remain; the task is not ready.";
}
