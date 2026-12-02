import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mock.create }; } }));
import { ResponsesChatProvider } from "./provider";
import { proposedPlan } from "./plans";
import { PlanValidationError, planValidation, planFailureText } from "./planValidation";
import { ChatService } from "./service";
import { ChatRepository } from "./repository";

const questions = Array.from({ length: 15 }, (_, i) => `Отдельный вопрос ${i + 1}?`);
const plan = { goal: "Узнать условия студии 700", ownerFacts: ["Въезд в декабре, срок 12 месяцев"],
  sayAsk: questions, expectedQuestions: [], unknowns: [], disclosurePolicy: { allowed: [], forbidden: ["Не платить"] },
  language: "en", executor: "secretary", voicemail: "skip", targetPhone: "+12025550101" };
function round(args: unknown, requestId = "req_1", complete = true, name = "propose_call_plan") {
  const item = { type: "function_call", name, call_id: `call_${requestId}`,
    arguments: typeof args === "string" ? args : JSON.stringify(args) };
  return { withResponse: async () => ({ request_id: requestId, data: (async function* () {
    yield { type: "response.output_item.done", item };
    if (complete) yield { type: "response.completed", response: { output: [item],
      usage: { input_tokens: 10, output_tokens: 5 } } };
  })() }) };
}
async function run() {
  const events = [];
  for await (const event of new ResponsesChatProvider({ available: () => true, search: vi.fn(async () => ({ places: [] })) }).generate(
    [{ role: "user", text: "Подготовь карточку, не звони", status: "complete" } as any], [],
    new AbortController().signal)) events.push(event);
  return events;
}
beforeEach(() => {
  vi.stubEnv("OPENAI_API_KEY", "unit-test-not-a-key");
  // These historical format-repair fixtures intentionally exercise the rollback path.
  vi.stubEnv("CHAT_CONCISE_TASK_INTAKE_ENABLED", "false");
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
describe("Chat proposal validation recovery — offline, no calls", () => {
  it("records all safe validation paths, never raw values/messages/unknown property names", () => {
    try {
      proposedPlan({ ...plan, goal: "PRIVATE_VALUE".repeat(100), ownerFacts: ["PRIVATE_VALUE".repeat(80)],
        language: "PRIVATE_LANGUAGE", ["private-address@example.invalid"]: true });
      expect.fail("must reject");
    } catch (e) {
      expect(e).toBeInstanceOf(PlanValidationError);
      const d = (e as PlanValidationError).validation;
      expect(d.issueCount).toBe(4);
      expect(d.issues.map(i => i.path)).toEqual(expect.arrayContaining(["goal", "ownerFacts.0", "language", "$"]));
      expect(JSON.stringify(d)).not.toMatch(/PRIVATE_|private-address|example.invalid/);
      expect(d.issues.find(i => i.code === "unrecognized_keys")?.keys).toEqual(["[unknown]"]);
    }
  });
  it("repairs an oversized housing checklist once without losing facts or prohibitions", async () => {
    const fact = "Номер проверен владельцем", ban = "Не резервировать";
    mock.create.mockReturnValueOnce(round({ ...plan, sayAsk: [...questions, fact, ban] }))
      .mockReturnValueOnce(round({ ...plan, ownerFacts: [...plan.ownerFacts, fact],
        disclosurePolicy: { allowed: [], forbidden: [...plan.disclosurePolicy.forbidden, ban] } }, "req_2"));
    const events = await run();
    expect(mock.create).toHaveBeenCalledTimes(2);
    expect(events[1].validation?.issues).toContainEqual({ path: "sayAsk", code: "too_big", maximum: 15 });
    const action = events.find(e => e.action)!.action!;
    expect(action.plan.sayAsk).toEqual(questions);
    expect(action.plan.ownerFacts).toContain(fact);
    expect(action.plan.disclosurePolicy.forbidden).toContain(ban);
    expect(action.plan.targetPhone).toBe(plan.targetPhone);
    expect(action.status).toBe("proposed");
    expect(events.filter(e => e.usage)).toHaveLength(2);
    const body = mock.create.mock.calls[1][0];
    expect(body.tools.map((t: any) => t.name)).toEqual(["propose_call_plan"]);
    expect(body.input.at(-1).type).toBe("function_call_output");
    expect(body.input.at(-1).output).toContain("PLAN_NOT_CREATED");
    expect(body.input.at(-1).output).toContain('"maximum":15');
  });
  it.each(["{", "null", "[]", JSON.stringify({ plan })])("corrects invalid JSON/envelope %s using feedback, not silent field stripping", async input => {
    mock.create.mockReturnValueOnce(round(input)).mockReturnValueOnce(round(plan, "req_2"));
    expect((await run()).find(e => e.action)?.action?.plan).toEqual({ ...plan, intakeOrigin: "app_chat" });
    expect(mock.create).toHaveBeenCalledTimes(2);
  });
  it("also reports invalid intake metadata without injecting it into the signed plan", async () => {
    mock.create.mockReturnValueOnce(round({ ...plan, intake: { action: "PRIVATE_INVALID" } }))
      .mockReturnValueOnce(round(plan, "req_2"));
    const events = await run();
    expect(events.find(e => e.validation)?.validation?.phase).toBe("intake");
    expect(events.find(e => e.action)?.action?.plan).not.toHaveProperty("intake");
  });
  it.each([{ targetPhone: undefined }, { goal: " " }])("handles missing phone/empty objective without an empty failure %j", async change => {
    mock.create.mockReturnValueOnce(round({ ...plan, ...change })).mockReturnValueOnce(round(plan, "req_2"));
    const events = await run();
    expect(events.find(e => e.action)?.action?.plan.targetPhone).toBe(plan.targetPhone);
  });
  it("does not loop if both completed proposals fail", async () => {
    mock.create.mockReturnValue(round({ ...plan, sayAsk: [...questions, "Ещё один вопрос?"] }));
    await expect(run()).rejects.toMatchObject({ code: "INVALID_CALL_PLAN" });
    expect(mock.create).toHaveBeenCalledTimes(2);
  });
  it("allows exactly two existing search rounds plus one bounded format correction", async () => {
    mock.create.mockReturnValueOnce(round({ query: "apartments", city: "Miami" }, "req_1", true, "search_places"))
      .mockReturnValueOnce(round({ query: "apartments", city: "Miami" }, "req_2", true, "search_places"))
      .mockReturnValueOnce(round("{", "req_3")).mockReturnValueOnce(round(plan, "req_4"));
    const events = await run();
    expect(events.find(e => e.action)?.action?.plan.targetPhone).toBe(plan.targetPhone);
    expect(mock.create).toHaveBeenCalledTimes(4);
    expect(events.filter(e => e.usage)).toHaveLength(4);
  });
  it.each([
    { targetPhone: "+12025550102" }, { executor: "hint" }, { language: "ru" },
    { voicemail: "leave" }, { disclosurePolicy: { allowed: [], forbidden: [] } },
  ])("does not let a format correction change recipient/policy: %j", async change => {
    mock.create.mockReturnValueOnce(round({ ...plan, sayAsk: [...questions, "Ещё вопрос?"] }))
      .mockReturnValueOnce(round({ ...plan, ...change }, "req_2"));
    await expect(run()).rejects.toBeInstanceOf(PlanValidationError);
    expect(mock.create).toHaveBeenCalledTimes(2);
  });
  it("does not retry an incomplete response, even if its partial proposal is invalid", async () => {
    mock.create.mockReturnValue(round("{", "req_1", false));
    await expect(run()).rejects.toThrow("MODEL_RESPONSE_INCOMPLETE");
    expect(mock.create).toHaveBeenCalledOnce();
  });
  it("does not convert a transport failure into a format retry", async () => {
    mock.create.mockReturnValue({ withResponse: async () => { throw Error("offline"); } });
    await expect(run()).rejects.toMatchObject({code:"MODEL_REQUEST_FAILED",failure:{kind:"request_error"}});
    expect(mock.create).toHaveBeenCalledOnce();
  });
  it("forbids privileged tools during correction", async () => {
    mock.create.mockReturnValueOnce(round("{")).mockReturnValueOnce({
      withResponse: async () => ({ data: (async function* () {
        yield { type: "response.output_item.done", item: { type: "function_call", name: "start_call", arguments: "{}" } };
      })() }),
    });
    await expect(run()).rejects.toThrow("INVALID_PLAN_PROPOSAL");
  });
  it("a model can explain the limit instead of returning a truncated card", async () => {
    mock.create.mockReturnValueOnce(round("{")).mockReturnValueOnce({
      withResponse: async () => ({ data: (async function* () {
        yield { type: "response.output_text.delta", delta: "Нужны два отдельных плана; согласуем разделение?" };
        yield { type: "response.completed", response: {} };
      })() }),
    });
    const events = await run();
    expect(events.some(e => e.action)).toBe(false);
    expect(events.at(-1)?.complete).toBe(true);
  });
});
describe("Legacy iOS receives an explanation, not an empty failed bubble", () => {
  it("retains a safe sayAsk item/subreason in service diagnostics AND repository JSON", async () => {
    const validation = { phase: "schema" as const, issueCount: 1,
      issues: [{ path: "sayAsk.2", code: "bundled_questions", reason: "length" as const,
        reasons: ["length" as const], wordCount: 9, questionCount: 0, maximum: 8 }] };
    const r = { claim: vi.fn(async () => true), messages: vi.fn(async () => ({ messages: [] })), save: vi.fn() };
    const provider = { available: () => true, generate: async function* () {
      yield { validation }; throw new PlanValidationError(validation);
    } };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await (new ChatService(r as any, provider) as any).run("owner", "conversation", "reply", 1, []);
    const evidence = r.save.mock.calls.at(-1)![5];
    expect(evidence.validation).toEqual([validation]);
    const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rowCount: 1, rows: [] }));
    await new ChatRepository({ query } as any).save("owner", "reply", "Error", "failed", "INVALID_CALL_PLAN", evidence);
    expect(JSON.parse(query.mock.calls[0][1][7] as string).validation).toEqual([validation]);
  });
  it("keeps both model usages and the proposal, without creating a task during repair", async () => {
    mock.create.mockReturnValueOnce(round("{")).mockReturnValueOnce(round(plan, "req_2"));
    const r = { claim: vi.fn(async () => true), messages: vi.fn(async () => ({ messages: [] })), save: vi.fn() };
    const backend = { saveHint: vi.fn(), reviewSecretary: vi.fn() };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await (new ChatService(r as any, new ResponsesChatProvider({ available: () => false, search: vi.fn() }), {} as any, backend) as any)
      .run("owner", "conversation", "reply", 1, []);
    expect(r.save).toHaveBeenLastCalledWith("owner", "reply", plan.goal, "complete", null,
      expect.objectContaining({ action: expect.objectContaining({ status: "proposed" }),
        usage: expect.objectContaining({ input_tokens: 20, output_tokens: 10, rounds: expect.any(Array) }) }));
    expect(r.save.mock.calls.at(-1)?.[5].usage.rounds).toHaveLength(2);
    expect(backend.saveHint).not.toHaveBeenCalled();
    expect(backend.reviewSecretary).not.toHaveBeenCalled();
  });
  it("explains incomplete invalid JSON without retrying the unfinished model request", async () => {
    mock.create.mockReturnValueOnce(round("{", "req_1", false));
    const r = { claim: vi.fn(async () => true), messages: vi.fn(async () => ({ messages: [] })), save: vi.fn() };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await (new ChatService(r as any, new ResponsesChatProvider({ available: () => false, search: vi.fn() })) as any)
      .run("owner", "conversation", "reply", 1, [], undefined, false, false, undefined, "ru");
    expect(r.save).toHaveBeenLastCalledWith("owner", "reply", expect.stringContaining("MODEL_RESPONSE_INCOMPLETE"),
      "failed", "MODEL_RESPONSE_INCOMPLETE", expect.objectContaining({ validation: [expect.objectContaining({ phase: "json" })] }));
    expect(mock.create).toHaveBeenCalledOnce();
  });
  it("preserves failure classification and diagnostics; never saves a task", async () => {
    const validation = planValidation("json");
    const r = { claim: vi.fn(async () => true), messages: vi.fn(async () => ({ messages: [] })),
      save: vi.fn() };
    const backend = { saveHint: vi.fn(), reviewSecretary: vi.fn() };
    const provider = { available: () => true, generate: async function* () { throw new PlanValidationError(validation); } };
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    await (new ChatService(r as any, provider, {} as any, backend) as any).run(
      "owner", "conversation", "reply", 1, [], undefined, false, false, undefined, "ru-RU");
    expect(r.save).toHaveBeenLastCalledWith("owner", "reply", expect.stringContaining("Поручение Кате не передано"),
      "failed", "INVALID_CALL_PLAN", expect.objectContaining({ validation: [validation] }));
    expect(backend.saveHint).not.toHaveBeenCalled();
    expect(backend.reviewSecretary).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("[Chat1A] response stopped", expect.objectContaining({ messageId: "reply", validation }));
  });
  it("persists safe diagnostics alongside usage for later investigation", async () => {
    const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rowCount: 1, rows: [] }));
    const validation = planValidation("json");
    await new ChatRepository({ query } as any).save("owner", "reply", "Error", "failed", "INVALID_CALL_PLAN",
      { usage: { input_tokens: 10 }, validation: [validation] });
    expect(JSON.parse(query.mock.calls[0][1][7] as string)).toEqual({ input_tokens: 10, validation: [validation] });
  });
  it("also explains a transport failure during correction, preserving its actual code", async () => {
    const validation = planValidation("json");
    const r = { claim: vi.fn(async () => true), messages: vi.fn(async () => ({ messages: [] })), save: vi.fn() };
    const provider = { available: () => true, generate: async function* () {
      yield { validation }; throw Error("private network body");
    } };
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    await (new ChatService(r as any, provider) as any).run(
      "owner", "conversation", "reply", 1, [], undefined, false, false, undefined, "ru");
    expect(r.save).toHaveBeenLastCalledWith("owner", "reply", expect.stringContaining("MODEL_REQUEST_FAILED"),
      "failed", "MODEL_REQUEST_FAILED", expect.objectContaining({ validation: [validation] }));
    expect(JSON.stringify(log.mock.calls)).not.toContain("private network body");
  });
  it.each(["en", "ru", "es", "kk", "uk"])("has non-empty localized failure text for %s", lang => {
    expect(planFailureText(lang, planValidation("json"))).toContain("INVALID_CALL_PLAN");
  });
});
