import { describe, it, expect } from "vitest";
import { nativeSecretaryResponse } from "./secretaryNative";
import { roleChecksSchema, aggregateRoleChecks } from "../../shared/roleChecks";
import { normalizedRoleReport, teamMailHeader, teamMailDetails } from "../../shared/teamReview";
const checks = () => ({ checks: [1,2,3,4].map(action => ({
  action, verdict: "верно", reason: "Вывод совпал с исходником.", quote: "Hello",
})) });
describe("Native short separate role checks", () => {
  it("calls Toma exactly twice with one normalized role per call", async () => {
    const calls: any[] = [];
    const output = await nativeSecretaryResponse(JSON.stringify({ evidence: { transcript: [{text:"Hello"}],
      teamIntake: { output: { duties_done: [1,2,3,4].map(duty=>({duty,done:true,evidence:"Hello",note:null})) } } },
      author: { teamReview: { duties_done: [1,2,3,4].map(duty=>({duty,done:true,evidence:"Hello",note:null})),
        execution:"Цена известна",broken_at:null } } }), "review", async (input, schema, maxTokens) => {
      calls.push({ input:JSON.parse(input), schema, maxTokens });return {text:JSON.stringify(checks())};
    }, {}, 6000);
    expect(calls).toHaveLength(2);
    expect(calls.map(c=>c.input.receiver_report.role)).toEqual(["Глеб","Лёва"]);
    expect(calls[0].input.receiver_report.actions).toHaveLength(4);
    expect(calls[0].input.receiver_report.actions[0]).not.toHaveProperty("done");
    expect(calls[0].input.receiver_report.actions[0]).not.toHaveProperty("confirmed");
    expect(output.teamReview.intake_checks).toHaveLength(4);
    expect(output.teamReview.author_checks).toHaveLength(4);
    expect(output.verdict).toBe("confirmed");
  });
  it("rejects duplicate actions, missing quotes and schema criticism in code", () => {
    const c = checks();
    expect(roleChecksSchema.safeParse(c).success).toBe(true);
    expect(roleChecksSchema.safeParse({checks:[c.checks[0],c.checks[0],...c.checks.slice(2)]}).success).toBe(false);
    expect(roleChecksSchema.safeParse({checks:c.checks.map(r=>({...r,quote:null}))}).success).toBe(false);
    expect(roleChecksSchema.safeParse({checks:c.checks.map(r=>({...r,reason:"Нарушена схема поля done"}))}).success).toBe(false);
    const unknown = roleChecksSchema.parse({checks:c.checks.map(r=>({...r,verdict:"недоказуемо",quote:null}))});
    expect(aggregateRoleChecks(unknown,unknown).intake_checks[0].confirmed).toBeNull();
  });
  it("keeps each mail line <=200 characters, with all omitted findings below", () => {
    const missing = [1,2,3,4,5].map(n=>`Проблема ${n}: `+"важные факты ".repeat(25));
    const p = { entry:null, plan_found:true,status:"не по стандарту",missing,unanswered:[],
      opening_ready:null,duties_done:[1,2,3,4].map(duty=>({duty,done:true,evidence:"Hello",note:null})),note:"" };
    const report = {team_review:{intake:p,confirmed:false}};
    const lines = teamMailHeader(report);
    expect(lines).toHaveLength(4); expect(lines.every(l=>l.length<=200)).toBe(true);
    expect(teamMailDetails(report)).toContain(missing[4]);
    expect(normalizedRoleReport("Паша",["1","2","3","4"],p).actions[3].performed).toBe(true);
  });
  it("removes unconfirmed markers only after the code verdict and both role checks confirm", () => {
    const intake = { entry: null, plan_found: true, status: "по стандарту", missing: [], unanswered: [],
      opening_ready: null, duties_done: [1,2,3,4].map(duty => ({ duty, done: true, evidence: "Hello", note: null })),
      note: "Данные проверены." };
    const qa = aggregateRoleChecks(roleChecksSchema.parse(checks()), roleChecksSchema.parse(checks()),
      { execution: "Разбор выполнен", broken_at: "Начало звонка" });
    const report = { team_review: { intake, qa, confirmed: true } };
    expect(teamMailHeader(report).every(line => !line.includes("не подтверждено проверкой"))).toBe(true);
    report.team_review.confirmed = false;
    const lines = teamMailHeader(report);
    expect(lines[0]).not.toContain("не подтверждено проверкой");
    expect(lines.slice(1).every(line => line.includes("не подтверждено проверкой"))).toBe(true);
  });
});
