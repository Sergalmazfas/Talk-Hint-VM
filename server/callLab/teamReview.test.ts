import { describe, it, expect } from "vitest";
import { teamIntakeSchema, teamQASchema, teamMailHeader, teamReviewConfirmed, teamStandards,
  intakeJsonSchema, authorJsonSchema, qaJsonSchema, intakeForSource, professionStandards } from "../../shared/teamReview";
import { renderProcessLetter } from "./processReport";
import { detectHintIncident } from "./watchdog";
import { renderHintDaily, dueHintDay } from "./dailyReport";
import { runHintTeamReview } from "./teamReview";
import { initialState } from "../aiCrew/domain";
import { secretaryOutputSchema } from "../aiCrew/secretaryOutput";
import { configureDeploymentCycle } from "../aiCrew/deploymentCycle";
import { deploymentStandard, deploymentPacket } from "../aiCrew/deployPacket";
const checks = () => [1,2,3,4].map(duty => ({ duty, confirmed: true, evidence: "цитата", note: null }));
const intake = { entry: "чат приложения", plan_found: true, status: "не по стандарту",
  missing: ["ось"], unanswered: ["какая ось?"], opening_ready: null,
  duties_done: [1,2,3,4].map(duty => ({ duty, done: true, evidence: "сохранённый план", note: null })), note: "" };
const qa = { intake_checks: checks(), author_checks: checks(), missed: [],
  execution: "Ось не была известна", broken_at: "постановка — нет оси", issues: ["В плане не указана ось"], note: "" };
