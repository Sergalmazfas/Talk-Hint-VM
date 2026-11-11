import { afterEach, expect, it, vi } from "vitest";
import { LIVE_V2_ID, LIVE_V2_STYLE, withLiveV2Style } from "./liveV2";
import { rehearsalVersions } from "./catalog";
import { phoneRolloutInput } from "../secretary/phoneRollout";
afterEach(() => vi.unstubAllEnvs());
it("uses the owner's complete replacement verbatim, without earlier style additions", () => {
  expect(LIVE_V2_STYLE).toBe(`Ты звонишь по делу. Говори как чёткая деловая женщина: коротко, по сути, без лишних слов — каждое лишнее слово выдаёт AI.
Начало: «Здравствуйте, это <адресат из поручения>?» — и жди ответа.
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
— Отлично, спасибо, до свидания!`);
});
it("retains v1 and adds isolated v2 with no v1 behavior flags", () => {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
  const versions = rehearsalVersions();
  expect(versions.some(v => v.id === "manners-v1")).toBe(true);
  expect(versions.find(v => v.id === LIVE_V2_ID)).toMatchObject({
    durationSeconds: 300, productionRules: true, speed: "C", waiting: false, manners: false, noLoop: false,
  });
  expect(phoneRolloutInput.safeParse({ revision: 0, variant: LIVE_V2_ID }).success).toBe(false);
});
it("passes every first token through untouched — no Got-it, language or waiting filters", async () => {
  const controller = new AbortController();
  let release!: () => void;
  const wait = new Promise<void>(r => { release = r; });
  const input = [{ role: "user" as const, content: "Hello" }];
  const wrapped = withLiveV2Style(async function* (request) {
    expect(request.instructions).toBe("base\n\n" + LIVE_V2_STYLE);
    expect(request.input).toBe(input);
    expect(request.signal).toBe(controller.signal);
    yield { type: "text", text: "Got" };
    await wait;
    yield { type: "text", text: " it. Which model?" };
    yield { type: "complete", output: [], tools: [] };
  });
  const iterator = wrapped({ instructions: "base", input, signal: controller.signal })[Symbol.asyncIterator]();
  expect(await iterator.next()).toMatchObject({ value: { type: "text", text: "Got" } });
  release();
  expect(await iterator.next()).toMatchObject({ value: { type: "text", text: " it. Which model?" } });
  expect(await iterator.next()).toMatchObject({ value: { type: "complete" } });
});
