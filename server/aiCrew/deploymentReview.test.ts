import { describe, it, expect, vi } from "vitest";
import { initialState, type CrewState } from "./domain";
import { DeploymentCycle, configureDeploymentCycle, observeDeployment, queueDailyReview } from "./deploymentCycle";
import { deploymentPacket, MARIA_AGENT } from "./deployPacket";
import { secretaryEvidence, secretaryInput, SECRETARY_AGENTS, configureSecretary, queueSecretaryReview, secretaryReviewComplete } from "./secretaryReview";
import { CrewRuntime } from "./runtime";
import { speechAudit, countedSpeechWords } from "./secretarySpeechAudit";
import { attachSpeechAudit, compactFailures, nativeShape, compactSchema, compactIntakeInput } from "./secretaryCompact";
import { compactMailLines } from "../../shared/secretaryCompactReview";
import { verifiedReply } from "../callLab/mail";
import { secretarySpeechWords } from "../../shared/secretarySpeech";
import { nativeSecretaryResponse } from "./secretaryNative";
import { renderProcessLetter } from "../callLab/processReport";
import { detectHintIncident } from "../callLab/watchdog";
import { bindDeploymentCycle } from "./deploymentBinding";
import { reviewSecretaryCall } from "./secretaryAutomation";
import { registerProductPlan } from "./productPlan";
import { fixturePlan } from "./productCycle.fixtures";

