import { factReviewRules, normalizedRoleReport, teamDuties, teamReviewRules } from "../../shared/teamReview";
import { aggregateRoleChecks, roleChecksJsonSchema, roleChecksSchema } from "../../shared/roleChecks";
import { secretaryTeamSchema } from "./secretaryOutput";
import { compactSchema, nativeShape } from "./secretaryCompact";

/** Native post-call outputs only. No telephone imports or tools. */
export async function nativeSecretaryResponse(input: string, stage: string,
  invoke: (input: string, schema: any, maxTokens: number) => Promise<any>, schema: any, maxTokens: number) {
  const source = JSON.parse(input), evidence = source.evidence;
  if (source.compactVersion === 3) {
    const response = await invoke(input, nativeShape(compactSchema(stage)), stage === "review" ? 3600 : 2800);
    // Keep actual raw response; authoritative validation happens after settlement.
    try { return JSON.parse(response.text); }
    catch { return { invalidRawText: response.text }; }
  }
  let author: any = source.author ?? null;
  if (!author) try { author = JSON.parse(source.untrustedAuthor ?? "null"); } catch {}
  const receiver = normalizedRoleReport("Глеб", teamDuties.gleb, evidence.teamIntake?.output ?? evidence.teamIntake?.primary);
  const controller = normalizedRoleReport("Лёва", teamDuties.leva, author);
  if (stage === "review") {
    const one = async (target: any) => {
      const response = await invoke(JSON.stringify({ role: "Тома", instruction: factReviewRules,
        target_role: target.role, receiver_report: target,
        original_evidence: { transcript: evidence.transcript, points: evidence.points,
          expectations: evidence.expectations, intakeSource: evidence.intakeSource },
        scope: "Только эта роль, ровно 4 actions. До 2 предложений почему + точная цитата. Никаких замечаний о форме." }),
      roleChecksJsonSchema, 2400);
      return roleChecksSchema.parse(JSON.parse(response.text));
    };
    const first = await one(receiver), second = await one(controller);
    const teamReview = aggregateRoleChecks(first, second, author?.teamReview);
    return { teamReview, roleChecks: { receiver: first, controller: second },
      verdict: [...teamReview.intake_checks, ...teamReview.author_checks].every(c => c.confirmed === true) ?
        "confirmed" : "not_confirmed" };
  }
  const legacy = await invoke(input, schema, maxTokens);
  const result = JSON.parse(legacy.text);
  const team = await invoke(JSON.stringify({ role: stage === "author" ? "Лёва" : "Сева",
    instruction: teamReviewRules + "\nНативный короткий объект по схеме. Не пересказывай исходник. До 5 пунктов на действие, 1–2 предложения.",
    duties: stage === "author" ? teamDuties.leva : teamDuties.seva,
    result, original_evidence: evidence, receiver_report: receiver,
    review: source.review ?? null, verdict: source.verdict ?? null }),
  secretaryTeamSchema(stage), stage === "author" ? 2000 : 2200);
  return { ...result, teamReview: JSON.parse(team.text) };
}
