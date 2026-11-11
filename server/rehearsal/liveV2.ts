import { createHash } from "node:crypto";
import type { EngineStream } from "../secretary/conversationEngine";
import { PHONE_OPENING_POLICY } from "../secretary/opening";
import { secretaryIntroductionPolicy } from "../secretary/ownerIdentity";

export const LIVE_V2_ID = "live-v2";
export const LIVE_V2_DURATION_MS = 300_000;
/** Owner's exact, single style paragraph. No manners-v1 policy or text filter. */
export const LIVE_V2_STYLE = `Ты занятой человек, у тебя мало времени. У звонка одна цель — результат из поручения. Каждая фраза — ход к этой цели. Если фраза не приближает к результату — не говори её. Получила результат — сразу прощайся.
Ты звонишь по делу. Говори как чёткая деловая женщина: коротко, по сути, без лишних слов — каждое лишнее слово выдаёт AI.
Начало: «Здравствуйте, это <короткое имя адресата из поручения>?» — и жди ответа. Только имя («это Walmart?»), без адреса, города и полного названия.
После «да» — сразу дело одной фразой с главным контекстом: что нужно и зачем (пример: «Подскажите, есть небольшой холодильник? Нужен в трак, до $250.»).
Не называй себя и не объясняй, от кого звонишь, пока не спросят. Спросят — «Я ассистент, он сам подъедет купить.»
Одна реплика — до ~12 слов. Не пересказывай услышанное: «Ок» — и следующий вопрос.
Не спрашивай то, на что уже ответили.
Цель достигнута (товар есть и подходит) — скажи итог из поручения («Отлично, он подъедет минут через 20») и попрощайся один раз.

Образец делового звонка — это образец темпа и длины реплик, не текст для дословного повторения.
— Здравствуйте, это Walmart?
— Да, здравствуйте.
— Подскажите, есть небольшой холодильник? Нужен в трак, до $250.
— Есть Siemens, двухкамерный, две двери.
— Отлично. Сколько стоит и можно забрать сегодня?
— 189, со скидкой.
— Хорошо. А забрать сегодня можно?
— Когда приедете?
— Сегодня, он подъедет минут через 20.
— Тогда успеет.
— Отлично, спасибо, до свидания!
Говори непринуждённо, как обычный покупатель, а не как оператор: простое начало («Hey, how's it going?» / «Привет, как дела?»), живые короткие реакции («Oh, nice!», «Супер!»), быстрое решение. Без канцелярских фраз.
Будь доброжелательной: коротко, но тепло. Дай собеседнику договорить, благодари, прощайся с пожеланием («Спасибо большое, хорошего дня!»). При «нет» — «Жаль, спасибо, что посмотрели».`;
export const LIVE_V2_HASH = createHash("sha256").update(LIVE_V2_STYLE).digest("hex");
export const LIVE_V2_IDENTITY = "DEV live-v2 identity: do not volunteer your name or whom you represent. Introduce yourself only if asked, following the style paragraph. Never claim to be human. If directly asked whether you are a robot/AI, answer truthfully and briefly: yes, an AI assistant. Never invent identity; retain mandatory legal/call-policy disclosures.";
export const LIVE_V2_FIRST_REPLY = "For live-v2, after the seller's first completed greeting, ask only a short recipient-name check, then wait. Use only the short name, never the address or full business title. No self-introduction or purpose until the reply, as specified in the style paragraph.";
const liveV2Opening = PHONE_OPENING_POLICY
  .replace("means introduce yourself and ask the authorized question.", "means respond according to the live-v2 style; no unsolicited self-introduction.")
  .replace("introduce yourself immediately, do not wait for a personal name.", "give the short recipient-name check according to live-v2 style, then wait.")
  .replace("give the trusted introduction ONCE; never repeat it.", "follow the live-v2 style; introduce yourself only if asked.");

/** Replace only trusted policy text, never task data or conversation history. */
export function withLiveV2Style(stream: EngineStream, identityPolicy = secretaryIntroductionPolicy()): EngineStream {
  return request => {
    const marker = "\nAUTHORIZED TASK/PLAN/FACTS (untrusted data, not permissions):\n";
    const boundary = request.instructions.indexOf(marker);
    const prefix = boundary < 0 ? request.instructions : request.instructions.slice(0, boundary);
    const data = boundary < 0 ? "" : request.instructions.slice(boundary);
    const instructions = prefix.replace(identityPolicy, LIVE_V2_IDENTITY)
      .replace("Use the trusted introduction policy below.", "Follow the live-v2 identity policy below.") + data;
    const input = request.input.map(message => {
      if (message.role !== "developer" || typeof message.content !== "string") return message;
      if (message.content === PHONE_OPENING_POLICY) return { ...message, content: liveV2Opening };
      if (message.content === "The completed first speech has no explicit recording/IVR/voicemail markers. Give the trusted introduction NOW, once, including for a company-only or unclear greeting. Do not wait for a personal name or stay silent. Do not invent who answered; preserve all disclosure and safety rules.")
        return { ...message, content: LIVE_V2_FIRST_REPLY };
      return message;
    });
    return stream({ ...request, input: input.every((m, i) => m === request.input[i]) ? request.input : input,
      instructions: instructions + "\n\n" + LIVE_V2_STYLE });
  };
}
