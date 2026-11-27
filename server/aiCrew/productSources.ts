import type { ModelRepository } from "../projectModel/repository";
import type { DeploymentCycleState } from "./deploymentCycle";
import { existingLearningDocuments, digest } from "./deployPacket";
import { productBookDocumentId, readProductBook } from "../../shared/productBook";
import { journalDocumentId, textHash } from "../productCrew/knowledgeAppend";
import type { ProductSources, HeadReport } from "./productPlan";
import { teamLetterSchema, teamReviewConfirmed } from "../../shared/teamReview";

/** Hint's real contract is a free-text execution, NOT Secretary planFact.
 * Associate only an explicitly named expectation/id, never the whole summary
 * with every criterion. Without an explicit positive verdict keep the fact,
 * but do not invent success from an independently verified negative outcome.
 */
function hintCriterion(execution: string, criterion: { id: string; text: string }) {
  const normal = (s: string) => s.replace(/\s+/g, " ").trim().toLocaleLowerCase();
  for (const line of execution.split(/\r?\n/)) {
    const parts = line.split(/\s*(?:→|=>)\s*/);
    if (parts.length !== 2) continue;
    const label = normal(parts[0].replace(/^\s*ожидание\s*:\s*/i, ""));
    if (![criterion.text, criterion.id, `[${criterion.id}]`, `[${criterion.id}] ${criterion.text}`]
      .some(x => normal(x) === label)) continue;
    const fact = parts[1].replace(/^\s*факт\s*:\s*/i, "").trim();
    if (!fact) continue;
    return { fact, status: /^(?:сработало|подтверждено)(?:\s|[:;—,.]|$)/i.test(fact) ? "сработало" : "не проверено" };
  }
  return null;
}

export function reportForProduct(row: any, c: DeploymentCycleState): HeadReport | null {
  const card = Object.values(c.product?.cards ?? {}).find(card => card.publications.some(p =>
    p.build.sourceHash === row.metadata?.codeVersion?.sourceHash && p.build.builtAt === row.metadata?.codeVersion?.builtAt &&
    Date.parse(p.observedAt) <= Date.parse(row.started_at)));
  if (!card || !["secretary", "hint"].includes(row.lab_mode) || !card.departments.includes(row.lab_mode)) return null;
  const publication = card.publications.find(p => p.build.sourceHash === row.metadata.codeVersion.sourceHash &&
    p.build.builtAt === row.metadata.codeVersion.builtAt)!;
  const team = row.report?.team_review, pf = team?.letter?.planFact;
  const hint = row.lab_mode === "hint" ? teamLetterSchema.safeParse(team?.letter) : null;
  const url = `/api/admin/call-lab/reports/${encodeURIComponent(row.key)}`;
  const qaAccepted = row.report?.qa_status === "QA: принято" && team?.confirmed === true &&
    team?.deploymentAssignmentId === publication.id &&
    (row.lab_mode !== "hint" || hint?.success === true && teamReviewConfirmed(team?.qa));
  return { id: row.key, cardKey: card.key, releaseId: publication.id, department: row.lab_mode,
    callId: row.call_sid, startedAt: new Date(row.started_at).toISOString(),
    at: new Date(row.ended_at).toISOString(), source: url,
    qaSource: team?.qa ? `${row.report?.report_correction?.source ?? url}#independent-qa` : null,
    qaAccepted, retrospective: team?.retrospective === true || team?.historicalReplay === true,
    ...(hint?.success ? { headSummary: hint.data.execution } : {}),
    facts: card.criteria.filter(x => x.department === row.lab_mode).map(criterion => {
      const f = row.lab_mode === "hint" ? hint?.success ? hintCriterion(hint.data.execution, criterion) : null :
        Array.isArray(pf) ? pf.find((p: any) => p.expectation === criterion.text ||
        criterion.maxWords != null && /слов|words/i.test(p.expectation ?? "")) : null;
      const claimed = typeof f?.fact === "string" ?
        /(?:до|не более|максимум|up to)\s+(\d+)\s+(?:слов|words)/i.exec(f.fact) : null;
      const measured = criterion.maxWords == null ? undefined : team?.codeAudit?.longest?.words;
      const validMeasured = Number.isSafeInteger(measured) && measured >= 0 ? measured : undefined;
      return { criterionId: criterion.id, status: f?.status === "сработало" ? "подтверждено" as const : "не проверено" as const,
        text: f?.fact ?? "Нет сопоставленного факта руководителя", sourceRefs: [row.key, ...(validMeasured == null ? [] : [`audit:${row.key}`])],
        claimedMaxWords: claimed ? Number(claimed[1]) : undefined, measuredMaxWords: validMeasured,
        quote: validMeasured == null ? undefined : team.codeAudit.longest.quote };
    }) };
}
export async function readProductSources(o: {
  repo: ModelRepository; owner: string; at: string; reports: HeadReport[];
}): Promise<ProductSources> {
  const result: ProductSources = { at: o.at, books: [], reports: o.reports, standards: {}, competitors: [], costs: [], unavailable: [] };
  const ids = [productBookDocumentId, journalDocumentId, existingLearningDocuments["secretary-project-head"],
    existingLearningDocuments["secretary-lab-engineer"], existingLearningDocuments["secretary-qa"],
    existingLearningDocuments["product-manager-specialist"], existingLearningDocuments["lg-qa-role"]];
  for (const id of Array.from(new Set(ids.filter(Boolean)))) {
    try {
      if (!o.repo.readDocumentSnapshot) throw Error("NORMAL_DOCUMENT_READER_REQUIRED");
      const snapshot = await o.repo.readDocumentSnapshot(o.owner, "new-country", id);
      if (!snapshot) throw Error("DOCUMENT_UNAVAILABLE");
      const d = snapshot.document;
      result.books.push({ id, revision: snapshot.revision, hash: textHash(d.text), updatedAt: d.updatedAt,
        text: d.text, url: `/api/admin/product-crew/documents/${encodeURIComponent(id)}/download` });
      if (id === productBookDocumentId) {
        const book = readProductBook(d);
        // Do not relabel every accepted journal/passport append as a speech standard.
        const accepted = Array.isArray(book?.acceptedStandards) ? book.acceptedStandards as any[] : [];
        for (const department of ["secretary", "hint"] as const) {
          const entry = accepted.filter(e => e.department === department && e.accepted === true &&
            typeof e.ownerDecisionRef === "string" && typeof e.text === "string").at(-1);
          if (entry) result.standards[department] = { text: entry.text, ref: id };
        }
      }
    } catch { result.unavailable.push(`Недоступен штатным чтением: ${id}`); }
  }
  if (new Set(result.books.map(b => b.revision)).size > 1) result.unavailable.push("BOOK_REVISIONS_CHANGED_DURING_READ");
  return result;
}
