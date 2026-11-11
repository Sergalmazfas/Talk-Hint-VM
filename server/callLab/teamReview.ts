import type { Pool } from "pg";
import { CrewStore } from "../aiCrew/store";
import { runTeamStage } from "../aiCrew/teamStage";
import { runHintLab } from "./process";
import type { StateStore } from "../aiCrew/store";
import type { CrewProvider } from "../aiCrew/anthropic";
import { intakeSource as resolveIntake } from "../../shared/taskIntake";
import { teamIntakeInput, teamIntakeSchema, intakeJsonSchema, teamReviewRules, teamDuties,
  standardsFor, teamLetterSchema, letterJsonSchema, teamReviewConfirmed, intakeForSource } from "../../shared/teamReview";

/** Invoked ONLY after the owner-bound source has passed authorizedHintSource. */
export async function runHintTeamReview(pool: Pool, source: any, owner: string,
  environment: string, options: Parameters<typeof runHintLab>[1] = {},
  dependencies: { store?: StateStore; provider?: CrewProvider; run?: typeof runHintLab } = {}) {
  if (environment !== "production" || source?.owner_verified !== true || source?.processing_authorized !== true)
    throw Error("TEAM_STAGE_SOURCE_SCOPE_REJECTED");
  const store = dependencies.store ?? new CrewStore(pool, "production");
  const base = { store, environment, owner, sourceOwner: owner, callId: source.call_id,
    mode: "hint" as const, signal: options.signal, provider: dependencies.provider };
  const intakeSource = resolveIntake({ plan: source.call_plan?.plan ?? source.call_plan, goal: source.goal,
    origin: source.intake_origin ?? source.call_plan?.plan?.intakeOrigin ?? source.call_plan?.intakeOrigin, profile: source.intake_profile });
  const intake = await runTeamStage({ ...base, stage: "intake",
    input: teamIntakeInput("hint", intakeSource),
    schema: intakeJsonSchema, validator: intakeForSource(intakeSource) });
  const primaryIntake = intake.output ?? intake.rawOutput ?? null;
  const report = await (dependencies.run ?? runHintLab)({ ...source, team_intake: primaryIntake,
    team_contract: { rules: teamReviewRules, standards: standardsFor("hint", intakeSource),
      intakeDuties: teamDuties.pashaIntake, authorDuties: teamDuties.zamir, qaDuties: teamDuties.foma,
      intakeNote: intake.note } }, { ...options, qaModel: options.qaModel ?? "claude-opus-5-5" });
  const qa = report.team_review?.qa ?? null;
  const confirmed = !!intake.output && report.qa_status === "QA: принято" && teamReviewConfirmed(qa);
  const letter = await runTeamStage({ ...base, stage: "letter",
    input: JSON.stringify({ instruction: teamReviewRules,
      role: "Паша — письмо", duties: teamDuties.pashaEmail,
      instructionForLetter: "Изложи СУТЬ выводов ролей. execution — итог ЗВОНКА против сохранённого ожидаемого результата: что узнали и чего не достигли, а не описание работы Замира. При confirmed=false не объявляй успех; пометки в четырёх строках код ставит отдельно по проверенным действиям. Не заменяй содержание на «не проверено». Без новых предложений продукта.",
      confirmed, intake: primaryIntake, analysis: report.analysis, qa, qa_status: report.qa_status,
      qa_issues: report.qa_issues }), schema: letterJsonSchema, validator: teamLetterSchema });
  return { ...report, ...(letter.output ? { letter: letter.output } : {}),
    team_review: { ...report.team_review, version: 1, intake: intake.output, intake_primary: primaryIntake, confirmed,
      letter: letter.output, note: [intake.note, letter.note].filter(Boolean).join("; ") || null,
      receiver_model: intake.record?.model ?? null, letter_model: letter.record?.model ?? null } };
}
