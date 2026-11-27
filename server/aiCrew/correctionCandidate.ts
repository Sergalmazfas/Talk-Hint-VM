import { z } from "zod";
import type { SecretaryEvidence } from "./secretaryReview";
import { prepareSavedCompactRecovery, type SavedCompactOutput } from "./secretaryRecovery";
import { compactIntakeValidator, compactFailures } from "./secretaryCompact";
import { normalizeIntakeWire } from "../../shared/teamReview";
import { compactAuthorSchema, compactQASchema, compactLetterSchema } from "../../shared/secretaryCompactReview";

export const correctionCandidateSchema = z.object({
  intake: z.unknown(), author: compactAuthorSchema, review: compactQASchema, summary: compactLetterSchema,
  scopeNotes: z.array(z.object({ text: z.string().trim().min(1).max(1000),
    kind: z.literal("full_transcript_assessment"),
    turns: z.array(z.number().int().nonnegative()).max(500),
  }).strict()).max(3).optional(),
}).strict();
export type CorrectionCandidate = z.infer<typeof correctionCandidateSchema>;

/** A draft only. Primary output is NOT upgraded to accepted production output.
 * Its authorization history is retained and a distinct reviewer must inspect it. */
export function correctionCandidate(e: SecretaryEvidence, saved: SavedCompactOutput) {
  const repaired = prepareSavedCompactRecovery(e, saved);
  const intake: any = structuredClone(normalizeIntakeWire(e.teamIntake?.output ?? e.teamIntake?.primary ?? null));
  const edits: string[] = [];
  const plan: any = e.intakeSource?.plan;
  const missingOpening = plan?.openingApproval === undefined && plan?.taskFrame?.openingApproval === undefined;
  if (intake && Array.isArray(intake.missing) && missingOpening) {
    intake.missing = intake.missing.map((m: string) => {
      const fixed = m.replace(/\bsource\.plan\.openingApproval\b/g, "source.plan.taskFrame.openingApproval");
      if (fixed !== m) edits.push("intake.missing: canonical missing openingApproval path; no approval inferred");
      return fixed;
    });
  }
  const review: any = repaired.candidate.review;
  if (missingOpening && Array.isArray(review?.checks)) for (const row of review.checks) {
    if (row.planPath === "source.plan.openingApproval" && row.planQuote === "" && row.confirmed === null) {
      row.planPath = "source.plan.taskFrame.openingApproval";
      edits.push("review: canonical missing openingApproval path; null verdict preserved");
    }
  }
  const candidate = { intake, ...repaired.candidate };
  const intakeValid = compactIntakeValidator(e.intakeSource).safeParse(intake).success;
  return { candidate, edits: [...repaired.changes.map(c => `${c.field}: ${c.reason}`), ...edits],
    validation: { intake: intakeValid ? [] : ["GLEB_CANDIDATE_INVALID"],
      author: compactFailures("author", candidate.author, e),
      review: compactFailures("review", candidate.review, e),
      summary: compactFailures("summary", candidate.summary, e) },
    originalIntakeNote: e.teamIntake?.note ?? null,
    qaAccepted: false, modelCalls: 0, costMicroUsd: 0 };
}
