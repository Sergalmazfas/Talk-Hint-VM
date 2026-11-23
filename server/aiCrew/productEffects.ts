import type { ModelRepository } from "../projectModel/repository";
import type { ModelCommand } from "../../shared/projectModel";
import { modelSections } from "../../shared/projectModel";
import { ProductCrewService } from "../productCrew/service";
import { deployLearningCommands, verifiedOwnerLearningCommands } from "../productCrew/deployLearning";
import { journalDocumentId, textHash } from "../productCrew/knowledgeAppend";
import { productBookDocumentId, readProductBook } from "../../shared/productBook";
import { existingLearningDocuments } from "./deployPacket";
import { productHash as digest } from "./productHash";
import type { ProductCycleOptions } from "./productCycle";
import { persist682OwnerDecision } from "./approved682Write";

type ProductEvent = Parameters<NonNullable<ProductCycleOptions["persistProduct"]>>[0];
const uuid = (s: string) => { const h = digest(s); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
export async function persistProductEvent(o: { repo: ModelRepository; owner: string; canWrite: () => Promise<boolean> }, e: ProductEvent) {
  if (!await o.canWrite()) throw Error("PRODUCT_BOOK_WRITE_NOT_APPROVED");
  if (e.card.key === "682@2") return persist682OwnerDecision(o, e);
  const passport = e.kind === "owner_decision";
  if (passport && (!e.ownerDecisionRef || !e.beforeHash)) throw Error("PASSPORT_VERSION_APPROVAL_REQUIRED");
  const targets = passport ? [productBookDocumentId] : e.department ?
    [journalDocumentId, existingLearningDocuments[e.department === "secretary" ? "secretary-project-head" : "product-manager-specialist"]] :
    [journalDocumentId];
  let current = await o.repo.read(o.owner, "new-country");
  const args = (id: string) => {
    const doc = current.documents.find(d => d.id === id);
    if (!doc) throw Error("EXISTING_BOOK_REQUIRED");
    return { revision: current.revision, requestId: uuid(`${e.id}:${id}`),
      reason: "Утверждённый цикл карточки; оргструктура, роли и промпты не меняются",
      ownerDecisionRef: e.ownerDecisionRef ?? e.card.registrationRef, documentId: id, documentHash: textHash(doc.text),
      entry: { id: `${digest(e.id)}:${digest(id).slice(0, 12)}`,
        releaseId: e.releaseId ?? e.card.publications.at(-1)?.id ?? e.card.criteriaHash, at: e.at,
        kind: e.kind, author: e.department === "secretary" ? "Сева" : e.department === "hint" ? "Паша" : "Мария Соболь",
        status: passport ? "принято владельцем" : e.kind === "hypothesis" ? "гипотеза" : "не проверено",
        text: e.text, sourceRefs: [...e.refs, `card:${e.card.key}`, `criteria:${e.card.criteriaHash}`],
        ownerDecision: passport ? true : null, decisionRef: e.ownerDecisionRef ?? null } };
  };
  const priorReceipts = new Map<string, unknown>();
  // Validate all requested existing documents before the first mutation.
  for (const id of targets) {
    const a = args(id), doc = current.documents.find(d => d.id === id)!;
    let entries: any[] = [];
    if (passport) entries = (readProductBook(doc)?.deploymentLearning as any[] | undefined) ?? [];
    else { const b = JSON.parse(doc.text); entries = (id === journalDocumentId ? b.crewJournalEntries : b.proposedLessons) ?? []; }
    const prior = entries.find(x => x.id === a.entry.id);
    if (prior) {
      const receipt = current.elements.find(x => x.coordination?.operations.some(op => op.id === a.requestId));
      if (!receipt || prior.text !== a.entry.text || prior.releaseId !== a.entry.releaseId ||
        prior.ownerDecision !== a.entry.ownerDecision || digest(prior.sourceRefs) !== digest(a.entry.sourceRefs))
        throw Error("PRODUCT_RECEIPT_MISMATCH");
      priorReceipts.set(id, { documentId: id, revision: current.revision, receipt: receipt.id, replayed: true });
      continue;
    }
    if (passport && textHash(doc.text) !== e.beforeHash) throw Error("PASSPORT_PROPOSAL_STALE");
    passport ? verifiedOwnerLearningCommands(current, a) : deployLearningCommands(current, a);
  }
  const receipts: unknown[] = [];
  for (const id of targets) {
    if (priorReceipts.has(id)) { receipts.push(priorReceipts.get(id)); continue; }
    if (!await o.canWrite()) throw Error("PRODUCT_BOOK_WRITE_REVOKED");
    const a = args(id);
    if (!passport) {
      const service = new ProductCrewService({ ...o.repo, read: async () => current,
        updateMany: async (...args) => current = await o.repo.updateMany!(...args) }, { production: true });
      receipts.push(await service.call(o.owner, "record_deploy_learning", a));
    } else {
      const { commands } = verifiedOwnerLearningCommands(current, a);
      const receiptId = `PC-CHANGE-${a.requestId.toUpperCase()}`;
      const receipt: ModelCommand = { type: "createElement", id: receiptId, element: { title: "Принята конкретная версия паспорта",
        section: modelSections[0], scope: "talkhint", kind: "procedure", description: e.ownerDecisionRef!,
        details: { source: e.ownerDecisionRef!, evidence: e.text, proofStatus: "Владелец принял конкретную версию предложения" },
        contentStatus: "proposal", implementationStatus: "planned",
        coordination: { kind: "decision", state: "received", roleId: "head-product", processId: id, relatedIds: [id],
          nextStep: "Следующий факт проверяется отдельно", origin: "owner_mcp",
          operations: [{ id: a.requestId, fingerprint: digest(a), at: e.at }] } } };
      current = await o.repo.updateMany!(o.owner, current.revision, [...commands, receipt], "new-country");
      receipts.push({ documentId: id, revision: current.revision, receipt: receiptId });
    }
  }
  return receipts;
}
