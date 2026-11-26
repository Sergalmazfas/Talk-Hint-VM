/**
 * Offline, free recovery of persisted compact output. Never runs an agent,
 * writes a store, changes the original QA decision or authorizes delivery.
 */
import { compactFailures } from "./secretaryCompact";
import { compactAuthorSchema, compactQASchema, compactLetterSchema } from "../../shared/secretaryCompactReview";
import type { SecretaryEvidence } from "./secretaryReview";

export interface SavedCompactOutput {
  author: unknown;
  review: unknown;
  summary: unknown;
}
export function prepareSavedCompactRecovery(evidence: SecretaryEvidence, saved: SavedCompactOutput) {
  const candidate = structuredClone(saved);
  const changes: { field: string; reason: string }[] = [];
  const author = compactAuthorSchema.safeParse(candidate.author);
  if (author.success) {
    for (const p of author.data.points) {
      const positive = p.status === "выполнено" || p.status === "частично";
      // Downgrade unsupported claims, never invent or move a citation.
      if (positive && (p.kind === "unknown" ||
          p.kind === "prohibition" && p.turn === -1 && p.quote === "")) {
        p.status = "не проверено";
        p.reason = `Не проверено: ${p.reason}`;
        changes.push({ field: `author.points.${p.index}.status`, reason: "Unsupported success downgraded; original preserved." });
      }
    }
    candidate.author = author.data;
  }
  // This is a complete legacy 0..3 numbering, not a guess about individual rows.
  const review: any = candidate.review;
  if (Array.isArray(review?.checks) && review.checks.length === 8 &&
      ["gleb", "leva"].every(role => {
        const actions = review.checks.filter((c: any) => c.role === role).map((c: any) => c.action).sort();
        return JSON.stringify(actions) === "[0,1,2,3]";
      })) {
    review.checks.forEach((c: any) => { c.action += 1; });
    changes.push({ field: "review.checks.action", reason: "Complete per-role legacy 0..3 mapped to 1..4; verdicts unchanged." });
  }
  // Only normalize the namespace; the strict validator still checks the value.
  if (Array.isArray(review?.checks)) for (const [i, c] of review.checks.entries()) {
    if (typeof c.planPath === "string" && c.planPath.startsWith("intakeSource.plan.")) {
      c.planPath = c.planPath.replace(/^intakeSource\.plan\./, "source.plan.");
      changes.push({ field: `review.checks.${i}.planPath`, reason: "Plan namespace normalized, no evidence inferred." });
    }
  }
  const summary = compactLetterSchema.safeParse(candidate.summary);
  if (summary.success) {
    summary.data.planFact.forEach((row, i) => {
      if (row.status === "не проверено" && row.turn === -1 && row.quote === "" &&
          !/^(Не проверено|Неизвестно|Не подтверждено)/i.test(row.fact)) {
        row.fact = `Не проверено: ${row.fact}`;
        changes.push({ field: `summary.planFact.${i}.fact`, reason: "Explicit unverified status rendered in text; no success inferred." });
      }
    });
    candidate.summary = summary.data;
  }
  const validation = {
    author: compactFailures("author", candidate.author, evidence),
    review: compactFailures("review", candidate.review, evidence),
    summary: compactFailures("summary", candidate.summary, evidence),
  };
  const qa = compactQASchema.safeParse(candidate.review);
  const blockers = [
    ...Object.entries(validation).flatMap(([stage, failures]) => failures.map(f => `${stage}:${f}`)),
    ...(!evidence.teamIntake?.output ? ["ACCEPTED_GLEB_INTAKE_MISSING"] : []),
    ...(!qa.success || qa.data.checks.some(c => c.confirmed !== true) ? ["INDEPENDENT_QA_NOT_CONFIRMED"] : []),
    // Editing outputs cannot retroactively make the original checker accept them.
    "CORRECTED_OUTPUT_REQUIRES_INDEPENDENT_REVIEW",
  ];
  return { candidate, changes, validation, blockers, qaAccepted: false as const,
    deliveryAllowed: false as const, modelCalls: 0, costMicroUsd: 0 };
}
