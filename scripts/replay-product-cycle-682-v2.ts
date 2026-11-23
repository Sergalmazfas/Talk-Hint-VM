/**
 * Owner-authorised new series, isolated from all previous locks and runtime.
 * --prepare reads existing documents via normal get_document; no mutations.
 * --paid requires this series' free tests; seven calls maximum, no retries.
 */
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import { initialState } from "../server/aiCrew/domain";
import { emptyProduct, registerProductPlan, planReceiptSchema, headReceiptSchema, productCardView, type PlanInput } from "../server/aiCrew/productPlan";
import { productSnapshot, productQuestionInput, productAnswerSchema, productAnswerFailures, eveningLetter } from "../server/aiCrew/productSnapshot";
import { readProductSources } from "../server/aiCrew/productSources";
import { compactIntakeInput, compactIntakeValidator, compactInput, compactSchema, compactFailures, attachSpeechAudit } from "../server/aiCrew/secretaryCompact";
import { teamIntakeSchema } from "../shared/teamReview";
import { SECRETARY_AGENTS, secretaryCharacters } from "../server/aiCrew/secretaryReview";
import { AnthropicCrewProvider, CREW_SYSTEM } from "../server/aiCrew/anthropic";
import { DevPaidSeries, mariaDevSystem, continuationAuthority, sevaAssignmentInstruction } from "../server/aiCrew/productDevSeries";
import { productHash as digest } from "../server/aiCrew/productHash";
import { productBookDocumentId } from "../shared/productBook";
import { journalDocumentId } from "../server/productCrew/knowledgeAppend";

const seriesId = process.argv.find(a => a.startsWith("--series="))?.slice(9);
if (!seriesId || !/^682-v2-[a-zA-Z0-9-]+$/.test(seriesId)) throw Error("EXPLICIT_NEW_SERIES_ID_REQUIRED");
const dir = `generated-artifacts/${seriesId}`;
const continuedFrom = process.argv.find(a => a.startsWith("--continue-from="))?.slice(16);
if (continuedFrom && (!/^682-v2-[a-zA-Z0-9-]+$/.test(continuedFrom) || continuedFrom === seriesId))
  throw Error("INVALID_CONTINUATION_ID");
const continuationDir = continuedFrom ? `generated-artifacts/${continuedFrom}` : null;
try {
  await access(`${dir}/series.lock`);
  throw Error("EXISTING_SERIES_IS_IMMUTABLE_USE_REPORT_ONLY");
} catch (error: any) {
  if (error.code !== "ENOENT") throw error;
}
const json = async (name: string, value: unknown) => {
  await mkdir(`${dir}/${name.split("/").slice(0, -1).join("/")}`, { recursive: true });
  await writeFile(`${dir}/${name}`, JSON.stringify(value, null, 2));
};
const oldFiles = ["generated-artifacts/secretary-682/ledger.json",
  "generated-artifacts/secretary-682-v2/paid/ledger.json", "generated-artifacts/secretary-682-v2/paid-series.lock",
  ...(continuationDir ? [`${continuationDir}/ledger.json`, `${continuationDir}/series.lock`] : [])];
