import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mock.create }; } }));
import { ResponsesChatProvider } from "./provider";
import { shortTaskCases } from "./taskIntake.fixtures";
import { planHash } from "../callPlans/store";

function round(name: string, args: unknown) {
  const item = { type: "function_call", name, call_id: "synthetic_call", arguments: JSON.stringify(args) };
  return { withResponse: async () => ({ data: (async function* () {
    yield { type: "response.output_item.done", item };
    yield { type: "response.completed", response: { output: [item], usage: { input_tokens: 100, output_tokens: 10 } } };
  })() }) };
}
beforeEach(() => { vi.stubEnv("OPENAI_API_KEY", "fixture-key"); vi.stubEnv("CHAT_CONCISE_TASK_INTAKE_ENABLED", "true"); });
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
const history = (text: string) => [{ id: "u", userId: "ownerA", conversationId: "convA", role: "user",
  text, status: "complete", sequence: 1, clientRequestId: "r", attachmentIds: [], createdAt: new Date().toISOString() }];
async function run(p: ResponsesChatProvider, text: string, language = "ru") {
  const out: any[] = [];
  for await (const e of p.generate(history(text), [], new AbortController().signal, undefined, undefined, false, { language })) out.push(e);
  return out;
}
describe("New task gate through actual chat provider, network mocked", () => {
  it.each(shortTaskCases)("proposes $id without calling or rewriting the approved opening", async c => {
    mock.create.mockReturnValue(round("propose_call_plan", c.plan));
    const out = await run(new ResponsesChatProvider({ available: () => false, search: vi.fn() }), c.user);
    const action = out.find(x => x.action)?.action;
    expect(action?.status).toBe("proposed");
    expect(action?.plan.sayAsk[0]).toBe(c.plan.secretaryOpening!.firstPhrase);
    expect(action?.planHash).toBe(planHash(action.plan));
    expect(action?.result).toBeUndefined();
    expect(mock.create).toHaveBeenCalledOnce();
  });
  it.each(["ru", "en", "es"])("returns one relevant date question in %s, not a card or a model retry", async lang => {
    const c = structuredClone(shortTaskCases[0]); c.plan.taskFrame!.visit.dates = [];
    mock.create.mockReturnValue(round("propose_call_plan", c.plan));
    const out = await run(new ResponsesChatProvider({ available: () => false, search: vi.fn() }), c.user, lang);
    expect(out.some(x => x.action)).toBe(false);
    expect(out.some(x => x.complete)).toBe(true);
    expect(out.filter(x => x.text).map(x => x.text).join(" ")).toMatch(/день|day|día/);
    expect(mock.create).toHaveBeenCalledOnce();
  });
  it("reuses same owner's Maps evidence across turns; warns before card and never verifies inventory", async () => {
    const c = shortTaskCases[0];
    const search = vi.fn(async () => ({ source: "Google Maps", fetchedAt: new Date().toISOString(),
      places: [{ phone: c.plan.targetPhone, hours: ["Monday: 6 AM – 10 PM"],
        periods: [{ open: { day: 1, hour: 6 }, close: { day: 1, hour: 22 } }] }] }));
    const provider = new ResponsesChatProvider({ available: () => true, search });
    mock.create.mockReturnValueOnce(round("search_places", { query: "Fictional shop", city: "Vinita" }))
      .mockReturnValueOnce(round("propose_call_plan", c.plan)).mockReturnValueOnce(round("propose_call_plan", c.plan));
    const first = await run(provider, c.user);
    expect(first.findIndex(e => e.text?.includes("Maps"))).toBeLessThan(first.findIndex(e => e.action));
    const again = await run(provider, c.user);
    expect(again.some(e => e.text?.includes("04:00"))).toBe(true);
    expect(search).toHaveBeenCalledOnce();
    expect(mock.create.mock.calls.at(-1)![0].input.some((i: any) => i.content?.includes?.("Previously fetched Maps DATA"))).toBe(true);
    expect(again.find(e => e.action).action.plan.unknowns).toContain("Whether the case is there.");
  });
  it("rollback preserves old Secretary preparation without requiring taskFrame", async () => {
    vi.stubEnv("CHAT_CONCISE_TASK_INTAKE_ENABLED", "false");
    const c = structuredClone(shortTaskCases[0]); delete c.plan.taskFrame;
    mock.create.mockReturnValue(round("propose_call_plan", c.plan));
    const out = await run(new ResponsesChatProvider({ available: () => false, search: vi.fn() }), c.user);
    expect(out.some(e => e.action)).toBe(true);
    expect(mock.create.mock.calls[0][0].instructions).toContain("SHARED PRE-CALL INTAKE STANDARD");
  });
  it("repairs a compound question once without widening the owner's frame", async () => {
    const c = shortTaskCases[0], bad = structuredClone(c.plan);
    bad.sayAsk = [bad.sayAsk[0], "Where should he go and who should he ask for?"];
    mock.create.mockReturnValueOnce(round("propose_call_plan", bad)).mockReturnValueOnce(round("propose_call_plan", c.plan));
    const out = await run(new ResponsesChatProvider({ available: () => false, search: vi.fn() }), c.user);
    expect(mock.create).toHaveBeenCalledTimes(2);
    expect(out.find(e => e.action)?.action.plan.sayAsk).toEqual(c.plan.sayAsk);
    expect(out.find(e => e.action)?.action.plan.taskFrame).toEqual(c.plan.taskFrame);
    expect(mock.create.mock.calls[1][0].input.at(-1).output).toContain("ONE-question");
  });
  it("repairs overlong sayAsk, not the exact opening or silent owner limits", async () => {
    const c = shortTaskCases[0], bad = structuredClone(c.plan);
    bad.sayAsk[1] = "Please check whether he can come and collect the case early tomorrow morning.";
    mock.create.mockReturnValueOnce(round("propose_call_plan", bad)).mockReturnValueOnce(round("propose_call_plan", c.plan));
    const out = await run(new ResponsesChatProvider({ available: () => false, search: vi.fn() }), c.user);
    expect(mock.create).toHaveBeenCalledTimes(2);
    expect(out.find(e => e.action)?.action.plan.secretaryOpening).toEqual(c.plan.secretaryOpening);
    expect(out.find(e => e.action)?.action.plan.taskFrame).toEqual(c.plan.taskFrame);
    expect(mock.create.mock.calls[1][0].input.at(-1).output).toContain("SILENT");
  });
  it("applies the length check to answers-on-request too", async () => {
    const c = shortTaskCases[0], bad = structuredClone(c.plan);
    bad.expectedQuestions[0].answer = "The owner can wait here at the restaurant for several hours in the morning.";
    mock.create.mockReturnValueOnce(round("propose_call_plan", bad)).mockReturnValueOnce(round("propose_call_plan", c.plan));
    const out = await run(new ResponsesChatProvider({ available: () => false, search: vi.fn() }), c.user);
    expect(mock.create).toHaveBeenCalledTimes(2);
    expect(out.find(e => e.action)?.action.plan.expectedQuestions).toEqual(c.plan.expectedQuestions);
  });
});
