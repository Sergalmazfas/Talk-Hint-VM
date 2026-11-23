/** Offline packaging only. Never imports the paid runner or a network client. */
import { readFile, writeFile, mkdir, cp } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const id = process.argv.find(a => a.startsWith("--series="))?.slice(9);
if (!id || !/^682-v2-[a-zA-Z0-9-]+$/.test(id)) throw Error("SERIES_REQUIRED");
const root = `generated-artifacts/${id}`, pack = `${root}/package`;
await mkdir(pack, { recursive: true });
const read = async (name: string) => JSON.parse(await readFile(`${root}/${name}`, "utf8"));
const json = async (name: string, value: unknown) => writeFile(`${pack}/${name}`, JSON.stringify(value, null, 2));
const ledger = await read("ledger.json"), before = await read("plan-before.json"), after = structuredClone(before);
const phaseEvidence: any[] = [];
for (const entry of ledger.entries) {
  const output = entry.output ?? (() => { try { return JSON.parse(entry.raw); } catch { return null; } })();
  await json(`${entry.role}.json`, { role: entry.role, model: entry.actualModel, systemPrompt: entry.system,
    inputRaw: entry.input, outputSchema: entry.schema, responseRaw: entry.raw, output,
    status: entry.status, qualityNotes: entry.qualityNotes, http: entry.http, usage: entry.usage,
    actualCostMicroUsd: entry.costMicroUsd, failure: entry.failure ?? null });
  if (entry.role === "maria-plan" && entry.status === "done") after.maria = { at: entry.completedAt, note: output.note, raw: output };
  if (entry.role === "seva-ack" && output?.department === "secretary") {
    after.heads.secretary = { at: entry.completedAt ?? entry.at, accepted: output.accepted,
      reason: output.reason, requestId: `${id}:seva-ack` };
    if (output.accepted === false) after.phase = "rejected";
  }
  phaseEvidence.push({ role: entry.role, status: entry.status, paid: entry.costMicroUsd != null, warnings: entry.qualityNotes });
}
const missing = ["maria-plan", "seva-ack", "gleb", "leva", "toma", "seva", "maria-final"].filter(role =>
  !ledger.entries.some((e: any) => e.role === role));
for (const role of missing) await json(`${role}.json`, { role, status: "not_called", output: null, usage: null,
  actualCostMicroUsd: 0, reason: ledger.failure ?? "not reached", fabricated: false });
await json("plan-before.json", before);
await json("plan-after.json", { ...after, reconstruction: "Offline projection of actual raw receipts; no database or new-country writes" });
await json("chain-status.json", { id, complete: ledger.status === "completed", status: ledger.status, reason: ledger.failure,
  phaseEvidence, missing, publish: false, newCountryWrites: 0, mailSent: 0, calls: 0,
  independentClaudeZipReview: { status: "not_performed", result: null }, ownerDecision: null,
  observation: { window: "first 3 real Katya calls after owner Publish", callsObserved: 0, historicalMcDonaldsCounts: false } });
