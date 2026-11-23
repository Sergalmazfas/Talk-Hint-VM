import type { ModelRepository } from "../projectModel/repository";
import type { ModelCommand, ProjectModelState } from "../../shared/projectModel";
import { modelSections } from "../../shared/projectModel";
import { readProductBook, productBookDocumentId } from "../../shared/productBook";
import { ProductCrewService } from "../productCrew/service";
import { deployLearningCommands, verifiedOwnerLearningCommands } from "../productCrew/deployLearning";
import { journalDocumentId, textHash } from "../productCrew/knowledgeAppend";
import { existingLearningDocuments, digest } from "./deployPacket";
import type { DeploymentEvent } from "./deploymentCycle";

const uuid = (s: string) => { const h = digest(s); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
export function learningEntry(e: DeploymentEvent, documentId: string) {
  const owner = e.ownerDecision !== undefined;
  const role = Object.entries(existingLearningDocuments).find(([, id]) => id === documentId)?.[0];
  const ack = role ? e.acknowledgements?.[role]?.output : undefined;
  return {
    id: `${digest(e.id)}:${owner ? "owner" : "review"}:${digest(documentId).slice(0, 12)}`,
    releaseId: e.releaseId, at: owner ? new Date().toISOString() : e.at,
    kind: owner ? "owner_decision" as const : ack ? "department_ack" as const : e.kind === "publication" ? "hypothesis" as const : "plan_fact" as const,
    author: ack && role === "secretary-project-head" ? "Сева" as const :
      ack && role === "product-manager-specialist" ? "Паша" as const : "Мария Соболь" as const,
    status: owner ? e.ownerDecision ? "принято владельцем" as const : "отклонено владельцем" as const : e.output!.finding,
    text: owner ? `Владелец ответил ${e.ownerDecision ? "да" : "нет"} на письмо по этому пакету. Измерение: ${e.output!.finding}. ` +
      "Приёмка предложения не делает непроверенный факт доказанным и не меняет продукт автоматически." :
      ack ? `Фактический ответ руководителя: ${ack.accepted ? "ожидания приняты" : "не приняты"}. ${ack.rapport}\n${ack.checks.join("\n")}` :
      `${e.packet.change.hypothesis}\nМария: ${e.output!.summary}\n${role ?
        "Назначение проверки, не отчёт о её выполнении: " + (role === "product-manager-specialist" ? e.packet.change.checks.pasha.join("; ") :
          e.packet.change.after) : ""}\nПриёмка владельца отдельно; продукт не изменён.`,
    sourceRefs: [`build:${e.packet.build.sourceHash}`, `deployment-event:${e.id}`,
      `journal-entry:${digest(e.id)}:${owner ? "owner" : "review"}:${digest(journalDocumentId).slice(0, 12)}`,
      ...e.output!.evidenceIds.map(id => `department-fact:${id}`)],
    ownerDecision: owner ? e.ownerDecision! : null, decisionRef: owner ? e.ownerDecisionRef! : null,
  };
}
function entries(doc: any) {
  if (doc.id === productBookDocumentId) return (readProductBook(doc)?.deploymentLearning ?? []) as any[];
  const p = JSON.parse(doc.text); return p.crewJournalEntries ?? p.proposedLessons ?? [];
}
function argsFor(state: ProjectModelState, e: DeploymentEvent, id: string) {
  const d = state.documents.find(d => d.id === id);
  if (!d) throw Error("EXISTING_BOOK_REQUIRED");
  const entry = learningEntry(e, id);
  return { revision: state.revision, requestId: uuid(entry.id), reason: "Ожидание выпуска / проверенный план-факт; приёмка отдельно",
    ownerDecisionRef: e.ownerDecisionRef ?? `Утверждённый цикл HEAD.07; пакет ${e.packet.id}`, documentId: id,
    documentHash: textHash(d.text), entry };
}
export function previewLearning(state: ProjectModelState, e: DeploymentEvent) {
  return [journalDocumentId, productBookDocumentId, ...Object.values(existingLearningDocuments)].map(id => {
    const args = argsFor(state, e, id);
    const result = e.ownerDecision === undefined ? deployLearningCommands(state, args) : verifiedOwnerLearningCommands(state, args);
    return { documentId: id, request: args, command: result.commands[0],
      beforeHash: args.documentHash, afterHash: textHash((result.commands[0] as any).text) };
  });
}
export async function persistLearning(o: { repo: ModelRepository; owner: string; canWrite: () => Promise<boolean> }, event: DeploymentEvent) {
  if (!await o.canWrite() || !o.repo.updateMany) throw Error("MODEL_WRITES_NOT_APPROVED");
  let current = await o.repo.read(o.owner, "new-country");
  const targets = [journalDocumentId, productBookDocumentId, ...Object.values(existingLearningDocuments)];
  // Validate *all* existing documents before the first mutation. Never create a missing journal.
  for (const id of targets) {
    const args = argsFor(current, event, id), d = current.documents.find(d => d.id === id)!;
    if (!entries(d).some((x: any) => x.id === args.entry.id))
      event.ownerDecision === undefined ? deployLearningCommands(current, args) : verifiedOwnerLearningCommands(current, args);
  }
  const bounded: ModelRepository = {
    read: async () => current,
    update: (...args) => o.repo.update(...args),
    updateMany: async (...args) => { current = await o.repo.updateMany!(...args); return current; },
  };
  const service = new ProductCrewService(bounded, { production: true }), receipts: unknown[] = [];
  for (const id of targets) {
    if (!await o.canWrite()) throw Error("MODEL_WRITES_REVOKED");
    const args = argsFor(current, event, id), doc = current.documents.find(d => d.id === id)!;
    const prior = entries(doc).find((x: any) => x.id === args.entry.id);
    if (prior) {
      const receipt = current.elements.find(e => e.coordination?.operations.some(op => op.id === args.requestId));
      if (!receipt || prior.releaseId !== args.entry.releaseId || prior.text !== args.entry.text ||
          prior.ownerDecision !== args.entry.ownerDecision) throw Error("LEARNING_RECEIPT_MISMATCH");
      receipts.push({ documentId: id, revision: current.revision, receipt: receipt.id, replayed: true }); continue;
    }
    if (event.ownerDecision === undefined) {
      const result = await service.call(o.owner, "record_deploy_learning", args);
      receipts.push({ documentId: id, ...result });
    } else {
      const { commands } = verifiedOwnerLearningCommands(current, args);
      const receiptId = `PC-CHANGE-${args.requestId.toUpperCase()}`;
      const receipt: ModelCommand = { type: "createElement", id: receiptId, element: {
        title: "Ответ владельца на письмо Марии", section: modelSections[0], scope: "talkhint", kind: "procedure",
        description: "Подтверждённый ответ, не автоматическое изменение продукта.", contentStatus: "proposal", implementationStatus: "planned",
        details: { source: event.ownerDecisionRef, evidence: args.entry.text, proofStatus: "Решение владельца по конкретному письму" },
        coordination: { kind: "decision", state: "received", roleId: "head-product", processId: id, relatedIds: [id],
          nextStep: "Отдельное согласование изменения продукта", origin: "owner_mcp",
          operations: [{ id: args.requestId, fingerprint: digest(args), at: args.entry.at }] } } };
      current = await bounded.updateMany!(o.owner, current.revision, [...commands, receipt], "new-country");
      receipts.push({ documentId: id, revision: current.revision, receipt: receiptId });
    }
    const saved = current.documents.find(d => d.id === id)!;
    if (!entries(saved).some((r: any) => r.id === args.entry.id)) throw Error("READ_AFTER_WRITE_FAILED");
  }
  return receipts;
}
