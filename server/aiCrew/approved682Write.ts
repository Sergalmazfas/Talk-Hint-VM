import type { ModelRepository } from "../projectModel/repository";
import { modelSections, type ModelCommand } from "../../shared/projectModel";
import { productBookDocumentId, readProductBook } from "../../shared/productBook";
import { verifiedOwnerLearningCommands } from "../productCrew/deployLearning";
import { textHash } from "../productCrew/knowledgeAppend";
import { productHash } from "./productHash";
import { secretaryHeadBook } from "./approved682Decision";
import type { ProductCycleOptions } from "./productCycle";

type Event = Parameters<NonNullable<ProductCycleOptions["persistProduct"]>>[0];
const uuid = (s: string) => { const h = productHash(s); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
/** Capability comes from the authenticated decision in deploymentBinding, never
 * a model answer or the books permission alone. Two documents + one receipt
 * fit the existing three-command atomic repository boundary.
 */
export async function persist682OwnerDecision(o: {
  repo: ModelRepository; owner: string; canWrite: () => Promise<boolean>;
}, e: Event) {
  if (e.card.key !== "682@2" || e.card.departments.join(",") !== "secretary" ||
      e.kind !== "owner_decision" || !e.ownerDecisionRef ||
      !/^[a-f0-9]{64}$/.test(e.proposalId ?? "") || e.id !== `passport:${e.proposalId}` ||
      !/^[a-f0-9]{64}$/.test(e.beforeHash ?? "") || !/^[a-f0-9]{64}$/.test(e.secretaryBookBeforeHash ?? ""))
    throw Error("APPROVED_682_ADDRESSED_DECISION_REQUIRED");
  if (!await o.canWrite()) throw Error("PRODUCT_BOOK_WRITE_NOT_APPROVED");
  const current = await o.repo.read(o.owner, "new-country");
  const requestId = uuid(e.id), receiptId = `PC-CHANGE-${requestId.toUpperCase()}`;
  const fingerprint = productHash({ event: e.id, proposalId: e.proposalId, beforeHash: e.beforeHash,
    secretaryBookBeforeHash: e.secretaryBookBeforeHash, text: e.text, refs: e.refs,
    criteriaHash: e.card.criteriaHash, decisionRef: e.ownerDecisionRef, at: e.at });
  const prior = current.elements.find(x => x.id === receiptId);
  if (prior) {
    if (!prior.coordination?.operations.some(op => op.id === requestId && op.fingerprint === fingerprint))
      throw Error("PRODUCT_RECEIPT_MISMATCH");
    return [{ receipt: receiptId, revision: current.revision, replayed: true }];
  }
  const passport = current.documents.find(d => d.id === productBookDocumentId);
  const seva = current.documents.find(d => d.id === secretaryHeadBook);
  if (!passport || !seva || textHash(passport.text) !== e.beforeHash ||
      textHash(seva.text) !== e.secretaryBookBeforeHash) throw Error("APPROVED_682_PROPOSAL_STALE");
  const beforeVersion = readProductBook(passport)?.version;
  if (!beforeVersion) throw Error("PASSPORT_FORMAT_UNSUPPORTED");
  const commands: ModelCommand[] = [];
  for (const [doc, author] of [[passport, "Мария Соболь"], [seva, "Сева"]] as const) {
    const text = doc.id === secretaryHeadBook ?
      `Было: паспорт v${beforeVersion}, SHA-256 ${e.beforeHash}.\nСтало: ${e.text}\nПредложение: ${e.proposalId}.` : e.text;
    const built = verifiedOwnerLearningCommands(current, {
      revision: current.revision, requestId, reason: "Адресное да владельца на конкретное предложение 682@2",
      ownerDecisionRef: e.ownerDecisionRef, documentId: doc.id, documentHash: textHash(doc.text),
      entry: { id: `${productHash(e.id)}:${productHash(doc.id).slice(0, 12)}`,
        releaseId: e.card.publications.at(-1)?.id ?? e.card.criteriaHash, at: e.at, kind: "owner_decision",
        author, status: "принято владельцем", text,
        sourceRefs: Array.from(new Set([...e.refs, `proposal:${e.proposalId}`, `criteria:${e.card.criteriaHash}`])),
        ownerDecision: true, decisionRef: e.ownerDecisionRef },
    });
    const command = built.commands[0];
    if (command.type !== "saveDocument") throw Error("APPROVED_682_WRITE_SHAPE");
    if (doc.id === secretaryHeadBook) {
      const body = JSON.parse(command.text), entry = body.proposedLessons.at(-1);
      Object.assign(entry, { before: `Паспорт v${beforeVersion}; SHA-256 ${e.beforeHash}`,
        learned: e.text, name: "Было → стало: принятое изменение 682@2", proposedBy: "Сева",
        next: "Другие изменения требуют отдельного адресного решения владельца" });
      command.text = JSON.stringify(body);
    }
    commands.push(command);
  }
  const hashes = commands.map(c => ({ id: (c as any).id, sha256: textHash((c as any).text) }));
  const receipt: ModelCommand = { type: "createElement", id: receiptId, element: {
    title: "682@2: паспорт и книжка Севы по адресному да владельца",
    section: modelSections[0], scope: "talkhint", kind: "procedure", description: e.ownerDecisionRef,
    details: { source: e.ownerDecisionRef, evidence: JSON.stringify({ proposalId: e.proposalId,
      criteriaHash: e.card.criteriaHash, beforeVersion, afterVersion: beforeVersion + 1,
      beforeHash: e.beforeHash, secretaryBookBeforeHash: e.secretaryBookBeforeHash, documents: hashes }),
      proofStatus: "Два документа и квитанция записаны атомарно; не автоматическое изменение продукта" },
    contentStatus: "proposal", implementationStatus: "planned",
    coordination: { kind: "decision", state: "received", roleId: "head-product", processId: productBookDocumentId,
      relatedIds: [productBookDocumentId, secretaryHeadBook], nextStep: "Прочитать документы и квитанцию",
      origin: "owner_mcp", operations: [{ id: requestId, fingerprint, at: e.at }] },
  } };
  if (!await o.canWrite()) throw Error("PRODUCT_BOOK_WRITE_REVOKED");
  const saved = await o.repo.updateMany!(o.owner, current.revision, [...commands, receipt], "new-country");
  return [{ receipt: receiptId, revision: saved.revision, documents: hashes }];
}
