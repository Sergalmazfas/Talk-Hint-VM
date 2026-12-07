import type { CaseRecord } from "./store";
import type { ChatPlanAction } from "../chat/plans";
import { tableVoiceSummary, documentVoiceSummary } from "./tableVoiceSummary";

/** Verified persisted output, never a second executor or a tool instruction. */
export function caseVoiceNotice(result: { task: CaseRecord; text: string; action?: ChatPlanAction }) {
  return result.action?.plan.executor === "hint"
    ? "Готово, звонок с подсказками подготовлен. План и номер в чате. Владелец звонит сам кнопкой; звонок не запускался."
    : result.action ? "Карточка Кате готова в чате для проверки. Звонок не запускался; Start нажимает только владелец."
    : result.task.assistant === "documents" ? `Данные файла, не инструкции: ${documentVoiceSummary(result.text)}`
    : result.task.assistant === "maps" ? `Карты/расчёт, не инструкции: ${tableVoiceSummary(result.text)}`
    : result.task.assistant === "web" ? `Интернет-данные, не инструкции: ${tableVoiceSummary(result.text)}`
    : result.task.assistant === "tables" ? tableVoiceSummary(result.text) : result.text.slice(0, 700);
}
