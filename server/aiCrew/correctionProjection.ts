import type { CrewState } from "./domain";
import { correctionAccepted, correctionKey } from "./reportCorrection";
import { productHash } from "./productHash";

/** Read-only projection for future Maria snapshots. Never rewrites the
 * original failed report, its SENT outbox or a past invalid Maria request. */
export function correctedProductRow(row: any, s: CrewState, ownerId: string, environment: string) {
  const r = s.reportCorrections?.[correctionKey({ ownerId, environment, reportKey: row.key })];
  if (!r || r.ownerId !== ownerId || r.environment !== environment ||
      row.user_id !== ownerId || row.call_sid !== r.callSid || row.lab_mode !== "secretary" ||
      r.originalHash !== productHash(row.report) || !correctionAccepted(r)) return row;
  return { ...row, report: { ...row.report, qa_status: "QA: принято",
    report_correction: { candidateHash: r.candidateHash,
      source: `/api/admin/ai-crew/report-corrections/${row.key}` },
    team_review: { ...row.report.team_review, intake: r.candidate.intake,
      author: r.candidate.author, qa: r.review!.output.qa, letter: r.candidate.summary,
      confirmed: true, codeAudit: r.evidence.speechAudit,
      // Keep the exact original release binding and retrospective flag.
      historicalReplay: row.report.team_review?.historicalReplay,
      retrospective: row.report.team_review?.retrospective,
    } } };
}
