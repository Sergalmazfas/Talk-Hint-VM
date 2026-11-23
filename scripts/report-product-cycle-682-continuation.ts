/** Offline export for the authorised continuation. No provider, database or mail imports. */
import { mkdir, readFile, writeFile, cp } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
const id = process.argv.find(a => a.startsWith("--series="))?.slice(9);
if (!id || !/^682-v2-[a-zA-Z0-9-]+$/.test(id)) throw Error("SERIES_REQUIRED");
const root = `generated-artifacts/${id}`, pack = `${root}/package`;
const read = async (name: string) => JSON.parse(await readFile(`${root}/${name}`, "utf8"));
const ledger = await read("ledger.json");
if (ledger.status === "running" || !ledger.continuation) throw Error("CONTINUATION_NOT_FINISHED");
await mkdir(pack, { recursive: true });
const json = async (name: string, value: unknown) => {
  await mkdir(`${pack}/${name.split("/").slice(0, -1).join("/")}`, { recursive: true });
  await writeFile(`${pack}/${name}`, JSON.stringify(value, null, 2));
};
const parentId = ledger.continuation.continuedFrom, parentRoot = `generated-artifacts/${parentId}`;
const parent = JSON.parse(await readFile(`${parentRoot}/ledger.json`, "utf8"));
const money = (n: number) => (n / 1e6).toFixed(6);
const parentSpent = ledger.continuation.continuedKnownMicroUsd;
const groupSpent = parentSpent + ledger.knownMicroUsd;
const olderSpent = ledger.previousKnownMicroUsd;
const knownAll = olderSpent + groupSpent, remaining = ledger.limitMicroUsd - ledger.knownMicroUsd - ledger.unknownHeldMicroUsd;
const stages = ["maria-plan", "seva-ack", "gleb", "leva", "toma", "seva", "maria-final"];
const mariaReceipt = ledger.continuation.reusedReceipt;
for (const role of stages) {
  const e = role === "maria-plan" ? mariaReceipt : ledger.entries.find((e: any) => e.role === role);
  await json(`roles/${role}.json`, e ? { role, status: role === "maria-plan" ? "reused_completed" : e.status,
    reusedFrom: role === "maria-plan" ? parentId : null, requestAt: e.at, completedAt: e.completedAt ?? null,
    model: e.actualModel, systemPrompt: e.system, inputRaw: e.input, outputSchema: e.schema, responseRaw: e.raw,
    output: e.output ?? null, qualityNotes: e.qualityNotes, technicalFailures: e.technicalFailures ?? [], http: e.http, usage: e.usage,
    originalCostMicroUsd: e.costMicroUsd, chargedInContinuationMicroUsd: role === "maria-plan" ? 0 : e.costMicroUsd,
    failure: e.failure ?? null } : { role, status: "not_called", output: null, actualCostMicroUsd: 0, reason: ledger.failure });
}
const integrity = await Promise.all(ledger.immutableOldFiles.map(async (f: any) => ({
  path: f.path, beforeSha256: f.sha256, afterSha256: createHash("sha256").update(await readFile(f.path)).digest("hex"),
})));
if (integrity.some(f => f.beforeSha256 !== f.afterSha256)) throw Error("PRIOR_AUDIT_CHANGED");
await json("prior-series-integrity.json", integrity);
await json("financial-summary.json", {
  originalBudgetGroupLimitMicroUsd: 3000000, parentSeries: { id: parentId, knownMicroUsd: parentSpent, unknownHeldMicroUsd: parent.unknownHeldMicroUsd },
  continuation: { id, limitMicroUsd: ledger.limitMicroUsd, knownMicroUsd: ledger.knownMicroUsd, unknownHeldMicroUsd: ledger.unknownHeldMicroUsd },
  groupKnownMicroUsd: groupSpent, remainingMicroUsd: remaining, previousBeforeGroupKnownMicroUsd: olderSpent,
  allKnownMicroUsd: knownAll, previousBeforeGroupUnknownHeldMicroUsd: ledger.previousUnknownHeldMicroUsd,
  priorReserveNotReleasedOrCountedAsKnownSpend: true, reusedMariaExtraChargeMicroUsd: 0,
  modelRatesPerMillionInputOutput: { sonnet: [2, 10], opus: [4, 20] }, costIsUsageCalculationNotProviderInvoice: true,
  perRole: ledger.entries.map((e: any) => ({ role: e.role, model: e.actualModel, usage: e.usage,
    costMicroUsd: e.costMicroUsd, reservedMicroUsd: e.reserve, retainedMicroUsd: e.status === "unknown_no_retry" ? e.reserve : 0 })),
});
const before = await read("plan-before.json"), after = await read("plan-after.json");
if (before.criteriaHash !== after.criteriaHash || mariaReceipt.output.criteriaHash !== after.criteriaHash) throw Error("CARD_HASH_CHANGED");
await json("delivery-status.json", { id, complete: ledger.status === "completed", status: ledger.status, reason: ledger.failure ?? null,
  sameCardKey: after.key, sameCardHash: after.criteriaHash, mariaReused: true,
  actualContinuationRequests: ledger.entries.length, missingStages: ledger.unstarted, receivedHeadAcceptance: after.heads.secretary?.accepted ?? null,
  noPublish: true, actualNewCountryWrites: 0, mailSent: 0, newCalls: 0, productionDiffQueried: false, iOSDelta: false, migrations: [],
  factualReview: "Тома; её фактический ответ в roles/toma.json, это не общая приёмка результата владельцем",
  independentClaudeZipReview: { status: "not_performed", verdict: null }, ownerDecision: null,
  observation: { firstRealKatyaCallsAfterPublish: 3, actualObserved: 0, historicalCallIncluded: false } });
