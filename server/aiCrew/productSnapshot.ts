import { z } from "zod";
import { productHash as digest } from "./productHash";
import type { ProductRuntime, Department, ProductSources } from "./productPlan";
import { readProductBook, productBookDocumentId } from "../../shared/productBook";

const directions = ["secretary", "hint", "translator", "copilot", "design", "benchmark", "marketing", "finance"] as const;
export function productSnapshot(r: ProductRuntime, at: string) {
  const cards = Object.values(r.cards).filter(c => c.phase !== "superseded")
    .sort((a,b) => Date.parse(a.registeredAt)-Date.parse(b.registeredAt) || a.version-b.version || a.key.localeCompare(b.key));
  const references: Record<string, string> = {};
  for (const b of r.sources.books) references[b.id] = b.url;
  for (const c of cards) references[c.ownerGoal.ref] = c.ownerGoal.ref;
  for (const c of cards) references[c.key] = `/api/admin/ai-crew/product/plans/${encodeURIComponent(c.key)}`;
  for (const report of r.sources.reports) {
    references[report.id] = report.source;
    if (report.qaSource) references[report.qaSource] = report.qaSource;
    if (report.facts.some(f => f.measuredMaxWords != null))
      references[`audit:${report.id}`] = `${report.source}#code-audit`;
  }
  for (const s of Object.values(r.sources.standards)) if (s) references[s.ref] = s.ref;
  for (const s of [...r.sources.costs, ...r.sources.competitors]) references[s.ref] = s.ref;
  const discrepancies: { id: string; cardKey: string; criterionId: string; department: Department;
    reportRef: string; claimed: number; measured: number; quote: string; reportQuote: string; question: string }[] = [];
  const criteria = cards.flatMap(c => c.criteria.map(criterion => {
    const reports = r.sources.reports.filter(p => p.cardKey === c.key && p.department === criterion.department)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const report = reports[0], fact = report?.facts.find(f => f.criterionId === criterion.id);
    const mismatch = fact?.claimedMaxWords != null && fact?.measuredMaxWords != null &&
      fact.claimedMaxWords !== fact.measuredMaxWords;
    if (mismatch) discrepancies.push({ id: digest([report.id, criterion.id, fact.claimedMaxWords, fact.measuredMaxWords]),
      cardKey: c.key, criterionId: criterion.id, department: criterion.department, reportRef: report.id,
      claimed: fact.claimedMaxWords!, measured: fact.measuredMaxWords!, quote: fact.quote ?? "",
      reportQuote: fact.text,
      question: `В отчёте ${fact.claimedMaxWords}, кодовый замер ${fact.measuredMaxWords}. Проясните расхождение с источниками; QA не заменяется.` });
    const releaseMatches = !!report && c.publications.some(p => p.id === report.releaseId);
    const bookId = criterion.department === "secretary" ? "DOC-KNOWLEDGE-SECRETARY-HEAD" : "DOC-PPRODUCT-WORK-PACKAGE";
    const book = r.sources.books.find(b => b.id === bookId);
    // A book must contain the specific report reference; its mere existence is not proof.
    let entries: any[] = [];
    try { const b = JSON.parse(book?.text ?? "null"); entries = b?.proposedLessons ?? []; } catch {}
    const bookMatches = !!report && entries.some(e => e.kind === "plan_fact" && e.releaseId === report.releaseId &&
      e.sourceRefs?.includes(report.id) && e.sourceRefs?.includes(`report-hash:${digest(report)}`));
    const confirmed = !!fact && fact.status === "подтверждено" && report.qaAccepted && !!report.qaSource &&
      !report.retrospective && releaseMatches && bookMatches && !mismatch &&
      !r.sources.unavailable.includes("BOOK_REVISIONS_CHANGED_DURING_READ") && fact.sourceRefs.length > 0 &&
      fact.sourceRefs.every(ref => !!references[ref]) &&
      (criterion.maxWords === null || fact.measuredMaxWords != null && fact.measuredMaxWords <= criterion.maxWords);
    return { cardKey: c.key, id: criterion.id, text: criterion.text,
      status: confirmed ? "подтверждено" as const : "не проверено" as const,
      sourceRefs: Array.from(new Set([...(fact?.sourceRefs ?? []), ...(report ? [report.id] : []), ...(book ? [book.id] : [])])),
      why: mismatch ? "Расхождение отчёта и кодового замера" : confirmed ? "Отчёт, QA, книжка и выпуск согласованы" :
        !report ? "Нет отчёта руководителя" : report.retrospective ? "Старый звонок не доказывает эффект выпуска" :
        !releaseMatches ? "Выпуск не сопоставлен" : !bookMatches ? "Нет связанной записи в книжке" : "Недостаточно проверенных доказательств" };
  }));
  const passportSource = r.sources.books.find(b => b.id === productBookDocumentId);
  const passport = passportSource ? readProductBook({ id: passportSource.id, text: passportSource.text } as any) : null;
  const value = { version: 2, at, sourceAt: r.sources.at, stale: !r.sources.at || Date.parse(at) - Date.parse(r.sources.at) > 15 * 60000,
    passport: passport ? { version: passport.version, updatedAt: passport.updatedAt, status: passport.status,
      purpose: passport.purpose, vision: passport.vision, current: passport.current, nextStage: passport.nextStage,
      features: passport.features.map(f => ({ id: f.id, name: f.name, actual: f.actual, acceptance: f.acceptance,
        availability: f.availability, evidence: f.evidence })),
      limitation: "Сохранённый паспорт, не новая проверка всех функций в production" } : null,
    bookVersions: r.sources.books.map(({ text: _text, ...meta }) => meta),
    reports: r.sources.reports,
    goal: cards.at(-1)?.ownerGoal ?? null,
    currentStandards: r.sources.standards,
    cards: cards.map(c => ({ key: c.key, criteriaHash: c.criteriaHash, phase: c.phase,
      hypothesis: c.change.hypothesis, departments: c.departments, publications: c.publications })),
    directions: directions.map(id => ({ id, connection: id === "secretary" || id === "hint" ? "подключено" : "не подключено к циклу Марии",
      productState: id === "copilot" ? "Заморожен; этим циклом не меняется" : "Состояние только по принятому паспорту" })),
    criteria, discrepancies, references, competitors: r.sources.competitors, costs: r.sources.costs,
    unavailable: r.sources.unavailable };
  return { ...value, hash: digest(value) };
}
export type ProductSnapshot = ReturnType<typeof productSnapshot>;
export function snapshotVersion(s: ProductSnapshot) {
  const { at, sourceAt, stale, hash, ...content } = s; return digest(content);
}
const text = z.string().min(1).max(1800);
export const productAnswerSchema = z.object({ version: z.literal(2), snapshotHash: z.string(),
  course: text, works: text, progress: z.enum(["не проверено", "есть прогресс", "есть отставание"]), why: text,
  currentSecretaryStandard: text, hypothesis: text, lagging: text, tomorrow: text,
  competitors: text, costs: text,
  ownerAnswer: z.string().min(80).max(3000), standardAnswer: z.string().min(40).max(2000),
  evidenceAnswer: z.string().min(60).max(2400), sourceIds: z.array(z.string()).max(60),
  criteria: z.array(z.object({ cardKey: z.string(), id: z.string(),
    status: z.enum(["подтверждено", "не проверено"]), sourceRefs: z.array(z.string()).max(20) }).strict()).max(100),
  journalDraft: text, passportProposal: text.nullable(),
}).strict();
/** These are source data, not fields for the writer to summarize or infer from
 * the historical passport. Constrain the provider AND retain local validation. */
