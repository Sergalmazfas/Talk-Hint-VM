/** Free test transport only; never used as evidence of an actual model answer. */
import { initialState, type CrewState } from "./domain";
import { configureDeploymentCycle } from "./deploymentCycle";
import { deploymentStandard } from "./deployPacket";
import { registerProductPlan, type ProductSources } from "./productPlan";
import type { ProductSnapshot } from "./productSnapshot";
export const fixtureAt = "2026-11-23T18:00:00.000Z";
export class ProductMemory {
  state = initialState();
  async read() { return structuredClone(this.state); }
  async change<T>(f: (s: CrewState) => T, revision?: number) {
    if (revision !== undefined && revision !== this.state.revision) throw Error("STALE_REVISION");
    const next = structuredClone(this.state), result = f(next); next.revision++; this.state = next; return result;
  }
}
export const fixturePlan = () => ({ planId: "682", version: 1,
  ownerGoal: { text: "Универсальный продукт для иммигрантов", ref: "owner:approved-course", at: fixtureAt },
  departments: ["secretary"], change: structuredClone(deploymentStandard),
  criteria: [{ id: "speech-length", text: "Каждая реплика до 8 слов", department: "secretary", maxWords: 8 }] });
export function configuredProduct() {
  const m = new ProductMemory(); m.state.control.enabled = true; m.state.control.dailyLimitMicroUsd = 1916026;
  configureDeploymentCycle(m.state, "owner", { revision: 0, enabled: true, writesApproved: false,
    compactSecretaryEnabled: true, approvalRef: "owner:approved-dev-replay", monthlyLimitMicroUsd: 1916026 });
  const card = registerProductPlan(m.state.deploymentCycle!.product!, fixturePlan(), fixtureAt, "owner:plan-approved");
  return { m, card };
}
export function fixtureSources(): ProductSources {
  return { at: fixtureAt, books: [{ id: "DOC-KNOWLEDGE-SECRETARY-HEAD", revision: 1340, hash: "a".repeat(64),
    updatedAt: fixtureAt, text: JSON.stringify({ format: "fixture", proposedLessons: [] }),
    url: "/api/admin/product-crew/documents/DOC-KNOWLEDGE-SECRETARY-HEAD/download" }],
    reports: [], standards: { secretary: { text: "Первая фраза утверждается владельцем", ref: "owner:accepted-standard" } },
    competitors: [], costs: [], unavailable: [] };
}
export function fixtureAnswer(s: ProductSnapshot) {
  const difference = s.discrepancies[0];
  return { version: 2, snapshotHash: s.hash, course: s.goal?.text ?? "нет данных", works: "Передача ожиданий принята; эффект ещё не проверен",
    progress: "не проверено", why: "Критерии пока не подтверждены источниками", currentSecretaryStandard: s.currentStandards.secretary?.text ?? "нет данных",
    hypothesis: s.cards.at(-1)?.hypothesis ?? "нет данных", lagging: "Не закрыта независимая проверка результата",
    tomorrow: "Сева сопоставляет отчёт с кодовым замером; Тома проверяет доказательства", competitors: "нет данных", costs: "нет данных",
    ownerAnswer: `${s.goal?.text ?? "Цель не передана"}. Передача принята, но эффект не проверен: не хватает согласованных доказательств. Завтра Сева уточняет факты, Тома проверяет. ${s.stale ? "Сводка устарела, нужна новая сверка." : ""}`,
    standardAnswer: `Действующий стандарт: ${s.currentStandards.secretary?.text ?? "нет данных"}. Гипотеза 682 — ${s.cards.at(-1)?.hypothesis ?? "нет данных"}. Это не принятие нового стандарта.`,
    evidenceAnswer: difference ? `Кодовый замер ${difference.measured}, Сева сообщает ${difference.claimed}: расхождение открыто, вопрос руководителю с обеими цитатами. QA не заменяется.` :
      "Недостаточно согласованных источников для вывода о восьми словах: нужны отчёт руководителя и независимая проверка по коду.",
    sourceIds: Object.keys(s.references), criteria: s.criteria.map(c => ({ cardKey: c.cardKey, id: c.id, status: c.status, sourceRefs: c.sourceRefs })),
    journalDraft: "Сверка проведена; непроверенное остаётся непроверенным", passportProposal: null };
}