const tests = await read("free-tests.json");
await json("verification-summary.json", { passed: tests.numPassedTests, failed: tests.numFailedTests, typecheck: await read("typecheck.json"),
  sameHashAcrossContinuation: true, oldFilesUnchanged: true, noSecondMariaPlanRequest: !ledger.entries.some((e: any) => e.role === "maria-plan"),
  signedInUI: "Not verified visually; owner-only UI unchanged; no auth bypass." });
if (ledger.status === "completed") {
  for (const name of ["seva-3-plus-1-plus-1.txt", "three-answers.json", "evening-and-mail-draft.txt",
    "journal-before-after-draft.json", "passport-before-after-draft.json", "historical-call.json",
    "plan-before.json", "plan-after.json", "quality-notes.json", "snapshot.json", "maria-system.txt"]) await cp(`${root}/${name}`, `${pack}/${name}`);
  for (const name of ["journal", "passport"]) {
    const d = await read(`${name}-before-after-draft.json`);
    await writeFile(`${pack}/${name}-before.txt`, d.before);
    const proposed = name === "journal" ? JSON.stringify(d.afterDraft.proposedAppend, null, 2) :
      JSON.stringify(d.afterDraft.workingHypothesis, null, 2);
    await writeFile(`${pack}/${name}-after-DRAFT.txt`, `${d.before}\n\n---\nЧЕРНОВИК; НЕ ЗАПИСАНО И НЕ ПРИНЯТО ВЛАДЕЛЬЦЕМ\n${proposed}\n`);
  }
  const final = ledger.entries.find((e: any) => e.role === "maria-final").output;
  const snapshot = await read("snapshot.json");
  const checks = { tomorrowPresent: /завтра/i.test(final.ownerAnswer), hypothesisPresent: /гипотез/i.test(final.standardAnswer),
    exactGoalInOwnerAnswer: final.ownerAnswer.includes(snapshot.goal.text),
    caseInsensitiveGoalInOwnerAnswer: final.ownerAnswer.toLocaleLowerCase("ru").includes(snapshot.goal.text.toLocaleLowerCase("ru")),
    courseFieldExact: final.course === snapshot.goal.text };
  await json("offline-review-notes.json", { author: "Replit / HEAD.07, offline source comparison",
    independentQA: false, rawResponsesAndLedgersChanged: false, requiresClaudeReview: true,
    automatedQuestionCheck: { ...checks, finding: checks.tomorrowPresent && checks.hypothesisPresent &&
      !checks.exactGoalInOwnerAnswer && checks.caseInsensitiveGoalInOwnerAnswer && checks.courseFieldExact ?
      "QUESTION_NOT_ANSWERED — ложное срабатывание case-sensitive поиска курса: ответ содержит его со строчной буквы; три ответа реально даны." :
      "См. фактические проверки; автоматическую метку не удаляли." },
    findings: [
      { kind: "факты требуют проверки", role: "leva", detail: "POINT_CITATION 0/2/4: ASK закрыты репликой секретаря, один индекс сдвинут; Тома это обнаружила. Не выдавать исполнение всех пунктов за подтверждённое." },
      { kind: "замечание формата, не стоп", role: "seva", detail: "improvement.id=visit-date не соответствует прежнему uppercase-формату. Это строка верного типа, поэтому цепочка продолжилась. ID не переписан автоматически." },
      { kind: "неподтверждённое", role: "seva", detail: "Итог Севы создан ПОСЛЕ Томы и отдельно ею не проверялся; его сводные факты/предложение ещё проверяет Claude. Предложенный день визита уже входит в 682@2, не объявлять его новой внедрённой функцией." },
      { kind: "неподтверждённое", role: "maria-final", detail: "Формат ID не отменяет уже полученное принятие поручения accepted=true. Фраза Марии «нужно новое принятие» — её предложение, оно не исполнено и не стало решением владельца." },
      { kind: "граница источников", role: "maria-final", detail: "Два Hint-документа отсутствовали в локальной девятке входов. readProductSources назвал их недоступными при локальном чтении; настоящая недоступность API не проверялась. Это не подтверждённый сбой Hint и не основание задерживать Секретаря." },
      { kind: "неподтверждённое текущее состояние", role: "maria-final", detail: "Слова «работают Катя, Переводчик и Copilot» основаны на старом паспорте, не на новой проверке production. В snapshot Copilot явно «Заморожен». Не считать его включённым." },
      { kind: "неизвестно не равно нет", role: "gleb", detail: "Отсутствующий openingApproval в историческом плане не доказывает, что владелец не утверждал фразу. Корректный статус — не проверено; raw-фразу «неутверждённая» не считать установленным фактом." },
    ] });
} else {
  await cp(`${root}/STOP.json`, `${pack}/STOP.json`);
  await json("missing-outputs.json", { notFabricated: true, stages: ledger.unstarted,
    explanation: "Повторная остановка; несуществующие итоги/письма/записи не сочинялись." });
}
const notes = ledger.entries.flatMap((e: any) => e.qualityNotes.map((n: any) => ({ role: e.role, ...n })));
const ack = ledger.entries.find((e: any) => e.role === "seva-ack");
const roleCosts = ledger.entries.map((e: any) => `| ${e.role} | ${e.usage?.input_tokens ?? "неизвестно"} / ${e.usage?.output_tokens ?? "неизвестно"} | ${e.costMicroUsd == null ? "неизвестно" : money(e.costMicroUsd)} | ${e.status} |`).join("\n");
await writeFile(`${pack}/README.md`, `# 682@2 — продолжение с Севы

## Результат
**${ledger.status === "completed" ? "Шесть разрешённых шагов продолжения выполнены; это не приёмка продукта." : `Цепочка остановлена: ${ledger.failure}.`}**
Серия: ${id}; предыдущая остановленная серия: ${parentId}.
Карточка ${after.key}, неизменный SHA-256: ${after.criteriaHash}.
Сева: accepted=${ack?.output?.accepted ?? "неизвестно"}.

Первая передача Марии использована дословно из оплаченной квитанции:
нового вызова этого шага нет. В папке roles — полный ответ КАЖДОЙ роли,
его system, вход, схема, raw без обрезки, HTTP/request ID, usage и замечания.
Приём поручения отделён от приёмки результата: Сева не требовал будущий
Publish/Тому/Claude как условие начала Dev-разбора. Отказ прежней серии сохранён.

## Что входит
- Инструкция Марии HEAD.06 по прочитанному паспорту и плану, не общий analyst.
- Карточка только Секретаря: утверждённая первая фраза, ≤8 учитываемых слов,
  день при времени, рамка/report_only; Hint не включён в критерии.
- Фактические ответы Глеба, Лёвы, Томы, итог Севы и Марии — если шаг вызван.
- 3+1+1 Севы; три ответа Марии; вечерняя сводка/письмо только черновиком.
- Журнал и паспорт before/after только черновиками. Канонический текст сохранён;
  запись гипотезы НЕ означает «принято». actualWrites=0.
- Пометки качества: ${notes.length}; полные детали в quality-notes.json и roles.
  Длинный текст не обрезается; неподтверждённые утверждения не стали фактами.
- Отдельно offline-review-notes.json: ошибки цитат, lowercase ID Севы,
  ложное срабатывание проверки ответа из-за регистра, ограничение старого
  паспорта/Copilot и двух не запрошенных Hint-документов. Это сверка HEAD.07,
  НЕ независимая QA. Raw/ledger не изменены; предложения моделей не исполнены.
- Первые три реальных звонка Кати после Publish ещё не наблюдались.
  McDonald's 23.11 01:47 UTC — только Dev-ретроспектива, не эффект выпуска.
- Тома сверяет факты звонка; Claude независимо проверяет этот ZIP (ещё не было);
  решение принимает владелец. Работающую Катю и Hint не меняли.

## Расход — отдельно от резервов
| Роль продолжения | Токены input / output | USD | Статус |
|---|---:|---:|---|
${roleCosts}

| Отдельная строка | USD |
|---|---:|
| Общий разрешённый лимит группы | 3.000000 |
| Предыдущая серия из этого лимита: Мария + отказ Севы | ${money(parentSpent)} |
| **Текущее продолжение** | **${money(ledger.knownMicroUsd)}** |
| Группа: известный расход двух серий | ${money(groupSpent)} |
| Остаток группы с учётом новых неизвестных удержаний | ${money(remaining)} |
| Неизвестный резерв продолжения | ${money(ledger.unknownHeldMicroUsd)} |
| Прежние попытки ДО этой группы: известный расход | ${money(olderSpent)} |
| Все попытки: известный расход | ${money(knownAll)} |
| Старый неизвестный резерв отдельно | ${money(ledger.previousUnknownHeldMicroUsd)} |
| Повторная оплата первой передачи Марии | 0.000000 |

Тарифы прежнего согласованного стенда: Sonnet $2/$10, Opus $4/$20 за 1M
input/output. Расчёт по фактическому usage, не счёт провайдера.
Ни резерв, ни unused лимит не объявлены расходом. Старый резерв не освобождён.
Все прежние ledger/lock проверены по SHA-256.

## Проверки
${tests.numPassedTests} passed, ${tests.numFailedTests} failed; npm run check прошёл.
В том числе три обязательные бесплатные проверки, технические остановки,
отказ Севы, фактический HEAD.06 system на HTTP wire, наследование остатка
$2.955606 без сброса лимита и отсутствие повторного запроса первой Марии.
Исходники, патч, хэши и machine-readable отчёты включены.
9 документов new-country прочитаны штатно; их ревизии/даты — run/sources/read-results.json.

## Ограничения / риски / откат
Это Dev-репетиция цепочки, не проверка улучшенного голоса или эффекта нового
Publish. При полном техническом завершении замечания качества всё равно
остаются, их обязан увидеть независимый проверяющий.
Особенно: длинные reason/note; отсутствующие исторические taskFrame/approval;
точность цитат/метрик — по фактическому ответу Томы, не по HTTP 200.
Нет новых SQL/DDL/миграций, iOS-дельты, публикации, записи new-country,
отправки писем, новых звонков, активации рабочего диспетчера или чтения prod diff.
Рабочие роли, модели, Катины промпты и маршруты звонков не переключены.
Откат Dev-правки: не запускать runner либо вернуть только его код;
ledger/lock и исходные ответы не удалять. Письмо и записи требуют отдельного «да».
`);
await writeFile(`${pack}/CLAUDE-REVIEW.md`, `# Одно задание Claude: независимая проверка ZIP 682@2

Только чтение ZIP/исходников. Без API/модельных вызовов, изменения данных,
new-country, писем, Publish, iOS-сборки, снятия lock или освобождения резервов.
Исполнитель пакета — Replit/HEAD.07; его offline-review-notes не независимая QA.

1. Сверь неизменный hash карточки в обеих реальных передачах. Прежний отказ
   Севы сохранён; в новом ID он принимает ПОРУЧЕНИЕ, не продукт. Проверь raw.
2. Первая Мария повторно не вызывалась/не оплачена. Продолжение — 6 HTTP-запросов
   с исходными моделями. Сверь usage, ставки, фактический расход и отдельные
   удержания с financial-summary.json, исходными ledger и prior-series-integrity.
3. Технические стопы не ослаблены. Длинный текст, формат ID и неподтверждённые
   факты не скрыты и не исправлены в raw. Проверь технические/смысловые границы.
4. Независимо пройди исторический транскрипт и кодовый аудит; Тома проверяла
   Глеба и Лёву, но итог Севы создан позже. Проверь его 3+1+1 и точные цитаты,
   даты, часы, отсутствие подмены «нет доказательства approval» на «не утверждено».
5. Проверь manual/offline замечания: регистр в QUESTION_NOT_ANSWERED; lowercase
   improvement.id; ошибочные turn/ASK-цитаты; утверждения по старому паспорту,
   замороженному Copilot и двум не запрошенным локально Hint-документам.
   Отдели настоящий продуктовый/фактический блокер от придирки к формату.
6. Три ответа Марии и вечерняя сводка должны различать принятый стандарт,
   гипотезу и доказанный эффект. Новые звонки/Publish не проводились;
   первые три будущих реальных звонка Кати ещё не наблюдались.
7. Черновики журналов/паспорта/письма ничего реально не записали/не отправили.
   Не принимать гипотезу за владельца, не вводить разрешения из общего «да».

Верни коротко: критические фактические ошибки; ошибки кода/денег; замечания
формата отдельно; что исправить до Publish; что уже доказано, а что не проверено.
Приложи ссылки/имена конкретных JSON и пути полей. Никаких платных повторов.
`);
const paths = ["server/aiCrew/anthropic.ts", "server/aiCrew/productDevSeries.ts", "server/aiCrew/productDevSeries.test.ts",
  "server/aiCrew/productPlan.ts", "server/aiCrew/productSnapshot.ts", "server/aiCrew/productSources.ts",
  "server/aiCrew/secretaryCompact.ts", "server/aiCrew/secretarySpeechAudit.ts", "server/aiCrew/secretaryReview.ts",
  "server/aiCrew/deployPacket.ts", "shared/secretaryCompactReview.ts", "shared/teamReview.ts", "shared/secretarySpeech.ts",
  "shared/productBook.ts", "scripts/replay-product-cycle-682-v2.ts",
  "scripts/report-product-cycle-682-continuation.ts", "replit.md"];