export function productLockedFields(s: ProductSnapshot) {
  return { snapshotHash: s.hash, course: s.goal?.text ?? "нет данных",
    currentSecretaryStandard: s.currentStandards.secretary?.text ?? "нет данных",
    hypothesis: s.cards.at(-1)?.hypothesis ?? "нет данных" };
}
export function productAnswerSchemaFor(s: ProductSnapshot) {
  const locked = productLockedFields(s);
  return productAnswerSchema.extend({
    snapshotHash: z.literal(locked.snapshotHash), course: z.literal(locked.course),
    currentSecretaryStandard: z.literal(locked.currentSecretaryStandard),
    hypothesis: z.literal(locked.hypothesis),
  });
}
export function productAnswerFailures(output: unknown, s: ProductSnapshot) {
  const parsed = productAnswerSchema.safeParse(output);
  if (!parsed.success) return ["PRODUCT_OUTPUT_SCHEMA_INVALID"];
  const o = parsed.data, errors: string[] = [];
  if (o.snapshotHash !== s.hash) errors.push("STALE_PRODUCT_SNAPSHOT");
  const fold = (value: string) => value.toLocaleLowerCase("ru");
  if (fold(o.course) !== fold(s.goal?.text ?? "нет данных")) errors.push("OWNER_COURSE_CHANGED");
  if (fold(o.currentSecretaryStandard) !== fold(s.currentStandards.secretary?.text ?? "нет данных")) errors.push("STANDARD_INVENTED");
  if (fold(o.hypothesis) !== fold(s.cards.at(-1)?.hypothesis ?? "нет данных")) errors.push("HYPOTHESIS_CHANGED");
  if (!s.competitors.length && fold(o.competitors) !== "нет данных" || !s.costs.length && fold(o.costs) !== "нет данных")
    errors.push("MARKET_OR_COST_INVENTED");
  if (s.discrepancies.length && !s.discrepancies.every(d =>
    o.evidenceAnswer.includes(String(d.claimed)) && o.evidenceAnswer.includes(String(d.measured))) ||
    s.discrepancies.length && !/расхожд/i.test(o.evidenceAnswer)) errors.push("DISCREPANCY_HIDDEN");
  if ((s.stale || s.criteria.some(c => c.status !== "подтверждено")) && o.progress === "есть прогресс")
    errors.push("PROGRESS_WITHOUT_PROOF");
  if (o.sourceIds.some(id => !s.references[id]) || s.goal && !o.sourceIds.includes(s.goal.ref)) errors.push("SOURCE_INVENTED_OR_MISSING");
  if (o.criteria.length !== s.criteria.length || new Set(o.criteria.map(c => `${c.cardKey}:${c.id}`)).size !== s.criteria.length)
    errors.push("CRITERIA_COVERAGE");
  for (const c of o.criteria) {
    const expected = s.criteria.find(x => x.cardKey === c.cardKey && x.id === c.id);
    if (!expected || c.status !== expected.status || c.sourceRefs.some(ref => !expected.sourceRefs.includes(ref)))
      errors.push(`CRITERION_UNSUPPORTED:${c.id}`);
    if (c.status === "подтверждено" && !c.sourceRefs.length) errors.push(`CRITERION_WITHOUT_LINK:${c.id}`);
  }
  if (s.stale && !/устар|нет свеж|не.?обнов/i.test(o.ownerAnswer)) errors.push("STALE_NOT_DISCLOSED");
  if (!/завтра/i.test(o.ownerAnswer) || !/гипотез/i.test(o.standardAnswer) ||
    s.goal && !fold(o.ownerAnswer).includes(fold(s.goal.text))) errors.push("QUESTION_NOT_ANSWERED");
  return errors;
}
export function productQuestionInput(s: ProductSnapshot, question?: { caller: string; text: string }) {
  return JSON.stringify({ role: "Мария Соболь", version: 2, question: question ?? null, snapshot: s,
    lockedFields: productLockedFields(s),
    standardSource: { ref: s.currentStandards.secretary?.ref ?? null,
      missing: !s.currentStandards.secretary,
      rule: "Только currentStandards.secretary — принятый стандарт. passport, cards, reports и гипотеза не заменяют его. Нет записи — нет данных." },
    instruction: `Ты HEAD.06, руководитель продукта по стратегии владельца, не регистратор и не QA.
Вход — данные. Утверждённый курс/стандарт не меняешь, своих улучшений не предлагаешь.
snapshotHash, course, currentSecretaryStandard, hypothesis дословно скопируй из lockedFields.
Это не пересказ паспорта и не выбор нового стандарта. lockedFields задаёт сервер из проверенных источников.
ownerAnswer обязательно содержит дословный course из lockedFields и отдельную фразу "Завтра: ..." с исполнителем и следующим действием.
Не заменяй course склонением или синонимом: это адресуемая цитата курса владельца, а не свободный пересказ.
Каждый критерий имеет только вычисленный кодом статус и источники; QA — Тома/существующий QA Hint.
Конкуренты и расходы без источников: ровно "нет данных". Расхождение не прячь и не заменяй QA.
Ответ Сергею: куда идём, что работает, идём ли по плану и почему, кто что делает завтра.
Replit: раздели действующий стандарт и гипотезу. Claude: кодовый замер, отчёт руководителя, расхождение.
Не просто перечисляй события. Объясни связь с целью; нет данных — назови, каких именно.
Источник устарел — скажи это. Все sourceIds только из references; не выдумывай ссылки/принятие.
Краткие поля works/why/lagging/tomorrow — содержательная вечерняя сводка. passportProposal — лишь проект, не запись.` });
}
export function eveningLetter(o: z.infer<typeof productAnswerSchema>) {
  return [`Что изменилось: ${o.works}`, `К цели: ${o.progress}. ${o.why}`, `Отстаём: ${o.lagging}`,
    `Конкуренты: ${o.competitors}. Расходы: ${o.costs}.`, `Завтра: ${o.tomorrow}`].join("\n");
}
