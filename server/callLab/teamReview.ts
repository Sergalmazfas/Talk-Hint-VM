import type { Pool } from "pg";
import { CrewStore } from "../aiCrew/store";
import { runTeamStage } from "../aiCrew/teamStage";
import { runHintLab } from "./process";
import type { StateStore } from "../aiCrew/store";
import type { CrewProvider } from "../aiCrew/anthropic";
import { teamIntakeInput, teamIntakeSchema, intakeJsonSchema, teamReviewRules, teamDuties,
  teamStandards, teamLetterSchema, letterJsonSchema, teamReviewConfirmed, intakeForSource } from "../../shared/teamReview";

/** Invoked ONLY after the owner-bound source has passed authorizedHintSource. */
export async function runHintTeamReview(pool: Pool, source: any, owner: string,
  environment: string, options: Parameters<typeof runHintLab>[1] = {},
  dependencies: { store?: StateStore; provider?: CrewProvider; run?: typeof runHintLab } = {}) {
  if (environment !== "production" || source?.owner_verified !== true || source?.processing_authorized !== true)
    throw Error("TEAM_STAGE_SOURCE_SCOPE_REJECTED");
  const store = dependencies.store ?? new CrewStore(pool, "production");
  const base = { store, environment, owner, sourceOwner: owner, callId: source.call_id,
    mode: "hint" as const, signal: options.signal, provider: dependencies.provider };
  const intakeSource = { plan: source.call_plan, plan_found: !!source.call_plan,
    entry: source.call_plan?.source ?? null, opening_ready: null };
  const intake = await runTeamStage({ ...base, stage: "intake",
    input: teamIntakeInput("hint", intakeSource),
    schema: intakeJsonSchema, validator: intakeForSource(intakeSource) });
  const report = await (dependencies.run ?? runHintLab)({ ...source, team_intake: intake.output,
    team_contract: { rules: teamReviewRules, standards: teamStandards.hint,
      intakeDuties: teamDuties.pashaIntake, authorDuties: teamDuties.zamir, qaDuties: teamDuties.foma,
      intakeNote: intake.note } }, options);
  const qa = report.team_review?.qa ?? null;
  const confirmed = !!intake.output && report.qa_status === "QA: принято" && teamReviewConfirmed(qa);
  const letter = await runTeamStage({ ...base, stage: "letter",
    input: JSON.stringify({ instruction: teamReviewRules,
      role: "Паша — письмо", duties: teamDuties.pashaEmail,
      instructionForLetter: "Письмо только по подтверждённым выводам Фомы. При confirmed=false прямо напиши расхождения. Не объявляй отсутствие проблем или успех. Без новых предложений продукта.",
      confirmed, intake: intake.output, analysis: report.analysis, qa, qa_status: report.qa_status,
      qa_issues: report.qa_issues }), schema: letterJsonSchema, validator: teamLetterSchema });
  return { ...report, ...(letter.output ? { letter: letter.output } : {}),
    team_review: { ...report.team_review, version: 1, intake: intake.output, confirmed,
      letter: letter.output, note: [intake.note, letter.note].filter(Boolean).join("; ") || null,
      receiver_model: intake.record?.model ?? null, letter_model: letter.record?.model ?? null } };
}