const at = "2026-11-23T12:00:00.000Z";
const build = { commit: "a".repeat(40), sourceHash: "b".repeat(64), builtAt: at };
class Memory {
  state = initialState();
  async read() { return structuredClone(this.state); }
  async change<T>(fn: (s: CrewState) => T, expected?: number) {
    if (expected !== undefined && expected !== this.state.revision) throw Error("STALE");
    const next = structuredClone(this.state), result = fn(next); next.revision++; this.state = next; return result;
  }
}
function configured(writesApproved = false) {
  const store = new Memory(); store.state.control.enabled = true; store.state.control.dailyLimitMicroUsd = 2e6;
  configureDeploymentCycle(store.state, "owner", { revision: 0, enabled: true, writesApproved, compactSecretaryEnabled: true,
    approvalRef: "Owner explicitly approved Dev fixture", monthlyLimitMicroUsd: 2e6 });
  // Historical packet fixture remains readable; new work uses a pre-Publish card.
  const packet = deploymentPacket(build, at), c = store.state.deploymentCycle!;
  c.packets.push(packet); c.activeReleaseId = packet.id;
  c.events.push({ id: `legacy:${packet.id}`, releaseId: packet.id, kind: "publication", at, status: "queued", packet, facts: [] });
  registerProductPlan(c.product!, fixturePlan(), at, "owner:free-fixture");
  return store;
}
const provider = () => ({
  listModels: vi.fn(async () => [{ id: MARIA_AGENT.modelId, display_name: "fixture" }]),
  message: vi.fn(async (model: string, input: string) => {
    const p = JSON.parse(input);
    const output = p.role === "Мария Соболь" ? { version: 2, criteriaHash: p.card.criteriaHash,
      hypothesis: p.card.change.hypothesis, assignedDepartments: p.card.departments, note: "Гипотеза передана" } :
      { version: 2, criteriaHash: p.card.criteriaHash, department: "secretary", accepted: true, reason: "Проверки приняты" };
    return { model, text: JSON.stringify(output), usage: { input_tokens: 100, output_tokens: 50 }, stopReason: "end_turn" };
  }),
});
function evidence() {
  const e = secretaryEvidence("Check the case", [
    { speaker: "secretary", text: "Hi, hello?" }, { speaker: "guest", text: "How can I help?" },
    { speaker: "secretary", text: "Hi, is the AirPods case for Sergey still there?" },
    { speaker: "guest", text: "No." },
  ], "fixture");
  attachSpeechAudit(e, ["AirPods", "Sergey"]); return e;
}
describe("compact code audit", () => {
  it("counts arbitrary CamelCase as a word, not an invented name", () => {
    expect(countedSpeechWords("Please WaitHere now")).toBe(3);
    expect(secretarySpeechWords("Please WaitHere now")).toBe(2); // Historical authoring unchanged.
  });
  it("excludes only confirmed names and literal values", () => {
    expect(countedSpeechWords("Ask Sergey about 48213 and $50", ["Sergey"])).toBe(3);
    expect(countedSpeechWords("Ask Sergey about 48213 and $50")).toBe(4);
    expect(countedSpeechWords("Email person@example.com please")).toBe(2);
  });
  it("audits every secretary turn, longest and missing frame honestly", () => {
    const e = evidence(), a = speechAudit(e, ["AirPods", "Sergey"]);
    expect(a.turns).toHaveLength(2); expect(a.longest?.turn).toBe(2);
    expect(a.boundary.status).toBe("не проверено");
    expect(a.firstPhrase.status).toBe("не проверено");
  });
  it("requires the approved phrase, detects a probe before it", () => {
    const e = evidence(); (e.intakeSource as any).plan = { secretaryOpening: { firstPhrase: e.transcript[2].text }, sayAsk: [] };
    const a = speechAudit(e); expect(a.firstPhrase.status).toBe("не совпала");
    expect(a.firstPhrase.probeBeforeApproved).toBe(true); expect(a.firstPhrase.matchedAt).toBe(2);
  });
  it("rejects fabricated metrics and duplicate QA actions", () => {
    const e = evidence();
    const checks = ["gleb", "leva"].flatMap(role => [1, 2, 3, 4].map(action => ({
      role, action, confirmed: true, turn: 2, quote: e.transcript[2].text, planPath: null, planQuote: null,
      metric: { turn: 2, words: 999 }, reason: "Проверил" })));
    expect(compactFailures("review", { version: 3, checks, rapport: "Проверено" }, e)).toContain("QA_NUMBER:gleb:1");
    checks[1] = checks[0];
    expect(compactFailures("review", { version: 3, checks, rapport: "Проверено" }, e)[0]).toBe("OUTPUT_SCHEMA_INVALID");
  });
  it("does not accept a guest quote as a secretary SAY", () => {
    const e = evidence(); e.points = ["Say hello"]; e.pointKinds = ["say"];
    const raw = { version: 3, points: [{ index: 0, kind: "say", status: "выполнено", turn: 3, quote: "No.", reason: "Есть цитата" }],
      naturalness: { verdict: "не проверено", turn: -1, quote: "", reason: "Нет звука" }, boundary: [], rapport: "Один пункт" };
    expect(compactFailures("author", raw, e)).toContain("POINT_CITATION:0");
  });
  it("does not require the retired ideal dialogue or speculative expectations", () => {
    const e = evidence(); e.points = []; e.pointKinds = [];
    const raw = { version: 3, points: [], naturalness: { verdict: "не проверено", turn: -1, quote: "", reason: "Нет речи" },
      boundary: [], rapport: "Данных недостаточно" };
    expect(compactFailures("author", raw, e)).toEqual([]);
    expect(JSON.stringify(nativeShape(compactSchema("author")))).not.toContain("dialogue");
  });
  it("does not transmit unsupported array bounds, while local QA remains exactly eight unique checks", () => {
    for (const stage of ["author", "review", "summary"]) {
      const wire = JSON.stringify(nativeShape(compactSchema(stage)));
      expect(wire).not.toMatch(/minItems|maxItems|minimum|maximum/);
    }
    expect(compactSchema("review").safeParse({ version: 3, checks: [], rapport: "None" }).success).toBe(false);
  });
  it("uses one native call per compact role and preserves invalid raw text", async () => {
    const invoke = vi.fn(async () => ({ text: "not JSON", stopReason: "end_turn" }));
    const result = await nativeSecretaryResponse(JSON.stringify({ compactVersion: 3, evidence: evidence() }), "author", invoke, {}, 2800);
    expect(invoke).toHaveBeenCalledTimes(1); expect(result).toEqual({ invalidRawText: "not JSON" });
  });
  it("renders five lines, never silently marks invalid output successful", () => {
    const lines = compactMailLines({ version: 3, letter: null });
    expect(lines).toHaveLength(5); expect(lines[0]).toContain("не проверено");
  });
});
describe("publication/daily cycle and budget", () => {
  it("does not cross a restricted test-series boundary", async () => {
    const m = configured(), p = provider(); m.state.control.testSeriesId = "restricted";
    await new DeploymentCycle({ environment: "production", store: m, provider: p }).tick();
    expect(p.message).not.toHaveBeenCalled();
  });
  it("retains the reservation for an unexpected billed model", async () => {
    const m = configured(), p = provider(); p.message.mockResolvedValue({
      model: "another-model", text: "{}", usage: { input_tokens: 10, output_tokens: 10 }, stopReason: "end_turn" });
    await new DeploymentCycle({ environment: "production", store: m, provider: p, now: () => new Date(at) }).tick();
    expect(Object.values(m.state.deploymentCycle!.product!.requests)[0].status).toBe("unknown");
    expect(m.state.budget[at.slice(0, 10)].reserved).toBeGreaterThan(0);
    expect(m.state.budget[at.slice(0, 10)].spent).toBe(0);
  });
  it("collects only owner-bound reports for the exact build at call start, not the latest release", async () => {
    const m = configured(), first = m.state.deploymentCycle!.packets[0];
    const later = new Date(Date.parse(at) + 60000).toISOString();
    const second = deploymentPacket({ ...first.build, builtAt: later }, later);
    m.state.deploymentCycle!.packets.push(second);
    const row = (id: string, build: any, start: string) => ({ key: id, user_id: "owner", lab_mode: "hint", started_at: start,
      ended_at: new Date(Date.parse(later) + 120000).toISOString(), metadata: { codeVersion: build },
      report: { qa_status: "QA: принято", team_review: { confirmed: true,
        deploymentAssignmentId: id === "new" ? second.id : first.id,
        letter: { execution: "Паша передал факты звонка", limitations_ru: [] } } } });
    const rows = [row("old", first.build, at), row("new", second.build, later),
      row("unversioned", { sourceHash: first.build.sourceHash }, later)];
    await bindDeploymentCycle({ environment: "production", owner: "owner", store: m,
      provider: provider(), company: { read: async () => { throw Error("UNEXPECTED_BOOK_WRITE"); } } as any,
      pool: { query: vi.fn(async () => ({ rows })) } as any }).tick();
    expect(m.state.deploymentCycle!.facts.map(f => [f.id, f.releaseId, f.confirmed])).toEqual([
      ["old", first.id, true], ["new", second.id, true] ]);
  });
  it("deduplicates process restart; a new compiled publish is another packet", () => {
    const m = configured(); observeDeployment(m.state, build, at);
    expect(m.state.deploymentCycle!.product!.seenPublications).toHaveLength(1);
    observeDeployment(m.state, { ...build, builtAt: "2026-11-23T13:00:00.000Z" }, at);
    expect(m.state.deploymentCycle!.product!.seenPublications).toHaveLength(2);
  });
  it("schedules the Denver evening even on publication day, never in the morning", () => {
    const m = configured(); expect(queueDailyReview(m.state, at)).toBeNull();
    expect(queueDailyReview(m.state, "2026-11-24T03:00:00.000Z")).toBe("evening:2026-11-23");
    expect(queueDailyReview(m.state, "2026-11-24T15:00:00.000Z")).toBeNull();
  });
  it("does nothing in Dev or while disabled", async () => {
    const m = configured(), p = provider();
    await new DeploymentCycle({ environment: "development", store: m, provider: p }).tick();
    m.state.deploymentCycle!.enabled = false;
    await new DeploymentCycle({ environment: "production", store: m, provider: p }).tick();
    expect(p.message).not.toHaveBeenCalled();
  });
  it("runs Maria and real manager acknowledgements, never writes without approval", async () => {
    const m = configured(), p = provider(), persist = vi.fn(), deliver = vi.fn();
    const c = new DeploymentCycle({ environment: "production", store: m, provider: p, persist, deliver, now: () => new Date(at) });
    await c.tick(); await c.tick();
    expect(p.message).toHaveBeenCalledTimes(2); expect(persist).not.toHaveBeenCalled(); expect(deliver).not.toHaveBeenCalled();
    const card = m.state.deploymentCycle!.product!.cards["682@1"];
    expect(card.heads.secretary?.accepted).toBe(true);
    expect(m.state.budget[at.slice(0, 10)].reserved).toBe(0);
    expect(m.state.budget[at.slice(0, 10)].spent).toBeGreaterThan(0);
  });
  it("retains reserve and stops all paid retries after unknown spend", async () => {
    const m = configured(), p = provider(); p.message.mockRejectedValue(Error("unknown"));
    const c = new DeploymentCycle({ environment: "production", store: m, provider: p, now: () => new Date(at) });
    await c.tick(); await c.tick();
    expect(p.message).toHaveBeenCalledTimes(1); expect(Object.values(m.state.deploymentCycle!.product!.requests)[0].status).toBe("unknown");
    expect(m.state.budget[at.slice(0, 10)].reserved).toBeGreaterThan(0);
  });
  it("does not spend without enough monthly reservation", async () => {
    const m = configured(), p = provider(); m.state.deploymentCycle!.monthlyLimitMicroUsd = 1;
    await new DeploymentCycle({ environment: "production", store: m, provider: p, now: () => new Date(at) }).tick();
    expect(p.message).not.toHaveBeenCalled();
  });
  it("settles known invalid output, without retrying", async () => {
    const m = configured(), p = provider();
    p.message.mockResolvedValue({ text: "{}", model: MARIA_AGENT.modelId,
      usage: { input_tokens: 10, output_tokens: 20 }, stopReason: "end_turn" });
    const c = new DeploymentCycle({ environment: "production", store: m, provider: p, now: () => new Date(at) });
    await c.tick(); await c.tick();
    expect(p.message).toHaveBeenCalledTimes(1); expect(Object.values(m.state.deploymentCycle!.product!.requests)[0].status).toBe("invalid");
    expect(m.state.budget[at.slice(0, 10)]).toEqual({ spent: 440, reserved: 0 });
  });
  it("does not inherit book or email permission from legacy writesApproved", async () => {
    const m = configured(true), p = provider(), persist = vi.fn(async () => [{ receipt: "verified" }]), deliver = vi.fn(async () => "gmail-known");
    const c = new DeploymentCycle({ environment: "production", store: m, provider: p, persist, deliver, now: () => new Date(at) });
    await c.tick(); expect(deliver).not.toHaveBeenCalled();
    await c.tick(); await c.tick();
    expect(deliver).not.toHaveBeenCalled(); expect(persist).not.toHaveBeenCalled();
    expect(m.state.deploymentCycle!.events[0].ownerDecision).toBeUndefined();
  });
  it("rejects a retroactive/non-QA finding of success", async () => {
    const m = configured(), p = provider();
    const e = m.state.deploymentCycle!.events[0];
    m.state.deploymentCycle!.facts.push({ id: "old", department: "secretary", releaseId: e.releaseId, at,
      confirmed: true, retrospective: true, facts: [], source: "old" });
    p.message.mockResolvedValueOnce({ model: MARIA_AGENT.modelId, text: JSON.stringify({ version: 1, finding: "сработало",
      summary: "Все хорошо", evidenceIds: ["old"], nextDepartment: "secretary", letter: ["a", "b", "c"] }),
      usage: { input_tokens: 10, output_tokens: 10 }, stopReason: "end_turn" });
    await new DeploymentCycle({ environment: "production", store: m, provider: p, now: () => new Date(at) }).tick();
    expect(Object.values(m.state.deploymentCycle!.product!.requests)[0].status).toBe("invalid");
  });
});
describe("compact production path with free fixture transport", () => {
  it("passes the published assignment into Gleb and all three actual Secretary role prompts", () => {
    const m = configured(), packet = m.state.deploymentCycle!.packets[0];
    configureSecretary(m.state, true, 2e6, "owner", at, SECRETARY_AGENTS.map(a => a.modelId));
    const e = secretaryEvidence("Ask price", [{ speaker: "guest", text: "$150" }], "fixture");
    attachSpeechAudit(e); e.deploymentAssignment = { id: packet.id, hash: packet.hash, createdAt: packet.createdAt, change: packet.change };
    const chars = Object.fromEntries(SECRETARY_AGENTS.map(a => [a.agentId, { traits: ["a", "b", "c"], motto: "Check" }]));
    const task = queueSecretaryReview(m.state, "owner", "fixture-with-release", e, chars, at);
    expect(JSON.parse(compactIntakeInput(e)).publishedExpectations.id).toBe(packet.id);
    for (const [i, stage] of ["author", "review", "summary"].entries()) {
      task.secretaryReview!.status = stage as any;
      const input = JSON.parse(secretaryInput(m.state, task, SECRETARY_AGENTS[i].agentId, SECRETARY_AGENTS[i].modelId));
      expect(input.publishedExpectations.id).toBe(packet.id);
      expect(input.instruction).not.toContain("Новый стандарт на старом звонке");
    }
  });
  it("does not queue Leva after an unsettled Gleb request", async () => {
    const m = configured(), models = SECRETARY_AGENTS.map(a => a.modelId);
    configureSecretary(m.state, true, 2e6, "owner", at, models);
    const intake = vi.fn(async () => ({ output: null, note: "UNKNOWN_NO_RETRY",
      record: { status: "unknown", reserve: 100, model: models[0] } as any }));
    const model = { documents: SECRETARY_AGENTS.map(a => ({
      text: JSON.stringify({ visualPassport: { roleId: a.agentId, character: { traits: ["a", "b", "c"], motto: "Проверять" } } }),
    })) };
    const call = { user_id: "owner", call_sid: "fake-unknown", lab_mode: "secretary", ended_at: at, metadata: {} };
    const task = { user_id: "owner", call_sid: call.call_sid, instruction: "Ask price",
      transcript_turns: [{ role: "guest", text: "$150" }] };
    const outcome = await reviewSecretaryCall(call, task, "owner", "production", new Date(at), {
      environment: "production", store: () => m, model: async () => model, intake } as any);
    expect(intake).toHaveBeenCalledTimes(1);
    expect(outcome && !outcome.pending && outcome.failed.join(" ")).toContain("NO_DOWNSTREAM_SPEND");
    expect(m.state.tasks).toHaveLength(0);
  });
  it("completes exactly three native role calls without the retired legacy validators", async () => {
    const m = new Memory(), s = m.state; s.control.enabled = true; s.control.dailyLimitMicroUsd = 2e6;
    configureSecretary(s, true, 20e6, "owner", at, SECRETARY_AGENTS.map(a => a.modelId));
    const e = secretaryEvidence("Ask price", [
      { speaker: "secretary", text: "What is the price?" }, { speaker: "guest", text: "$150" },
    ], "fixture");
    e.points = ["Ask price"]; e.pointKinds = ["ask"]; attachSpeechAudit(e);
    e.teamIntake = { output: { entry: null, plan_found: false, status: "плана не было", missing: [], unanswered: [],
      opening_ready: null, duties_done: [1, 2, 3, 4].map(duty =>
        ({ duty: duty as 1 | 2 | 3 | 4, done: null, evidence: null, note: "Нет плана" })), note: "Фикстура" } };
    const characters = Object.fromEntries(SECRETARY_AGENTS.map(a => [a.agentId, { traits: ["a", "b", "c"], motto: "Проверять" }]));
    const task = queueSecretaryReview(s, "owner", "fixture-call", e, characters, at);
    const c = (text: string) => ({ text, turn: 1, quote: "$150" });
    const outputs: Record<string, any> = {
      author: { version: 3, points: [{ index: 0, kind: "ask", status: "выполнено", turn: 1, quote: "$150", reason: "Цена названа" }],
        naturalness: { verdict: "естественно", turn: 0, quote: "What is the price?", reason: "Короткий вопрос" },
        boundary: [], rapport: "Цена названа; рамка не проверена." },
      review: { version: 3, checks: ["gleb", "leva"].flatMap(role => [1, 2, 3, 4].map(action =>
        ({ role, action, confirmed: null, turn: -1, quote: "", planPath: null, planQuote: null, metric: null,
          reason: "Не проверено в этой фикстуре" }))), rapport: "Не подтверждаю полную проверку." },
      summary: { version: 3, learned: [c("Названа цена $150"), { text: "Не проверено: цель визита", turn: -1, quote: "" },
        { text: "Не проверено: день визита", turn: -1, quote: "" }], broken: { text: "Не проверено: полного плана нет", turn: -1, quote: "" },
        improvement: null, planFact: [{ expectation: "Узнать цену", fact: "Названа цена $150", status: "сработало", turn: 1, quote: "$150" }] },
    };
    const api = { listModels: async () => [], message: vi.fn(async (model: string, input: string) => ({
      model, text: JSON.stringify(outputs[JSON.parse(input).stage]), usage: { input_tokens: 10, output_tokens: 10 }, stopReason: "end_turn" })) };
    const runtime = new CrewRuntime(m, api, "production", () => new Date(at));
    for (let i = 0; i < 3; i++) await runtime.tick();
    const result = m.state.tasks.find(t => t.id === task.id)!;
    expect(api.message).toHaveBeenCalledTimes(3);
    expect(result.secretaryReview?.outputVersion).toBe(3);
    expect(result.secretaryReview?.validationFailures).toEqual({ author: [], review: [], summary: [] });
    expect(result.secretaryReview?.verdict).toBe("not_confirmed");
    expect(secretaryReviewComplete(m.state, result)).toBe(true);
    expect(m.state.documents).toHaveLength(3);
  });
  it("renders compact Secretary only; Hint version numbers do not change its old header contract", () => {
    const letter = { version: 3, learned: [1, 2, 3].map(i => ({ text: `Факт ${i}`, turn: 0, quote: "yes" })),
      broken: { text: "Слишком длинная реплика", turn: 0, quote: "yes" }, improvement: null,
      planFact: [{ expectation: "Кратко", fact: "Длинно", status: "не сработало", turn: 0, quote: "yes" }] };
    const report = { mode: "secretary", environment: "production", team_review: { version: 3, letter, confirmed: true },
      private_report_path: `/api/admin/call-lab/reports/${"a".repeat(64)}` };
    const mail = renderProcessLetter(report);
    expect(mail.body.match(/Что узнали:/g)).toHaveLength(3);
    expect(mail.body).not.toContain("D1"); expect(mail.body).toContain("ID");
    const row = { call_sid: "fixture", job_key: "fixture-job", ended_at: new Date(Date.parse(at) - 100000).toISOString(), job_status: "report_ready",
      has_report: true, qa_status: "QA: принято", execution: "secretary_review_completed", mail_status: "sent_confirmed",
      header_required: true, team_version: 3, lab_mode: "secretary", email_header: compactMailLines(report.team_review) };
    expect(detectHintIncident(row, Date.parse(at))).toBeNull();
    expect(detectHintIncident({ ...row, lab_mode: "hint", email_header:
      ["Постановка: ок", "Выполнение: ок", "Где сломалось: нет", "Нашла команда: да"] }, Date.parse(at))).toBeNull();
  });
});
describe("verified owner's reply", () => {
  const sent = { id: "s", threadId: "thread", internalDate: "100" };
  const message = (body = "Да") => ({ id: "reply", threadId: "thread", internalDate: "101", labelIds: ["SENT"],
    payload: { mimeType: "text/plain", headers: [{ name: "From", value: "Owner <owner@example.com>" },
      { name: "In-Reply-To", value: "<specific>" }], body: { data: Buffer.from(body).toString("base64url") } } });
  it("accepts only the owner's explicit reply to the known message", () => {
    expect(verifiedReply(message(), sent, "owner@example.com", "<specific>")).toEqual({ approved: true });
    expect(verifiedReply(message("Нет"), sent, "owner@example.com", "<specific>")).toEqual({ approved: false });
  });
  it("does not approve quoted or extended instructions", () => {
    expect(verifiedReply(message("> Да"), sent, "owner@example.com", "<specific>")).toBeNull();
    expect(verifiedReply(message("Да, и поменяй продукт"), sent, "owner@example.com", "<specific>")).toBeNull();
  });
  it("rejects spoofed inbound From, other threads and other senders", () => {
    const m = message(); m.labelIds = ["INBOX"]; expect(verifiedReply(m, sent, "owner@example.com", "<specific>")).toBeNull();
    const n = message(); n.threadId = "other"; expect(verifiedReply(n, sent, "owner@example.com", "<specific>")).toBeNull();
    expect(verifiedReply(message(), sent, "other@example.com", "<specific>")).toBeNull();
  });
});
