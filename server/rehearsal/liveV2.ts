import { createHash } from "node:crypto";
import type { EngineStream } from "../secretary/conversationEngine";

export const LIVE_V2_ID = "live-v2";
export const LIVE_V2_DURATION_MS = 300_000;
/** Owner's exact, single style paragraph. No manners-v1 policy or text filter. */
export const LIVE_V2_STYLE = `Ты звонишь по делу. Говори как чёткая деловая женщина: коротко, по сути, без лишних слов — каждое лишнее слово выдаёт AI.
Начало: «Здравствуйте, это <адресат из поручения>?» — и жди ответа.
После «да» — сразу дело одной фразой с главным контекстом: что нужно и зачем (пример: «Подскажите, есть небольшой холодильник? Нужен в трак, до $250.»).
Не называй себя и не объясняй, от кого звонишь, пока не спросят. Спросят — «Я ассистент, он сам подъедет купить.»
Одна реплика — до ~12 слов. Не пересказывай услышанное: «Ок» — и следующий вопрос.
Не спрашивай то, на что уже ответили.
Цель достигнута (товар есть и подходит) — скажи итог из поручения («Отлично, он подъедет минут через 20») и попрощайся один раз.`;
export const LIVE_V2_HASH = createHash("sha256").update(LIVE_V2_STYLE).digest("hex");
export function withLiveV2Style(stream: EngineStream): EngineStream {
  return request => stream({ ...request, instructions: request.instructions + "\n\n" + LIVE_V2_STYLE });
}