describe("two team contracts and mail", () => {
  it("keeps all owner-approved standards, without blocking a phone call", () => {
    expect(professionStandards.driver.tires).toEqual(["ось","позиция","размер","новые/б/у","бюджет","тягач/трейлер"]);
    expect(teamStandards.hint.required).toHaveLength(5);
    expect(teamIntakeSchema.parse(intake).status).toBe("не по стандарту");
  });
  it("rejects missing/duplicate duties, invented plan success, and unknown without a source note", () => {
    expect(teamIntakeSchema.safeParse({ ...intake, plan_found: false, status: "по стандарту" }).success).toBe(false);
    expect(teamQASchema.safeParse({ ...qa, intake_checks: [checks()[0],checks()[0],checks()[2],checks()[3]] }).success).toBe(false);
    expect(teamQASchema.safeParse({ ...qa, intake_checks: [{ duty: 1, confirmed: null, evidence: null, note: null },...checks().slice(1)] }).success).toBe(false);
    expect(teamReviewConfirmed({ ...qa, intake_checks: [{ duty: 1, confirmed: null, evidence: null, note: "Нет источника; взять план из calls.metadata" },...checks().slice(1)] })).toBe(false);
  });
  it("sends only supported Anthropic constraints, enforcing ranges/counts locally", () => {
    for (const schema of [intakeJsonSchema, authorJsonSchema, qaJsonSchema]) {
      const raw = JSON.stringify(schema);
      expect(raw).not.toMatch(/\"(?:minimum|maximum|minItems|maxItems)\":/);
    }
    for (const stage of ["author", "review", "summary"])
      expect(JSON.stringify(secretaryOutputSchema(stage, true))).not.toMatch(/\"(?:minimum|maximum|minItems|maxItems)\":/);
    expect(teamIntakeSchema.safeParse({ ...intake, duties_done: intake.duties_done.slice(1) }).success).toBe(false);
    expect(intakeForSource({ plan_found: false, entry: null }).safeParse(intake).success).toBe(false);
  });
  it.each(["secretary", "hint"])("passes only applicable %s release checks, preserves models and the old Hint header", async department => {
    const s = initialState(); s.control.enabled = true; s.control.dailyLimitMicroUsd = 1e6;
    const at = "2026-11-23T00:00:00.000Z", build = { sourceHash: "b".repeat(64), builtAt: at };
    configureDeploymentCycle(s, "owner", { revision: 0, enabled: true, writesApproved: false,
      compactSecretaryEnabled: true, approvalRef: "Explicit isolated test", monthlyLimitMicroUsd: 1e6 });
    // Historical published packet: v2 no longer invents an accepted plan at boot.
    const packet = deploymentPacket({ ...build, deployment: { ...deploymentStandard, department } }, at);
    s.deploymentCycle!.packets.push(packet); s.deploymentCycle!.activeReleaseId = packet.id;
    const order: string[] = [];
    const inputs: any[] = [];
    const store: any = { read: async () => structuredClone(s), change: async (fn: any) => fn(s) };
    const pashaIntake = { ...intake, entry: null, plan_found: true, status: "не по стандарту", missing: ["ожидаемый результат"] };
    let requests = 0;
    const provider: any = { message: async (_model: string, input: string) => {
      inputs.push(JSON.parse(input));
      const first = requests++ === 0;
      order.push(first ? "intake" : "letter");
      return { model: "claude-sonnet-5-5", text: JSON.stringify(first ? pashaIntake :
        { summary_ru: "Разбор", quality_ru: "Сверено", limitations_ru: [], proposals_ru: [],
          execution: "Не было плана", broken_at: "постановка", found: "Нет плана" }),
      usage: { input_tokens: 10, output_tokens: 10 } };
    } };
    const run: any = async (source: any, options: any) => {
      order.push("worker");
      expect(source.team_intake).toEqual(pashaIntake);
      expect(options.qaModel).toBe("claude-opus-5-5");
      expect(source.goal).toBe("unchanged goal");
      expect(!!source.team_contract.publishedExpectations).toBe(department === "hint");
      return { qa_status: "QA: принято", analysis: { summary_ru: "Факт" }, team_review: { qa, raw: { qa } } };
    };
    const result = await runHintTeamReview(null as any, { call_id: "old", owner_verified: true,
      processing_authorized: true, call_plan: null, goal: "unchanged goal", code_version: build,
      ended_at: "2026-11-23T00:01:00.000Z", duration_ms: 60000 }, "owner", "production", {},
    { store, provider, run });
    expect(order).toEqual(["intake","worker","letter"]);
    expect(result.team_review.confirmed).toBe(true);
    expect(result.team_review.letter.summary_ru).toBe("Разбор");
    expect(Object.values(s.postCallStages!)).toHaveLength(2);
    expect(!!inputs[0].publishedExpectations).toBe(department === "hint");
    expect(!!inputs[1].publishedExpectations).toBe(department === "hint");
  });
  it.each(["hint", "secretary"])("keeps QA visible while respecting the separate %s mail format", mode => {
    const r: any = { mode, qa_status: "QA: расхождения не устранены", qa_issues: ["Не проверена ось"],
      team_review: { intake, qa, confirmed: false }, letter: { subject: "Старое письмо", body: "Старый текст" } };
    const body = renderProcessLetter(r).body;
    if (mode === "hint") {
      expect(body).toContain("QA: расхождения не устранены. Не проверена ось");
      expect(body).toContain("Цель звонка:");
      expect(body.split("\n").length).toBeLessThanOrEqual(10);
      expect(body).not.toContain("Старый текст");
      return;
    }
    expect(body.startsWith("QA не подтвердила:")).toBe(true);
    const positions = ["Постановка:", "Выполнение:", "Где сломалось:", "Нашла команда:"].map(s => body.indexOf(s));
    expect(positions.every((p,i) => p>=0 && (!i || p>positions[i-1]))).toBe(true);
    expect(body).not.toContain("Нашла команда: проблем не найдено");
  });
  it("renders only independently checked conclusions and preserves full metric strings", () => {
    const headers = teamMailHeader({ team_review: { intake, qa, confirmed: true } });
    expect(headers[1]).toBe("Выполнение: Ось не была известна");
    expect(headers[3]).toContain("В плане не указана ось");
    expect(teamMailHeader({})).toEqual([]);
  });
  it("Tikhon detects a malformed header and the Secretary 10-minute deadline", () => {
    const now = Date.now();
    const row: any = { ended_at: new Date(now-10).toISOString(), job_key: "key", mail_status: "sent_confirmed",
      header_required: true, email_header: ["Постановка:"] };
    expect(detectHintIncident(row, now)?.code).toBe("TEAM_MAIL_HEADER_MISSING");
    expect(detectHintIncident({ ...row, lab_mode: "secretary", ended_at: new Date(now-600001).toISOString(),
      mail_status: null }, now)?.code).toBe("SECRETARY_MAIL_10_MIN");
  });
  it("counts each team's calls and emails separately, never substitutes the digest for mail", () => {
    const date = new Date("2026-11-11T18:00:00Z");
    const body = renderHintDaily(dueHintDay(date)!, [
      { lab_mode: "hint", mail_status: "sent_confirmed" }, { lab_mode: "secretary", mail_status: "prepared" },
    ], {} as any, date, true).body;
    expect(body).toContain("Hint: звонков 1 / писем 1");
    expect(body).toContain("Секретарь: звонков 1 / писем 0");
  });
});
