import { productBookDocumentId } from "../../shared/productBook";
import { existingLearningDocuments } from "./deployPacket";
import { productHash } from "./productHash";
import type { PassportProposal, ProductRuntime } from "./productPlan";

export const secretaryHeadBook = existingLearningDocuments["secretary-project-head"];
/** The owner approves this exact proposal, not every finding in a summary.
 * Both source documents and the card criteria are part of its hash-lock.
 */
export function approved682ProposalHash(p: PassportProposal) {
  return productHash([p.cardKey, p.criteriaHash, p.beforeHash, p.text, p.snapshotHash, p.secretaryBookBeforeHash]);
}
export function valid682Decision(p: ProductRuntime, proposal: PassportProposal, requireDecision = true) {
  const card = p.cards[proposal.cardKey];
  if (proposal.cardKey !== "682@2" || !card || !["accepted", "released"].includes(card.phase) ||
      card.departments.join(",") !== "secretary" || proposal.criteriaHash !== card.criteriaHash ||
      !/^[a-f0-9]{64}$/.test(proposal.snapshotHash ?? "") ||
      !/^[a-f0-9]{64}$/.test(proposal.secretaryBookBeforeHash ?? "") ||
      approved682ProposalHash(proposal) !== proposal.id ||
      p.sources.books.find(b => b.id === productBookDocumentId)?.hash !== proposal.beforeHash ||
      p.sources.books.find(b => b.id === secretaryHeadBook)?.hash !== proposal.secretaryBookBeforeHash) return false;
  return !requireDecision || proposal.decision?.accepted === true && !!proposal.decision.ref;
}
export function proposalDecisionText(p: PassportProposal) {
  return `\nТолько предложение ${p.id} (${p.cardKey}): ${p.text}` +
    (p.cardKey === "682@2" ? `\nБыло: паспорт SHA ${p.beforeHash}; книжка Севы SHA ${p.secretaryBookBeforeHash}.` +
      "\nПосле вашего «да» на эту версию: Мария запишет новую версию паспорта, Сева — запись «было → стало» в свою книжку." : "") +
    "\nОтвет «да» относится только к этому предложению; другие гипотезы не принимаются.";
}