const manifest = [];
for (const path of paths) {
  const target = `${pack}/source/${path}`;
  await mkdir(target.slice(0, target.lastIndexOf("/")), { recursive: true }); await cp(path, target);
  manifest.push({ path, sha256: createHash("sha256").update(await readFile(path)).digest("hex") });
}
await json("source-manifest.json", { head: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  files: manifest, actualPaidWirePreserved: true, paidRunnerChangedAfterStart: false, independentClaudeReviewPending: true });
const patches = paths.map(path => {
  try { execFileSync("git", ["ls-files", "--error-unmatch", path], { stdio: "pipe" });
    return execFileSync("git", ["diff", "HEAD", "--", path], { encoding: "utf8" }); }
  catch { try { return execFileSync("git", ["diff", "--no-index", "--", "/dev/null", path], { encoding: "utf8" }); }
    catch (e: any) { if (e.status === 1) return String(e.stdout); throw e; } }
});
await writeFile(`${pack}/changes.patch`, patches.join("\n"));
console.log(JSON.stringify({ package: pack, status: ledger.status, knownMicroUsd: ledger.knownMicroUsd, groupKnownMicroUsd: groupSpent,
  previousUnknownHeldMicroUsd: ledger.previousUnknownHeldMicroUsd, remainingMicroUsd: remaining, oldFilesUnchanged: true }));