const oldHashes = await Promise.all(oldFiles.map(async path => ({ path, sha256: createHash("sha256").update(await readFile(path)).digest("hex") })));
if (process.argv.includes("--prepare")) {
  const ids = ["DOC-TEAM-HEAD06", "DOC-TALKHINT-PRODUCT-PASSPORT", "DOC-TALKHINT-IMPROVEMENT-JOURNAL",
    "DOC-KNOWLEDGE-SECRETARY-HEAD", "DOC-KNOWLEDGE-SECRETARY-LAB", "DOC-KNOWLEDGE-SECRETARY-QA",
    "DOC-PLANNED-secretary-project-head", "DOC-PLANNED-secretary-lab-engineer", "DOC-PLANNED-secretary-qa"];
  const reads = [];
  for (const documentId of ids) {
    const response = await fetch("https://talkhint.app/api/product-crew/mcp", { method: "POST", redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: { "Content-Type": "application/json", "x-api-key": process.env.PRODUCT_CREW_KEY ?? "" },
      body: JSON.stringify({ jsonrpc: "2.0", id: documentId, method: "tools/call", params: { name: "get_document", arguments: { documentId } } }) });
    const wire = await response.json();
    const result = wire?.result?.structuredContent?.result ?? (() => { try { return JSON.parse(wire.result.content[0].text); } catch { return null; } })();
    const ok = response.ok && result?.id === documentId && typeof result.text === "string" && !wire?.result?.isError;
    reads.push({ documentId, at: new Date().toISOString(), ok, http: response.status, revision: result?.revision, updatedAt: result?.updatedAt,
      textSha256: ok ? createHash("sha256").update(result.text).digest("hex") : null });
    if (ok) await json(`sources/${documentId}.json`, result);
  }
  await json("sources/read-results.json", reads); await json("immutable-prior-files.json", oldHashes);
  console.log(JSON.stringify({ readOnly: true, documents: reads.length, allRead: reads.every(r => r.ok), revisions: [...new Set(reads.map(r => r.revision))] }));
  if (reads.some(r => !r.ok)) process.exitCode = 1;
  process.exit();
}
const raw = JSON.parse(await readFile("generated-artifacts/secretary-team-audit/source-evidence.json", "utf8"));
const sourceReads = JSON.parse(await readFile(`${dir}/sources/read-results.json`, "utf8"));
if (sourceReads.some((r: any) => !r.ok)) throw Error("CANONICAL_DOCUMENT_MISSING");
const docs = await Promise.all(sourceReads.map(async (r: any) => JSON.parse(await readFile(`${dir}/sources/${r.documentId}.json`, "utf8"))));
const previous = JSON.parse(await readFile("generated-artifacts/secretary-682-v2/paid/plan-before.json", "utf8"));
const p = emptyProduct();
const { planId, version, ownerGoal, change, departments, criteria } = previous;
registerProductPlan(p, { planId, version, ownerGoal, change, departments, criteria }, previous.registeredAt, previous.registrationRef);
const at = new Date().toISOString();
const newPlan: PlanInput = { planId: "682", version: 2, ownerGoal: { ...ownerGoal, at, ref: "owner:682-v2-authorized-new-3-usd-series" },
  departments: ["secretary"], criteria: criteria.filter((c: any) => c.department === "secretary"),
  change: { ...change, checks: { ...change.checks, pasha: [],
    toma: ["Независимо сверить факты каждого действия Глеба и Лёвы по плану/транскрипту/кодовым числам", "Непроверенное отметить; Claude проверяет ZIP отдельно"],
    maria: ["Передать только Севе, получить новое принятие", "Сверить ожидание → факт, не заменить Тому",
      "Окно после Publish: первые 3 реальных звонка Кати; старый McDonald's — только Dev", "Решение владельцу; журнал/паспорт/письмо — черновики"] },
    after: `${change.after} Факты сверяет Тома; ZIP независимо проверяет Claude; решение — владелец.`,
    hypothesis: `${change.hypothesis} Проверка эффекта после Publish — первые 3 реальных звонка Кати; старый McDonald's в них не входит.`,
  } };
let card = registerProductPlan(p, newPlan, at, "owner:682-v2-new-series-approved");
const continuation = continuationDir ? continuationAuthority(
  JSON.parse(await readFile(`${continuationDir}/ledger.json`, "utf8")),
  JSON.parse(await readFile(`${continuationDir}/plan-before.json`, "utf8"))) : undefined;
