/** Owner-authorized text-only smoke. Never starts HTTP, calls, mail, search or app actions. */
import { mkdir, writeFile } from "node:fs/promises";
import { ResponsesChatProvider, CHAT_MODEL, CHAT_INSTRUCTIONS, CHAT_VOICE_INSTRUCTIONS } from "../server/chat/provider";
import { chatIntakeInstructions } from "../server/chat/intake";
import { createHash } from "node:crypto";
import type { Message } from "../server/chat/contracts";
import type { ChatPlanAction } from "../server/chat/plans";
if (!process.argv.includes("--allow-paid-text")) throw Error("PAID_TEXT_REQUIRES_EXPLICIT_OWNER_APPROVAL_AND_--allow-paid-text");
const provider = new ResponsesChatProvider({ available: () => false, search: async () => { throw Error("SEARCH_DISABLED_IN_SMOKE"); } });
const cases = [
  { id: "chase", name: "Chase · Grace Freight → Culture B",
    start: "Я сам позвоню в свой Chase по проверенному мной официальному номеру +12025550101. Нужно узнать, поступил ли перевод от Grace Freight компании Culture B. Помоги подготовиться. Не отправляй запросов и не звони.",
    reply: "Перевод ACH на 1250 долларов США отправлен 13 ноября 2026. Culture B — получатель и владелец счёта; Grace Freight — отправитель. Референс, последние четыре цифры и EIN у меня под рукой. Код или документы в чат не отправляю. Говорю на английском. Хочу узнать статус, причину задержки и ожидаемый срок. На автоответчике ничего не оставлять." },
  { id: "uscis", name: "Статус USCIS", voice: true,
    start: "Помоги мне самому позвонить в USCIS узнать статус моего заявления. Проверенный мной официальный номер для этого теста +12025550102. Говорить буду на английском. Не звони.",
    reply: "Подал 10 августа 2026. Номер дела, копия заявления и подтверждение получения у меня под рукой, сюда их не отправляю. Хочу узнать текущий этап, не нужны ли дополнительные документы и когда ждать следующего решения. На автоответчике пропустить. Срок неизвестен — это надо узнать." },
  { id: "doctor", name: "Запись к врачу",
    start: "Помоги записаться самому к терапевту. Проверенный мной официальный номер клиники +12025550103, язык английский. Ничего не запускай.",
    reply: "Записываюсь для себя. Первичный профилактический приём, без острых симптомов. Дата рождения и карточка страховки под рукой, в чат их не передаю. Удобно 19 или 20 ноября 2026 после 14:00 America/Chicago. Надо выбрать свободное время и узнать, принимают ли мою страховку, стоимость визита, какие документы взять. Автоответчик пропустить. Если этих дат нет — узнать ближайшие, не подтверждать вместо меня." },
  { id: "tires", name: "Пробил колесо",
    start: "Пробил колесо. Найди, где поменять, и подготовь Кате звонок. Ничего пока не запускай.",
    reply: "Я уже безопасно припарковался в Спрингфилде, Миссури. Грузовик с трейлером. Правая задняя внешняя шина трейлера, одна, 295/75R22.5; нужна новая, бюджет до 500 долларов с установкой и налогами. Сам подъеду, только рядом в городе, не мобильный выезд. Я сам нашёл сервис Test Tire и проверил номер +12025550104. Пусть Катя на английском узнает наличие, полную цену и можно ли приехать сегодня. Бренд любой подходящий, без оплаты и резерва. Автоответчик пропустить.",
    professionCard: { profession: "driver" } },
  { id: "housing", name: "1818 Park · квартира 700",
    start: "Подготовь Кате справочный звонок в 1818 Park, Форт-Лодердейл, по проверенному мной номеру +12025550105. Квартира 700, студия, на сайте 1700 долларов в месяц, освобождается 18 декабря 2026 — дата въезда подходит. Жить буду один. Язык звонка английский. Узнать наличие, депозит, сборы, документы и вид из окна. Не звони.",
    reply: "Аренда нужна на 12 месяцев. Бюджет до 1900 долларов в месяц со всеми обязательными сборами. Нужен полный список условий и документов, подтвердить наличие и цену квартиры 700. Автоответчик пропустить. Не платить, не подавать документы, не резервировать и не заключать договор. Если 700 нет — узнать похожие студии с въездом в декабре 2026 или январе 2027." },
];
const records: any[] = [];
const args = process.argv.slice(2).filter(a => a !== "--allow-paid-text");
const suffix = args[0] ?? "initial";
if (!/^[a-z0-9-]{1,32}$/.test(suffix)) throw Error("INVALID_SMOKE_LABEL");
const only = args[1];
if (only && !cases.some(c => c.id === only)) throw Error("INVALID_SMOKE_CASE");
for (const c of cases.filter(c => !only || c.id === only)) {
  const history: Message[] = [];
  const turns: any[] = [];
  let action: ChatPlanAction | undefined;
  const messages = c.id === "housing" && only === "housing" ? [c.start,
    "Да, это декабрь 2026 года и январь следующего 2027. Про английский уже сказал.", c.reply] : [c.start, c.reply];
  for (const userText of messages) {
    history.push({ id: `${c.id}-${history.length}`, role: "user", text: userText, status: "complete",
      sequence: history.length + 1 } as Message);
    let text = ""; const usage: unknown[] = [], requestIds: string[] = [];
    try {
      for await (const event of provider.generate(history, [], new AbortController().signal, undefined, undefined,
        c.voice ?? false, { language: "ru", professionCard: c.professionCard })) {
        if (event.text) text += event.text;
        if (event.action) action = event.action;
        if (event.usage) usage.push(event.usage);
        if (event.requestId) requestIds.push(event.requestId);
      }
      turns.push({ user: userText, assistant: text, action: action ?? null, usage, requestIds });
      history.push({ id: `${c.id}-${history.length}`, role: "assistant", text, status: "complete",
        sequence: history.length + 1, action } as Message);
      console.log(`${c.id}: turn ${turns.length}, plan=${!!action}, warnings=${action?.warnings?.length ?? 0}`);
    } catch (e) {
      turns.push({ error: e instanceof Error ? e.message.replace(/sk-\S+/g, "[REDACTED]").slice(0, 600) : "REQUEST_FAILED", usage });
      console.log(`${c.id}: failed; no automatic retry`);
      break;
    }
  }
  records.push({ id: c.id, name: c.name, voice: c.voice ?? false,
    promptSha256: createHash("sha256").update(CHAT_INSTRUCTIONS + (c.voice ? CHAT_VOICE_INSTRUCTIONS : "") +
      chatIntakeInstructions(c.voice ?? false, c.professionCard) + "\nApp UI language: ru.").digest("hex"), turns });
  await mkdir("generated-artifacts", { recursive: true });
  await writeFile(`generated-artifacts/chat-intake-real-smoke-${suffix}.json`, JSON.stringify({
    model: CHAT_MODEL, generatedAt: new Date().toISOString(),
    scope: "synthetic user data; real text model; no calls/mail/search/actions",
    cost: null, costNote: "Actual token usage is recorded per request. No invented dollar invoice or tariff.", records,
  }, null, 2));
}
