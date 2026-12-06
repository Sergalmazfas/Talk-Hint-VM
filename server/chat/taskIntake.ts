import type { CallPlan } from "../../shared/callPlan";
import { taskFrameFacts } from "../../shared/taskFrame";
import { secretarySpeechWords } from "../../shared/secretarySpeech";

export const conciseTaskIntakeEnabled = () => process.env.CHAT_CONCISE_TASK_INTAKE_ENABLED !== "false";
type Turn = { role: string; text: string; status?: string };
const norm = (s: string) => s.normalize("NFKC").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
const backed = (s: string, turns: Turn[]) => turns.some(t => t.role === "user" && norm(t.text).includes(norm(s)));
export type TaskGap = "frame" | "opening" | "date" | "zone" | "boundary" | "long" | "essentials";
/** Conservative text check, not a general semantic parser. Approved opening is never rewritten here. */
export type TaskQuestionReason = "length" | "multiple_questions" | "deadline" | "formulation";
export type TaskQuestionIssue = {
  index: number; reason: TaskQuestionReason; reasons: TaskQuestionReason[]; wordCount: number; questionCount: number;
};
/** Same acceptance rules as before; return only positions, categories and counts, never speech. */
export function taskQuestionIssue(plan: CallPlan): TaskQuestionIssue | undefined {
  const context = [plan.secretaryOpening?.firstPhrase, ...plan.ownerFacts].join(" ");
  for (let index = 0; index < plan.sayAsk.length; index++) {
    const s = plan.sayAsk[index];
    const wordCount = secretarySpeechWords(s, context), questionCount = s.match(/\?/g)?.length ?? 0;
    const reasons: TaskQuestionReason[] = [];
    if (/\b(?:until\s+(?:\d|eight)|no later than)\b|не позднее/i.test(s)) reasons.push("deadline");
    if (/\bno (?:payment|reward)\b|без (?:оплаты|вознаграждения)/i.test(s) ||
        /\b(?:I|we)(?:['’]ll|\s+(?:will|plan to|can))\s+(?:arrive|come|pick up|collect|be there)\b/i.test(s))
      reasons.push("formulation");
    if (questionCount > 1 ||
        /\b(?:where|when|who(?:m)?|whether|what(?: time)?)\b[^?]*\band\s+(?:where|when|who(?:m)?|whether|what(?: time)?)\b/i.test(s) ||
        /[;?]\s*(?:if\b[^;?]*,?\s*)?(?:ask\b|спроси|узнай)/i.test(s)) reasons.push("multiple_questions");
    if (reasons.length) return { index, reason: reasons[0], reasons, wordCount, questionCount };
  }
}
export const bundledTaskQuestion = (plan: CallPlan) => taskQuestionIssue(plan)?.index ?? -1;
/** Compatibility helper: length is an observation, never a rejection. */
export const overlongTaskAnswer = (_plan: CallPlan) => -1;

function longOpeningKept(plan: CallPlan, turns: Turn[]) {
  const approval = plan.taskFrame!.openingApproval;
  const at = turns.findLastIndex(t => t.role === "user" && norm(t.text).includes(norm(approval.evidence)));
  return approval.kind === "long_explicit" && at > 0 &&
    !/не\s+остав|не\s+используй|don't\s+keep|do\s+not\s+keep|no\s+manteng/i.test(approval.evidence) &&
    /остав|не сокращ|исходн|длинн|keep|original|as is|don't shorten|no acort/i.test(approval.evidence) &&
    turns.slice(0, at).some(t => t.role === "assistant" &&
      /короч|сократ|shorter|shorten|acort/i.test(t.text));
}

const explicitWaiver = (s: string) =>
  !/не\s+звони|не\s+надо|don't call|do not call|no llames/i.test(s) &&
  /звони\s+так|звоните\s+так|всё равно.*звон|все равно.*звон|call (?:anyway|as is)|go ahead.{0,30}call|llama (?:así|igual)/i.test(s);

/** A semantic assessment is required from NEW chat proposals, not old/external cards. */
function missingEssentials(plan: CallPlan, turns: Turn[], knownEvidence: string, required: boolean) {
  const p = plan.taskFrame?.preparation;
  if (!p) return required;
  const taskAt = turns.findLastIndex(t => t.role === "user" && norm(t.text).includes(norm(p.taskEvidence)));
  if (taskAt < 0) return true;
  const known = norm(turns.filter(t => t.role === "user").map(t => t.text).join("\n") + "\n" + knownEvidence);
  const first = p.recipientFirstQuestions;
  if (required && (!first || first.length !== 3)) return true;
  if (first) {
    const distinct = new Set(first.map(q => norm(q.question).replace(/[?!.]+$/, "")));
    if (distinct.size !== 3) return true;
    if (first.some(q => q.status === "asked" ||
      (q.status === "known" && (!q.evidence.trim() || !known.includes(norm(q.evidence)))) ||
      (q.status === "ownerSkip" && (!q.evidence.trim() ||
        !backed(q.evidence, turns.slice(taskAt)) || !explicitWaiver(q.evidence))))) return true;
  }
  if (p.essentialFacts.some(f => f.state === "known" &&
    (!f.evidence.trim() || !known.includes(norm(f.evidence))))) return true;
  const missing = p.essentialFacts.filter(f => f.state !== "known");
  if (!missing.length) return false;
  return !p.proceedWithout || !backed(p.proceedWithout, turns.slice(taskAt)) || !explicitWaiver(p.proceedWithout);
}

/** Only NEW chat Secretary proposals use this gate; old cards/external plans stay valid. */
export function taskGap(plan: CallPlan, turns: Turn[], knownEvidence = "", requirePreparation = false): TaskGap | undefined {
  if (plan.executor !== "secretary") return;
  const f = plan.taskFrame, phrase = plan.secretaryOpening?.firstPhrase;
  if (!f) return "frame";
  if (!phrase || !backed(f.openingApproval.evidence, turns)) return "opening";
  if (f.openingApproval.kind === "owner_phrase" &&
      /^(?:да|yes|ok|okay|sí|si|хорошо)[.! ]*$/i.test(f.openingApproval.evidence)) return "opening";
  if (f.openingApproval.kind === "accepted_suggestion") {
    const approvalAt = turns.findLastIndex(t => t.role === "user" &&
      norm(t.text) === norm(f.openingApproval.evidence));
    const suggestion = turns.slice(0, approvalAt).findLast(t => t.role === "assistant" && norm(t.text).includes(norm(phrase)));
    if (approvalAt < 0 || /(?:не\s+(?:надо|соглас|так|подходит)|\bno\b|\bnot\b|don't|отмен|cancel)/i.test(f.openingApproval.evidence) ||
      !suggestion || !/^(?:да|ок(?:ей)?|хорошо|согласен|согласна|yes|ok(?:ay)?|sure|sí|si|так|подходит|верно)(?=\s|[,.!]|$)/i
      .test(f.openingApproval.evidence.trim())) return "opening";
  }
  // A long opening gets ONE shortening proposal, not a permanent eight-word refusal.
  if ((secretarySpeechWords(phrase, plan.ownerFacts.join(" ")) > 8 && !longOpeningKept(plan, turns)) ||
      bundledTaskQuestion({ ...plan, sayAsk: [phrase] }) === 0) return "long";
  if (missingEssentials(plan, turns, knownEvidence, requirePreparation)) return "essentials";
  const v = f.visit, b = f.ownerBoundary;
  if (v.kind === "visit" && (!v.dates.length || !v.localTime)) return "date";
  if ((v.kind === "visit" || b.timeWindows.length) && !v.timeZone) return "zone";
  // A model cannot hide a promised time under "none" to evade the date check.
  const spoken = [plan.goal, ...plan.sayAsk, ...plan.ownerFacts.filter(x => !taskFrameFacts(f).includes(x))].join(" ");
  if (v.kind !== "visit" && /\b(?:will|shall)\s+(?:arrive|come|be there|collect|pick up)|\b(?:he|she|we|i)['’]ll\s+(?:arrive|come|be there|collect|pick up)|(?:приедет|приедем|приеду|подъедет|подъедем|подъеду)/i.test(spoken))
    return "date";
  if (v.kind === "none" && /(?:\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)\b|(?:в|к)\s*\d{1,2}(?::\d{2})?\s*(?:утра|вечера|час))/i.test(spoken))
    return "date";
  if (b.mode === "within_limits" && !backed(b.evidence, turns)) return "boundary";
  if (b.mode === "report_only" && b.timeWindows.length && !backed(b.evidence, turns)) return "boundary";
  if (b.mode === "within_limits" && !b.allowed.length) return "boundary";
  // report_only always prohibits agreement. Its time window may describe WHICH options to ask about.
  if (b.timeWindows.length && b.timeWindows.some(w => !v.dates.includes(w.date))) return "date";
}

const questions: Record<string, Record<TaskGap, string>> = {
  ru: { frame: "С какой фразы начать поручение?",
    essentials: "Для конкретного ответа не хватает главного. Что нужно уточнить?",
    opening: "С какой короткой фразы начать?",
    date: "В какой день будет визит?",
    zone: "Какой часовой пояс у места визита?",
    boundary: "Что Кате можно решить самой и в пределах какой суммы?",
    long: "Сократим начало до одной мысли?" },
  en: { frame: "What opening should the assignment use?",
    essentials: "An essential detail is missing for a concrete answer. What should be clarified?",
    opening: "What short opening should Katya use?",
    date: "Which day is the visit?",
    zone: "Which time zone is the visit in?",
    boundary: "What may Katya decide herself, and up to what amount?",
    long: "Shall we shorten the opening to one thought?" },
  es: { frame: "¿Con qué frase debe empezar?",
    essentials: "Falta un dato esencial para una respuesta concreta. ¿Qué debemos aclarar?",
    opening: "¿Con qué frase corta debe empezar Katya?",
    date: "¿Qué día será la visita?",
    zone: "¿Cuál es la zona horaria de la visita?",
    boundary: "¿Qué puede decidir Katya y hasta qué importe?",
    long: "¿Acortamos el inicio a una idea?" },
};
export function taskGapQuestion(gap: TaskGap, lang = "en", plan?: CallPlan, turns: Turn[] = []) {
  const prep = plan?.taskFrame?.preparation;
  if (gap === "long" && plan?.taskFrame?.openingApproval) {
    const evidence = norm(plan.taskFrame.openingApproval.evidence);
    const phraseAt = turns.findLastIndex(t => t.role === "user" && norm(t.text).includes(evidence));
    if (phraseAt >= 0 && turns.slice(phraseAt + 1).some(t => t.role === "assistant" &&
        /короч|сократ|shorter|shorten|acort/i.test(t.text))) {
      return lang === "ru" ? "Жду ответа по первой фразе: принять уже предложенное сокращение или явно оставить исходную. Новое сокращение не предлагаю."
        : lang === "es" ? "Espero tu decisión sobre la apertura ya propuesta; no ofreceré otra versión."
        : "Waiting for your decision on the opening already proposed; I will not offer another shortening.";
    }
  }
  const at = prep ? turns.findLastIndex(t => t.role === "user" && norm(t.text).includes(norm(prep.taskEvidence))) : -1;
  if (at >= 0 && turns.slice(at).filter(t => t.role === "assistant")
      .reduce((n, t) => n + (t.text.match(/\?/g)?.length ?? 0), 0) >= 3) {
    return lang === "ru" ? "Остались существенные пробелы. Задача пока не готова; после трёх уточнений опрос остановлен."
      : lang === "es" ? "Quedan datos esenciales. La tarea aún no está lista; no habrá una cuarta pregunta."
      : "Essential details remain unknown. The task is not ready; no fourth clarification will be asked.";
  }
  if (gap === "essentials") {
    const pending = prep?.recipientFirstQuestions?.find(q => q.status === "asked");
    if (pending?.ownerQuestion.trim()) return pending.ownerQuestion;
    const fact = plan?.taskFrame?.preparation?.essentialFacts.find(f => f.state !== "known");
    if (fact?.question) return fact.question;
    if (prep) return lang === "ru" ? "Не удалось сверить известные сведения с источником. Карточка пока не готова; звонок не создан."
      : lang === "es" ? "No se pudieron verificar los datos conocidos. No se creó ninguna llamada."
      : "Known facts could not be matched to their source. No ready card or call was created.";
  }
  return (questions[lang] ?? questions.en)[gap];
}