if (ledger.status !== "completed") {
  await json("seva-3-plus-1-plus-1.json", { status: "not_called", learned: null, broken: null, improvement: null,
    reason: "Сева отказался принимать поручение. Итоговый Сева не вызывался; отчёт не сочинялся." });
  await json("three-answers.json", { status: "not_called", owner: null, replit: null, claude: null,
    reason: "Итоговая Мария не вызывалась после смысловой остановки." });
  await writeFile(`${pack}/evening-and-mail-draft.txt`, "ЧЕРНОВИК НЕ СОЗДАН: итоговая Мария не вызывалась после отказа Севы. Письмо не отправлено.\n");
  for (const [name, doc] of [["journal", "DOC-TALKHINT-IMPROVEMENT-JOURNAL"], ["passport", "DOC-TALKHINT-PRODUCT-PASSPORT"]]) {
    const source = await read(`sources/${doc}.json`);
    await json(`${name}-before-after-draft.json`, { source: doc, revision: source.revision, updatedAt: source.updatedAt,
      before: source.text, afterDraft: source.text,
      proposedAppend: null, status: "unchanged_no_final_maria_draft", actualWrites: 0,
      reason: "Цепочка остановлена; предложение записи/новую версию не выдумывали." });
  }
}
await json("next-attempt-proposal.json", {
  status: "proposal_only_not_applied_not_run", paidRetryAllowed: false, newOwnerApprovalRequired: true,
  diagnosis: "Сева смешал приём входного поручения на проверки с приёмкой результатов/эффекта после Publish.",
  actualPromptExcerpt: "Прими заново проверки карточки 682@2: accepted=true или false с причиной. Не принимаешь продукт за владельца.",
  suggestedInstruction: "Сейчас принимаешь ПОРУЧЕНИЕ на проверки карточки 682@2, а НЕ результат звонка, не продукт и не эффект Publish. " +
    "accepted=true значит: понятны цель, критерии, роли и входные источники, готов выполнить свой шаг. " +
    "Расшифровка старого McDonald's и кодовый замер есть в сохранённых источниках; они поступят Глебу/Лёве/Томе на следующих шагах. " +
    "Publish и три будущих звонка по определению ещё не были: это план наблюдения, а не условие принятия входного поручения. " +
    "Будущая проверка ZIP Claude и решение владельца не заменяются тобой и не требуются до начала Dev-разбора. " +
    "Не хватает факта — отметь не проверено; откажи только если не можешь принять само поручение и объясни конкретное препятствие.",
  noOverride: "Фактический accepted=false не менялся и не переинтерпретирован как успех.",
  budget: { originalNewLimitMicroUsd: 3000000, knownSpentMicroUsd: ledger.knownMicroUsd,
    unknownHeldMicroUsd: ledger.unknownHeldMicroUsd, arithmeticRemainingMicroUsd: 3000000 - ledger.knownMicroUsd - ledger.unknownHeldMicroUsd,
    remainingIsNotAutomaticRetryPermission: true },
});
await json("previous-series-integrity.json", await Promise.all(ledger.immutableOldFiles.map(async (f: any) => ({
  ...f, actualSha256: createHash("sha256").update(await readFile(f.path)).digest("hex"),
  unchanged: createHash("sha256").update(await readFile(f.path)).digest("hex") === f.sha256 }))));
const tests = await read("free-tests.json");
await json("verification-summary.json", { freePassed: tests.numPassedTests, freeFailed: tests.numFailedTests,
  typecheck: await read("typecheck.json"), productionDiff: "not queried as requested",
  migrations: [], iOSChanges: false, paidAttempts: ledger.entries.length, noPaidRetry: true });