if (continuationDir && continuation) {
  const preserved = JSON.parse(await readFile(`${continuationDir}/plan-before.json`, "utf8"));
  const exactInput = { planId: preserved.planId, version: preserved.version, ownerGoal: preserved.ownerGoal,
    change: preserved.change, departments: preserved.departments, criteria: preserved.criteria };
  if (digest(exactInput) !== preserved.criteriaHash) throw Error("REUSED_CARD_HASH_INVALID");
  card = { ...preserved, phase: "registered", heads: {}, publications: [], maria: {
    at: continuation.reusedReceipt.completedAt, raw: continuation.reusedReceipt.output, note: continuation.reusedReceipt.output.note } };
  p.cards[card.key] = card;
  await json("reused-maria-receipt.json", { ...continuation.reusedReceipt, reusedFromSeries: continuedFrom, chargedAgainMicroUsd: 0 });
}
const mariaPassport = JSON.parse(docs.find(d => d.id === "DOC-TEAM-HEAD06").text);
const mariaSystem = mariaDevSystem(mariaPassport);
const stages = [
  { role: "maria-plan", model: "claude-opus-5-5", maxTokens: 1200, maxWireBytes: 80000, rate: 4 },
  { role: "seva-ack", model: "claude-sonnet-5-5", maxTokens: 1000, maxWireBytes: 80000, rate: 2 },
  { role: "gleb", model: "claude-sonnet-5-5", maxTokens: 3000, maxWireBytes: 65000, rate: 2 },
  { role: "leva", model: SECRETARY_AGENTS[0].modelId, maxTokens: 3400, maxWireBytes: 95000, rate: 2 },
  { role: "toma", model: SECRETARY_AGENTS[1].modelId, maxTokens: 4500, maxWireBytes: 120000, rate: 4 },
  { role: "seva", model: SECRETARY_AGENTS[2].modelId, maxTokens: 3500, maxWireBytes: 145000, rate: 2 },
  { role: "maria-final", model: "claude-opus-5-5", maxTokens: 4800, maxWireBytes: 135000, rate: 4 },
].filter(s => !continuation || s.role !== "maria-plan")
  .map(s => ({ ...s, reserve: (s.maxWireBytes + 4096) * s.rate + s.maxTokens * s.rate * 5 }));
const maximumReserve = stages.reduce((n, s) => n + s.reserve, 0);
const limitMicroUsd = continuation?.limitMicroUsd ?? 3000000;
if (maximumReserve > limitMicroUsd) throw Error("MAXIMUM_SERIES_ENVELOPE_EXCEEDS_NEW_LIMIT");
await json("preflight.json", { seriesId, maximumReserve, limitMicroUsd, stages, continuation,
  previousKnownMicroUsd: 36160, previousUnknownHeldMicroUsd: 66970, oldReservesExcludedByExplicitOwnerDecision: true,
  effects: { publish: false, newCountryWrites: false, mail: false, calls: false, productionDiff: false } });
await json("plan-before.json", card);
await writeFile(`${dir}/maria-system.txt`, mariaSystem);
if (!process.argv.includes("--paid")) { console.log(JSON.stringify({ preflightOnly: true, maximumReserve, planKey: card.key, hash: card.criteriaHash })); process.exit(); }
const free = JSON.parse(await readFile(`${dir}/free-tests.json`, "utf8"));
const typecheck = JSON.parse(await readFile(`${dir}/typecheck.json`, "utf8"));
if (free.numFailedTests || free.numFailedTestSuites || typecheck.exitCode !== 0 ||
  !["a: note 958", "b: wrong department", "c: old invalid"].every(prefix =>
    free.testResults.some((s: any) => s.assertionResults.some((t: any) => t.title.startsWith(prefix) && t.status === "passed"))))
  throw Error("FREE_TESTS_NOT_GREEN");
if (sourceReads.some((r: any) => Date.now() - Date.parse(r.at) > 60 * 60000)) throw Error("SOURCES_TOO_OLD");
const series = new DevPaidSeries(dir, stages, new AnthropicCrewProvider());
await series.start(seriesId, oldFiles, continuation);
const sanitize = (v: any): any => {
  if (typeof v === "string") return v.replace(/Quinson\s+Davis/gi, "[CONTACT_1]").replace(/Sergey\s+Korobeynikov/gi, "Sergey")
    .replace(/\+1\d{10}\b/g, "[PHONE_1]").replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[EMAIL_1]");
  if (Array.isArray(v)) return v.map(sanitize);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sanitize(x)]));
  return v;
};
const state = initialState();
const review: any = sanitize(structuredClone(raw.crewTask.secretaryReview)), evidence = review.evidence;
evidence.retrospective = true;
delete evidence.expectations; delete evidence.measurements; delete evidence.teamIntake; delete evidence.deploymentAssignment;
attachSpeechAudit(evidence, ["Sergey", "Katya", "Катя", "[CONTACT_1]"]);
if (evidence.speechAudit.longest?.words !== 33) throw Error("HISTORICAL_AUDIT_CHANGED");
review.characters = secretaryCharacters({ documents: docs } as any);
delete review.authorId; delete review.reviewId; delete review.summaryId;
review.validationFailures = {};
const frame = { card: productCardView(card), reviewPolicy: {
  factualCheck: "Тома, независимо по первичным источникам", zipReview: "Claude, ещё не выполнялась", decision: "владелец",
  observation: { afterPublishOnly: true, realCalls: 3, historicalMcDonaldsCounts: false },
  context: "Старый звонок проверяет только цепочку в Dev; продукт/стандарт/права не приняты этим прогоном" } };
