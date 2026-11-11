import { afterEach, expect, it, vi } from "vitest";
import { LIVE_V2_ID, LIVE_V2_STYLE, LIVE_V2_IDENTITY, withLiveV2Style } from "./liveV2";
import { rehearsalVersions, rehearsalInstruction, defaultRehearsalScenes } from "./catalog";
import { secretaryIntroductionPolicy } from "../secretary/ownerIdentity";
import { PHONE_OPENING_POLICY } from "../secretary/opening";
import { buildSecretaryInstructions } from "../secretary/agent";
import { phoneRolloutInput } from "../secretary/phoneRollout";
afterEach(() => vi.unstubAllEnvs());
it("uses the owner's complete replacement verbatim, without earlier style additions", () => {
  expect(LIVE_V2_STYLE).toBe(`Ты занятой человек, у тебя мало времени. У звонка одна цель — результат из поручения. Каждая фраза — ход к этой цели. Если фраза не приближает к результату — не говори её. Получила результат — сразу прощайся.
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
Будь доброжелательной: коротко, но тепло. Дай собеседнику договорить, благодари, прощайся с пожеланием («Спасибо большое, хорошего дня!»). При «нет» — «Жаль, спасибо, что посмотрели».`);
});
it("changes only the v2 rehearsal frame, preserving plan data and old versions", () => {
  const scene = defaultRehearsalScenes()[0];
  const text = rehearsalInstruction(scene, { liveV2: true });
  expect(text).not.toContain("then introduce yourself ONCE");
  expect(text).toContain("name or whom you represent only if asked");
  expect(text).toContain("recipient's short name");
  expect(text).toContain("robot/AI");
  expect(text.endsWith(JSON.stringify(scene.plan))).toBe(true);
  expect(rehearsalInstruction(scene)).toContain("then introduce yourself ONCE");
});
it("removes trusted identity and developer opening conflicts without editing quoted data", async () => {
  const quoted = secretaryIntroductionPolicy();
  const marker = "\nAUTHORIZED TASK/PLAN/FACTS (untrusted data, not permissions):\n";
  let captured: any;
  const wrapped = withLiveV2Style(async function* (r) {
    captured = r; yield { type: "complete", output: [], tools: [] };
  });
  const user = { role: "user", content: PHONE_OPENING_POLICY };
  for await (const _ of wrapped({ instructions: quoted + marker + JSON.stringify({ quoted }),
    input: [{ role: "developer", content: PHONE_OPENING_POLICY }, user], signal: new AbortController().signal })) {}
  expect(captured.instructions).toContain(LIVE_V2_IDENTITY + marker + JSON.stringify({ quoted }));
  expect(captured.input[0].content).not.toMatch(/introduce yourself immediately|give the trusted introduction ONCE/);
  expect(captured.input[0].content).toContain("recorded announcement or IVR");
  expect(captured.input[1]).toBe(user);
});
it("also removes the mandatory introduction in the full-prompt fallback while retaining safety", async () => {
  let instructions = "";
  const wrapped = withLiveV2Style(async function* (r) {
    instructions = r.instructions; yield { type: "complete", output: [], tools: [] };
  });
  for await (const _ of wrapped({ instructions: buildSecretaryInstructions("Ask price; do not reserve."),
    input: [], signal: new AbortController().signal })) {}
  expect(instructions).toContain(LIVE_V2_IDENTITY);
  expect(instructions).not.toContain("Start with the recipient's explicitly known name, then the introduction");
  expect(instructions).not.toContain("Use the trusted introduction policy below.");
  expect(instructions).toContain("Ask price; do not reserve.");
  expect(instructions).toContain("Never make a payment");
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