await writeFile(`${pack}/README.md`, `# 682@2 — отдельная Dev-серия

## Результат
**Полная цепочка не завершена. Смысловой СТОП: ${ledger.failure}.**
Серия: ${id}. Новая версия карточки: ${after.key}; SHA-256: ${after.criteriaHash}.
Мария передала карточку правильному отделу secretary. Сева вернул accepted=false:
потребовал факты, проверку Томы/Claude и три звонка после Publish уже до принятия
поручения на Dev-разбор. Это смешение приёма задачи и приёмки результата.
Фактический отказ не изменён, последующие платные шаги не запускались.

## Что реально вызвано
- Мария HEAD.06: её собственный system prompt по паспорту v8 + плану 682@2.
  Полный отправленный system находится в maria-system.txt и maria-plan.json.
  note 1004 символа: сохранён целиком, помечен «длинно», передан дальше.
- Сева-приёмщик: accepted=false, reason 959 символов: сохранён целиком, помечен «длинно».
- НЕ вызывались: Глеб, Лёва, Тома, Сева итог, Мария итог.
  JSON этих ролей содержит not_called и null, а не вымышленный ответ.
- Три ответа Марии, 3+1+1 Севы и вечернее письмо не получены.
  У журнала и паспорта before=after, предложений записи нет.
- Ошибка не HTTP/JSON/тип/смена модели; новых неизвестных исходов нет.

## Деньги
| Строка | USD |
|---|---:|
| Отдельный разрешённый лимит этой серии | 3.000000 |
| Предельная сумма резервов всех семи запросов | 2.510920 |
| Мария: input 5579 / output 610 | 0.034516 |
| Сева: input 2524 / output 483 | 0.009878 |
| **Известный расход этой серии** | **0.044394** |
| Неизвестный резерв этой серии | 0.000000 |
| Арифметический остаток новой серии, НЕ разрешение повтора | 2.955606 |
| Прежние попытки: известный расход отдельно | 0.036160 |
| Прежний неизвестный резерв: удержан отдельно | 0.066970 |

Тарифы прежнего согласованного стенда сохранены: Sonnet $2/$10, Opus $4/$20
за 1M input/output. Расчёт по фактическому usage, не счёт провайдера.
Известный расход всех попыток: $0.080554. Резерв $0.066970 расходом не объявлен
и не уменьшает новый разрешённый лимит. Старые ledger и lock сверены по SHA-256.

## Бесплатные проверки
${tests.numPassedTests} passed, ${tests.numFailedTests} failed; npm run check — passed.
В том числе: note 958 без обрезки; неверный отдел останавливает передачу;
старая invalid не блокирует новую серию; отказ Севы не вызывает Глеба;
HTTP/timeout/смена модели/невалидный JSON/пропущенное поле/неверный тип без повторов;
неподтверждённый факт остаётся замечанием; HEAD.06 действительно отправлен в system,
а у остальных вызовов provider прежний system по умолчанию.

## Источники и границы
9 документов прочитаны штатным get_document, new-country revision 1340;
даты и хэши — sources/read-results.json. HEAD.06 v8 — исторический паспорт;
его устаревшие описания не переписаны, уточнения владельца выделены в system.
Карточка 682@2 содержит только Секретаря; поля Hint исключены из ролевой проекции.
Факты сверяет Тома, ZIP независимо проверяет Claude (пока НЕ выполнено),
решение — владелец. Окно после Publish — первые три реальных звонка Кати.
McDonald's 23.11 01:47 UTC в это окно не входит; новый звонок не создавался.
Кодовый замер старого разговора до запросов: максимум 33 учитываемых слова,
не замер звука. Старый транскрипт пяти следующим моделям не отправлялся.

## Что изменено
Изолированный Dev-runner и политика финансовых резервов/технических остановок;
строгие типы и обязательные поля сохранены, длина/смысл — отдельные пометки.
В provider добавлен необязательный server-side system; default не менялся.
Рабочий ProductCycle, диспетчер, модели, промпты Кати/Hint и телефония не изменены.
Правила согласования новой серии добавлены в replit.md.

## Риски и откат
- **Не готово к включению цикла:** Сева не принял поручение, пять шагов не проверены.
- Длинные тексты могут раздувать вход следующей роли; перед каждым запросом
  жёстко проверяется byte-envelope и резерв.
- Замечания не превращают raw в подтверждённые факты; продукт/паспорт не принят.
- Новая политика только в изолированном Dev-runner, рабочий контур не ослаблен.
- SQL/DDL/миграций и iOS-дельты нет. Production diff/флаги не читались.
- Publish, запись new-country, почта, новые звонки, активация агентов — не выполнялись.
- Dev-сервер перезапущен, стартовая проверка схемы без drift.
  /admin/ai-crew показывает штатный вход; интерфейс после авторизации визуально
  не проверялся, авторизация не обходилась.
- Откат: не запускать новый runner; удалить его Dev-дельту обычным обратным
  изменением кода при необходимости. Ledger/lock и raw сохранять, не удалять.

## Предложение следующего шага (НЕ применено)
В next-attempt-proposal.json — точное уточнение Севе:
«принимаешь поручение на проверки, не результат/эффект Publish».
Нет автоматического платного повтора; потребуется отдельное решение владельца.
Текущий accepted=false сохранён дословно.
`);
const sourcePaths = ["server/aiCrew/anthropic.ts", "server/aiCrew/productDevSeries.ts",
  "server/aiCrew/productDevSeries.test.ts", "scripts/replay-product-cycle-682-v2.ts",
  "scripts/report-product-cycle-682-v2.ts", "replit.md", ".agents/memory/product-review-boundaries.md"];
const sourceManifest = [];
for (const path of sourcePaths) {
  const target = `${pack}/source/${path}`;
  await mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true });
  await cp(path, target);
  sourceManifest.push({ path, sha256: createHash("sha256").update(await readFile(path)).digest("hex") });
}
await json("source-manifest.json", { gitHead: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  dirty: true, files: sourceManifest, paidWireInputIsAuthoritative: true,
  postPaidChange: "Artifact protection/reporting: deny writes to an existing locked series; reconstruct stopped card from raw; preserve Markdown/JSON document text without assuming JSON. No paid retry or change to paid prompts." });
const addedDiff = (path: string) => {
  try { return execFileSync("git", ["diff", "--no-index", "--", "/dev/null", path], { encoding: "utf8" }); }
  catch (error: any) { if (error.status === 1) return String(error.stdout); throw error; }
};
await writeFile(`${pack}/changes.patch`, execFileSync("git", ["diff", "HEAD", "--", ...sourcePaths], { encoding: "utf8" }) +
  sourcePaths.filter(path => ["server/aiCrew/productDevSeries.ts", "server/aiCrew/productDevSeries.test.ts",
    "scripts/replay-product-cycle-682-v2.ts", "scripts/report-product-cycle-682-v2.ts"].includes(path)).map(path =>
    addedDiff(path)).join(""));
console.log(JSON.stringify({ package: pack, status: ledger.status, knownMicroUsd: ledger.knownMicroUsd, missing }));
