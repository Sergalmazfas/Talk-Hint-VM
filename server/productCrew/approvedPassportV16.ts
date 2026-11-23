import { createHash } from "node:crypto";
import { z } from "zod";
import { productBookDocumentId, productBookMarker, readProductBook, type ProductBook, type ProductBookFeature } from "../../shared/productBook";
import type { ModelCommand, ProjectModelState } from "../../shared/projectModel";
import { ModelError } from "../projectModel/modelError";
import { approvedPassportV16Text } from "./approvedPassportV16Text";

export const passportV16Approval = {
  sourceHash: "c83f6aa285c6a3d962b1941327513897ed615439b816abf45e1d618e8d65cc35",
  approvedTextHash: "9dd5fe26d3194b451f95f21bbb39907285afbe71b18f046129e9a30b13cae3d7",
  approvedDocumentHash: "cab5f58ffd729909e57b4e34da55218e4912f4a3a083982e03bdb3c876129ef9",
  archiveId: "DOC-TALKHINT-PRODUCT-PASSPORT-V15-C83F6AA2",
  ownerDecisionRef: "owner:2026-11-23:passport-v16-text-approved",
} as const;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
export const saveApprovedPassportV16Input = z.object({
  revision: z.number().int().nonnegative(), requestId: z.string().uuid(),
  reason: z.literal("Сохранить утверждённый v16 и неизменный архив v15"),
  documentHash: z.literal(passportV16Approval.sourceHash),
  approvedTextHash: z.literal(passportV16Approval.approvedTextHash),
  approvedDocumentHash: z.literal(passportV16Approval.approvedDocumentHash),
  ownerDecisionRef: z.literal(passportV16Approval.ownerDecisionRef),
}).strict();

/** Fixed approved text only; no caller-supplied document IDs, body, status or version. */
export function passportV16DocumentText() {
  if (sha(approvedPassportV16Text) !== passportV16Approval.approvedTextHash) throw Error("APPROVED_PASSPORT_TEXT_CHANGED");
  // Only execution-state labels change when the approved draft is actually
  // recorded; its substantive wording remains hash-pinned to the owner text.
  const recordedText = approvedPassportV16Text
    .replace("Черновик с правками владельца; ожидает финального «да». Не записан в new-country.",
      "Утверждённый владельцем снимок; записан в new-country.")
    .replace("Перед записью v16 необходимо сохранить адресуемый архив v15 штатной операцией/историей и проверить чтение по версии и хэшу; способ архивной адресации этим черновиком не объявлен реализованным.",
      `Адресуемый архив v15: ${passportV16Approval.archiveId}; исходный текст сохранён без изменений по хэшу выше. Архив и текущий документ перечитываются после записи.`)
    .replace("после принятия этого текста и готовности разрешённого контура",
      "после записи этого текста и готовности разрешённого контура")
    .replace("этот черновик ничего не публикует и не включает.",
      "запись паспорта ничего не публикует и не включает.");
  if (recordedText === approvedPassportV16Text || recordedText.includes("Не записан в new-country.") ||
      recordedText.includes("этот черновик")) throw Error("APPROVED_PASSPORT_STATE_TRANSITION_FAILED");
  const sections = new Map<string, string>();
  for (const part of recordedText.split("\n## ").slice(1)) {
    const first = part.indexOf("\n");
    sections.set(part.slice(0, first), part.slice(first + 1).trim());
  }
  const section = (name: string) => {
    const text = sections.get(name);
    if (!text) throw Error("APPROVED_PASSPORT_SECTION_MISSING");
    return text;
  };
  const features = [
    ["secretary", "Секретарь / Катя"], ["hint", "Hint"], ["translator", "Переводчик"],
    ["copilot", "Copilot"], ["chat", "Чат «Болтун» / Агата"], ["ios", "iOS"],
  ].map(([id, name]): ProductBookFeature => ({
    id, name, behavior: "См. фактическое состояние направления", actual: section(name), platform: "Снимок на 23.11.2026",
    evidence: "Источники и границы — в текущем паспорте; iOS — подтверждение владельца",
    implementation: "Наличие кода не доказывает включение", verification: "Уровень проверки указан в тексте направления",
    availability: "См. фактическое состояние направления", acceptance: "Текст принят владельцем; эффект Dev не принят",
    errors: "", limitations: "", dependencies: "", requests: "", responsible: "", receiver: "Владелец",
    resources: "", next: "", priority: "", rationale: "", deadline: "",
  }));
  const book: ProductBook = {
    version: 16, updatedAt: "2026-11-23", snapshotDate: "2026-11-23", status: "Текст принят владельцем",
    lifecycle: "Снимок текущего состояния, не приёмка Dev-эффекта",
    purpose: section("Курс"), vision: section("Курс"), b2c: "Иммигранты, любая профессия", b2b: "Нет данных",
    current: section("Источники и границы"), nextStage: section("Следующий выпуск"),
    completion: "Отдельный Publish владельцем и наблюдение первых трёх новых звонков",
    features, legal: "Нет данных в утверждённом снимке", finance: "Юнит-экономика — нет данных; целевой бюджет команды — $20/месяц",
    responsibilities: section("Команда и ближайшая проверка"), contradictions: section("Известные проблемы"),
    roadmap: section("Следующий выпуск"),
    previousPassport: `${passportV16Approval.archiveId}; sourceDocumentId=${productBookDocumentId}; version=15; sha256=${passportV16Approval.sourceHash}`,
    approvedSource: { textHash: passportV16Approval.approvedTextHash, ownerDecisionRef: passportV16Approval.ownerDecisionRef },
    archiveRef: { documentId: passportV16Approval.archiveId, sourceDocumentId: productBookDocumentId,
      version: 15, sha256: passportV16Approval.sourceHash },
  };
  // No embedded prior text. The verbatim approved source remains visible, while
  // the structured block is compatible with the existing web book/readers.
  const text = `${recordedText}\n${productBookMarker}\n${JSON.stringify(book)}`;
  if (text.length > 20_000 || readProductBook({ text } as any)?.version !== 16 ||
      sha(text) !== passportV16Approval.approvedDocumentHash)
    throw Error("APPROVED_PASSPORT_FORMAT_OR_SIZE");
  return text;
}

export function approvedPassportV16Commands(state: ProjectModelState, raw: unknown) {
  const a = saveApprovedPassportV16Input.parse(raw);
  const fail = (message: string): never => { throw new ModelError(409, message); };
  const source = state.documents.find(d => d.id === productBookDocumentId) ?? fail("Паспорт v15 не найден.");
  if (sha(source.text) !== a.documentHash || readProductBook(source)?.version !== 15)
    fail("Паспорт изменился; утверждённый v15 не совпадает. Запись остановлена.");
  const existing = state.documents.find(d => d.id === passportV16Approval.archiveId);
  if (existing) fail("ID архива уже занят; чужой или частичный архив не перезаписан.");
  const commands: ModelCommand[] = [
    { type: "createDocument", id: passportV16Approval.archiveId, title: "TalkHint — паспорт продукта v15 — неизменный архив",
      text: source.text, url: source.url, elementIds: source.elementIds },
    { type: "saveDocument", id: source.id, title: "TalkHint — паспорт продукта v16 — снимок 23.11.2026",
      text: passportV16DocumentText(), url: source.url, elementIds: source.elementIds },
  ];
  return { commands, roleId: "head-product", targetId: productBookDocumentId };
}
