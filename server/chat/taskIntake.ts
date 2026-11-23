import type { CallPlan } from "../../shared/callPlan";
import { taskFrameFacts } from "../../shared/taskFrame";
import { secretarySpeechWords } from "../../shared/secretarySpeech";

export const conciseTaskIntakeEnabled = () => process.env.CHAT_CONCISE_TASK_INTAKE_ENABLED !== "false";
type Turn = { role: string; text: string; status?: string };
const norm = (s: string) => s.normalize("NFKC").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
const backed = (s: string, turns: Turn[]) => turns.some(t => t.role === "user" && norm(t.text).includes(norm(s)));
export type TaskGap = "frame" | "opening" | "date" | "zone" | "boundary" | "long";
/** Conservative text check, not a general semantic parser. Approved opening is never rewritten here. */
export function bundledTaskQuestion(plan: CallPlan) {
  return plan.sayAsk.findIndex(s => (
    secretarySpeechWords(s, [plan.secretaryOpening?.firstPhrase, ...plan.ownerFacts].join(" ")) > 8 ||
    /\b(?:no (?:payment|reward)|until\s+(?:\d|eight)|no later than)\b|без (?:оплаты|вознаграждения)|не позднее/i.test(s) ||
    (s.match(/\?/g)?.length ?? 0) > 1 ||
    /\b(?:where|when|who(?:m)?|whether|what(?: time)?)\b[^?]*\band\s+(?:where|when|who(?:m)?|whether|what(?: time)?)\b/i.test(s) ||
    /[;?]\s*(?:if\b[^;?]*,?\s*)?(?:ask\b|спроси|узнай)/i.test(s) ||
    /\b(?:I|we)(?:['’]ll|\s+(?:will|plan to|can))\s+(?:arrive|come|pick up|collect|be there)\b/i.test(s)
  ));
}
export const overlongTaskAnswer = (plan: CallPlan) => plan.expectedQuestions.findIndex(q =>
  q.answer !== null && secretarySpeechWords(q.answer, [plan.secretaryOpening?.firstPhrase, ...plan.ownerFacts].join(" ")) > 8);

/** Only NEW chat Secretary proposals use this gate; old cards/external plans stay valid. */
export function taskGap(plan: CallPlan, turns: Turn[]): TaskGap | undefined {
  if (plan.executor !== "secretary") return;
  const f = plan.taskFrame, phrase = plan.secretaryOpening?.firstPhrase;
  if (!f) return "frame";
  if (!phrase || !backed(f.openingApproval.evidence, turns)) return "opening";
  if (f.openingApproval.kind !== "accepted_suggestion" &&
      /^(?:да|yes|ok|okay|sí|si|хорошо)[.! ]*$/i.test(f.openingApproval.evidence)) return "opening";
  if (f.openingApproval.kind === "accepted_suggestion") {
    const approvalAt = turns.findLastIndex(t => t.role === "user" &&
      norm(t.text) === norm(f.openingApproval.evidence));
    const suggestion = turns.slice(0, approvalAt).findLast(t => t.role === "assistant" && norm(t.text).includes(norm(phrase)));
    if (approvalAt < 0 || /(?:не\s+(?:надо|соглас|так|подходит)|\bno\b|\bnot\b|don't|отмен|cancel)/i.test(f.openingApproval.evidence) ||
      !suggestion || !/^(?:да|ок(?:ей)?|хорошо|согласен|согласна|yes|ok(?:ay)?|sure|sí|si|так|подходит|верно)(?=\s|[,.!]|$)/i
      .test(f.openingApproval.evidence.trim())) return "opening";
  }
  // Never rewrite approved speech silently: ask for a new short approval.
  if (secretarySpeechWords(phrase, plan.ownerFacts.join(" ")) > 8 ||
      bundledTaskQuestion({ ...plan, sayAsk: [phrase] }) === 0) return "long";
  const v = f.visit, b = f.ownerBoundary;
  if (v.kind === "visit" && (!v.dates.length || !v.localTime)) return "date";
  if ((v.kind === "visit" || b.timeWindows.length) && !v.timeZone) return "zone";
  // A model cannot hide a promised time under "none" to evade the date check.
  const spoken = [plan.goal, ...plan.sayAsk, ...plan.ownerFacts.filter(x => !taskFrameFacts(f).includes(x))].join(" ");
  if (v.kind !== "visit" && /\b(?:will|shall)\s+(?:arrive|come|be there|collect|pick up)|\b(?:he|she|we|i)['’]ll\s+(?:arrive|come|be there|collect|pick up)|(?:приедет|приедем|приеду|подъедет|подъедем|подъеду)/i.test(spoken))
    return "date";
  if (v.kind === "none" && /(?:\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b|(?:в|к)\s*\d{1,2}(?::\d{2})?\s*(?:утра|вечера|час))/i.test(spoken))
    return "date";
  if (!backed(b.evidence, turns)) return "boundary";
  if (b.mode === "within_limits" && !b.allowed.length) return "boundary";
  // report_only always prohibits agreement. Its time window may describe WHICH options to ask about.
  if (b.timeWindows.length && b.timeWindows.some(w => !v.dates.includes(w.date))) return "date";
}

const questions: Record<string, Record<TaskGap, string>> = {
  ru: { frame: "Если не получится, что подойдёт? Или только узнать варианты и доложить?",
    opening: "Какую первую фразу согласуем? Предложу короткий вариант, затем покажу карточку.",
    date: "В какой день планируется визит? Уточним дату, чтобы Катя не обещала приезд в неизвестный день.",
    zone: "По какому местному времени планируется визит?",
    boundary: "Если не получится, что подойдёт? Или только узнать варианты и доложить?",
    long: "Начало получилось длинным. Согласуем одну короткую мысль, а подробности оставим следующими вопросами?" },
  en: { frame: "If that doesn't work, what would suit you? Or should Katya only report alternatives?",
    opening: "Let's agree on a short opening before I show the card.",
    date: "Which day is the visit? Katya needs a date before promising an arrival.",
    zone: "Which local time zone is the visit in?",
    boundary: "If that doesn't work, what would suit you? Or should Katya only report alternatives?",
    long: "Shall we shorten the opening to one thought and keep details for the next questions?" },
  es: { frame: "Si no es posible, ¿qué alternativa te sirve? ¿O solo averiguar e informar?",
    opening: "Acordemos una frase inicial corta antes de mostrar la tarjeta.",
    date: "¿Qué día será la visita? Necesitamos la fecha antes de prometer una llegada.",
    zone: "¿En qué zona horaria local será la visita?",
    boundary: "Si no es posible, ¿qué alternativa te sirve? ¿O solo averiguar e informar?",
    long: "¿Acortamos el inicio a una idea y dejamos los detalles para las preguntas siguientes?" },
};
export const taskGapQuestion = (gap: TaskGap, lang = "en") => (questions[lang] ?? questions.en)[gap];