const framed = (input: string) => JSON.stringify({ ...JSON.parse(input), ownerApprovedReviewFrame: frame });
const quality = (role: string) => series.ledger.entries.find((e: any) => e.role === role)?.qualityNotes ?? [];
try {
  const maria = continuation?.reusedReceipt.output ?? await series.run("maria-plan", JSON.stringify({ role: "Мария Соболь", instruction:
    "Верни квитанцию передачи Севе только secretary. Повтори criteriaHash и hypothesis точно из card. note кратко: что передаёшь, что ещё не проверено. Сева принимает заново.",
    ...frame }), mariaSystem, planReceiptSchema(card), o => [
      ...(o.criteriaHash !== card.criteriaHash ? ["HASH_NOT_CONFIRMED"] : []),
      ...(o.hypothesis !== card.change.hypothesis ? ["HYPOTHESIS_NOT_CONFIRMED"] : [])]);
  card.maria = { at: new Date().toISOString(), note: maria.note, raw: maria };
  await json("maria-plan.json", maria);
  const ack = await series.run("seva-ack", JSON.stringify({ role: "Сева Секретарев",
    instruction: sevaAssignmentInstruction,
    availableInputs: { historicalCall: "saved McDonald's 2026-11-23T01:47:03.714146 UTC", transcriptTurns: evidence.transcript.length,
      codeAudit: evidence.speechAudit, sourceAssignment: "Детальный план и транскрипт — на следующих шагах Глеб/Лёва/Тома" },
    ...frame, maria }), CREW_SYSTEM, headReceiptSchema(card, "secretary"),
    o => o.criteriaHash === card.criteriaHash ? [] : ["HASH_NOT_CONFIRMED"]);
  card.heads.secretary = { at: new Date().toISOString(), accepted: ack.accepted, reason: ack.reason, requestId: `${seriesId}:seva-ack` };
  card.phase = "accepted";
  await json("seva-ack.json", ack);
  // Card/hash acknowledgements remain raw receipts; no bootstrap import or external effect is performed.
  const intake = await series.run("gleb", framed(compactIntakeInput(evidence)), CREW_SYSTEM, teamIntakeSchema,
    o => { const result = compactIntakeValidator(evidence.intakeSource).safeParse(o);
      return result.success ? [] : result.error.issues.map(i => `INTAKE_UNVERIFIED:${i.path.join(".")}:${i.code}`); });
  evidence.teamIntake = { output: intake, primary: intake, qualityNotes: quality("gleb"), note: "Dev replay, не действующая карточка пользователя" };
  await json("gleb.json", { output: intake, qualityNotes: quality("gleb") });
  for (const [i, stage] of ["author", "review", "summary"].entries()) {
    const role = ["leva", "toma", "seva"][i];
    review.status = stage;
    const result = await series.run(role, framed(compactInput(state, review, "historical-mcdonalds")), CREW_SYSTEM, compactSchema(stage),
      o => compactFailures(stage, o, evidence).map(f => `FACT_OR_FORMAT_UNVERIFIED:${f}`));
    await json(`${role}.json`, { output: result, qualityNotes: quality(role) });
    const id = `dev-${role}`;
    state.documents.push({ id, taskId: "historical-mcdonalds", runId: seriesId, agentId: SECRETARY_AGENTS[i].agentId,
      at: new Date().toISOString(), text: JSON.stringify(result), status: "proposed" });
    if (stage === "author") { review.authorId = id; review.authorValid = quality(role).length === 0; }
    if (stage === "review") { review.reviewId = id;
      review.verdict = result.checks.length === 8 && result.checks.every((c: any) => c.confirmed === true) && quality(role).length === 0 ? "confirmed" : "not_confirmed"; }
    if (stage === "summary") review.summaryId = id;
    review.validationFailures[stage] = quality(role);
  }
  const summary = JSON.parse(state.documents.find(d => d.id === review.summaryId)!.text);
  const toma = JSON.parse(state.documents.find(d => d.id === review.reviewId)!.text);
  const reportId = "dev-mcdonalds-2026-11-23T0147Z";
  p.sources = await readProductSources({ owner: "isolated-dev-owner", at: sourceReads.at(-1).at, reports: [],
    repo: { readDocumentSnapshot: async (_o: string, _h: string, id: string) => {
      const d = docs.find(d => d.id === id); return d ? { revision: d.revision, document: d } : undefined; } } as any });
  p.sources.reports = [{ id: reportId, cardKey: card.key, department: "secretary", at: new Date(raw.call.ended_at).toISOString(),
    releaseId: digest([raw.prodBuild.commit, raw.prodBuild.sourceHash, raw.prodBuild.builtAt]), source: "./historical-call.json",
    qaSource: "./toma.json", qaAccepted: review.verdict === "confirmed", retrospective: true,
    headSummary: JSON.stringify(summary), facts: card.criteria.map(c => {
      const f = summary.planFact.find((f: any) => f.expectation === c.text || c.maxWords !== null && /слов|words/i.test(f.expectation));
      return { criterionId: c.id, status: "не проверено", text: f?.fact ?? "Не сопоставлено; только ретроспектива",
        sourceRefs: [reportId, ...(c.maxWords === null ? [] : [`audit:${reportId}`])],
        ...(c.maxWords === null ? {} : { measuredMaxWords: evidence.speechAudit.longest.words, quote: evidence.speechAudit.longest.quote }) }; }) }];
  p.sources.costs = [{ text: `Dev: расход продолжения до последнего запроса $${(series.ledger.knownMicroUsd / 1e6).toFixed(6)}; предыдущая серия из этих $3 — $${((continuation?.continuedKnownMicroUsd ?? 0) / 1e6).toFixed(6)}; прежний известный до общего лимита $3 — $0.036160; прежний неизвестный резерв $0.066970 отдельно, не расход. Итог нового запроса появится в ledger.`,
    ref: "./ledger.json" }];
  const snapshot = productSnapshot(p, new Date().toISOString());
  await json("snapshot.json", snapshot);
  await json("historical-call.json", { startedAt: raw.call.started_at, endedAt: raw.call.ended_at,
    actualBuild: raw.prodBuild, evidence, retrospective: true, newObservationCount: 0, toma, headSummary: summary, independentClaudeReview: null });
  const finalQuestion = JSON.parse(productQuestionInput(snapshot, {
    caller: "owner", text: "Три вопроса: 1. Мария, что у нас с продуктом — куда идём, что работает, по плану ли и кто что делает завтра? 2. Какой стандарт Секретаря действует, что гипотеза? 3. На чём основан вывод по 8 словам? Дай также вечернюю сводку, журнал и предложение паспорта ТОЛЬКО черновиками. Первые 3 реальных звонка после Publish ещё не были." }),
  );
  const finalInput = JSON.stringify({ ...finalQuestion, independentFactualCheck: toma,
    previousRoleQuality: series.ledger.entries.map((e: any) => ({ role: e.role, notes: e.qualityNotes })),
    ownerApprovedReviewFrame: frame });
  const final = await series.run("maria-final", finalInput,
    mariaSystem, productAnswerSchema, o => productAnswerFailures(o, snapshot));
  await json("maria-final.json", { output: final, qualityNotes: quality("maria-final") });
  const finalWarning = quality("maria-final").length ? "Не проверено: итог содержит замечания качества; см. quality-notes.json.\n" : "";
  await json("three-answers.json", { owner: final.ownerAnswer, replit: final.standardAnswer, claude: final.evidenceAnswer,
    factualStatus: "не проверено: ретроспектива, не доказательство эффекта", qualityNotes: quality("maria-final") });
  await writeFile(`${dir}/evening-and-mail-draft.txt`, `ЧЕРНОВИК. Не отправлено. Решение владельца и проверка ZIP Claude ещё не получены.\n${finalWarning}${eveningLetter(final)}\n`);
  const receipt = (r: any) => `${r.text}${review.verdict === "confirmed" ? "" : " (не подтверждено проверкой)"}${quality("seva").length ? " [не проверено: замечания к ответу Севы]" : ""}`;
  await writeFile(`${dir}/seva-3-plus-1-plus-1.txt`,
    [...summary.learned.map((r: any) => `Что узнали: ${receipt(r)}`), `Где сломалось: ${receipt(summary.broken)}`,
      `Одно улучшение: ${summary.improvement ? `${summary.improvement.id} — да/нет: ${receipt(summary.improvement)}` : "нет доказательного предложения"}`,
      "Dev, ретроспектива; не отправлено, решение владельца не получено."].join("\n"));
  const journal = docs.find(d => d.id === journalDocumentId), passport = docs.find(d => d.id === productBookDocumentId);
  await json("journal-before-after-draft.json", { previewOnly: true, actualWrites: 0, source: journal.id, revision: journal.revision,
    before: journal.text, afterDraft: { original: journal.text, proposedAppend: {
      cardKey: card.key, status: "гипотеза", text: final.journalDraft, observation: frame.reviewPolicy.observation,
      sourceRefs: final.sourceIds, qualityNotes: quality("maria-final") } } });
  await json("passport-before-after-draft.json", { previewOnly: true, actualWrites: 0, source: passport.id, revision: passport.revision,
    before: passport.text, afterDraft: { acceptedPassportUnchanged: passport.text,
      workingHypothesis: { cardKey: card.key, text: final.passportProposal, observation: frame.reviewPolicy.observation,
        status: "гипотеза, не принято", ownerDecision: null, independentClaudeReview: null } } });
  await json("plan-after.json", card);
} catch (error) {
  series.ledger.status = "stopped_no_retry";
  series.ledger.failure ??= error instanceof Error ? error.message : "UNKNOWN";
  const ack = series.ledger.entries.find((e: any) => e.role === "seva-ack")?.output;
  if (ack?.department === "secretary" && ack.accepted === false) {
    card.phase = "rejected";
    card.heads.secretary = { at: new Date().toISOString(), accepted: false, reason: ack.reason, requestId: `${seriesId}:seva-ack` };
  }
  await json("plan-after.json", card);
  await json("STOP.json", { reason: series.ledger.failure, missingStages: series.ledger.unstarted, retryPermitted: false });
} finally {
  await series.finish();
  await json("quality-notes.json", series.ledger.entries.map((e: any) => ({ role: e.role, notes: e.qualityNotes, technicalFailures: e.technicalFailures ?? [] })));
  await json("cost-by-role.json", { seriesId, limitMicroUsd, continuation, roles: series.ledger.entries.map((e: any) => ({
    role: e.role, model: e.actualModel, usage: e.usage, actualCostMicroUsd: e.costMicroUsd,
    retainedReserveMicroUsd: e.status === "unknown_no_retry" ? e.reserve : 0, status: e.status })),
    newKnownMicroUsd: series.ledger.knownMicroUsd, newUnknownHeldMicroUsd: series.ledger.unknownHeldMicroUsd,
    previousKnownMicroUsd: 36160, previousUnknownHeldMicroUsd: 66970, previousHeldDoesNotConsumeNewLimit: true,
    pricing: "Утверждённые ставки стенда: Sonnet $2/$10, Opus $4/$20 за 1M input/output; расчёт по фактическому usage, не счёт провайдера." });
  console.log(JSON.stringify({ seriesId, status: series.ledger.status, knownMicroUsd: series.ledger.knownMicroUsd,
    requests: series.ledger.entries.length, unknownHeldMicroUsd: series.ledger.unknownHeldMicroUsd, missing: series.ledger.unstarted }));
}
if (series.ledger.status !== "completed") process.exitCode = 1;
