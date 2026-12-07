import { describe, it, expect, vi, afterEach } from "vitest";
const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mock.create }; } }));
import { AssistantsRuntime, hintPreparationEvidence } from "./runtime";

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const drain = async () => { for (let n = 0; n < 100; n++) await Promise.resolve(); };
function setup(operation = "dispatch_case") {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
  mock.create.mockResolvedValue({ output_text: JSON.stringify({ operation, assistant: "katya_card" }), usage: { input_tokens: 1, output_tokens: 1 } });
  const provider = { generate: vi.fn(async function* () { yield { text: "Какой номер телефона?" }; }) };
  const repo = { messages: vi.fn(async () => ({ messages: [] })), personalHistory: vi.fn(() => ({ read: vi.fn() })) };
  const runtime = new AssistantsRuntime({} as any, repo as any, provider as any);
  const task = { id: "case", user: "u", conversation: "c", session: "s", request: "request", text: "prepare", generation: 1, questionsAsked: 2 };
  vi.spyOn(runtime.store, "accept").mockResolvedValue(task as any);
  vi.spyOn(runtime.store, "authorized").mockResolvedValue(true);
  vi.spyOn(runtime.store, "assign").mockImplementation(async (t, a) => { t.assistant = a; });
  vi.spyOn(runtime.store, "claim").mockResolvedValue(true);
  vi.spyOn(runtime.store, "get").mockResolvedValue({ ...task, state: "running" } as any);
  vi.spyOn(runtime.store, "finish").mockResolvedValue(true);
  vi.spyOn(runtime.store, "meter").mockReturnValue({ reserve: vi.fn(async () => "r"), settle: vi.fn(async () => {}) });
  return { runtime, provider, repo, task };
}
describe("dispatcher and common Katya helper", () => {
  it("routes public web research without Katya, Gmail or memory capabilities", async () => {
    const f = setup();
    mock.create.mockResolvedValue({ output_text: JSON.stringify({ operation: "dispatch_case", assistant: "web" }),
      usage: { input_tokens: 1, output_tokens: 1 } });
    vi.spyOn(f.runtime.store, "extendTableLease").mockResolvedValue();
    (f.runtime as any).web = { run: vi.fn(async () => ({ text: "Sources linked", question: false })) };
    await f.runtime.dispatch("u", "c", "s", "r", { context: () => "price reviews", thinking() {} }); await drain();
    expect(f.provider.generate).not.toHaveBeenCalled();
    expect(f.runtime.store.finish).toHaveBeenCalledWith(expect.anything(), "Sources linked", undefined, false, true);
  });
  it("routes memory to proposal-only helper and attaches its Save card, not Katya", async () => {
    const f = setup(), memoryAction = { id: "p", status: "proposed" };
    mock.create.mockResolvedValue({ output_text: JSON.stringify({ operation: "dispatch_case", assistant: "memory" }),
      usage: { input_tokens: 1, output_tokens: 1 } });
    (f.runtime as any).memory = { run: vi.fn(async () => ({ text: "Save only", memoryAction })) };
    await f.runtime.dispatch("u", "c", "s", "r", { context: () => "remember", thinking() {} }); await drain();
    expect(f.provider.generate).not.toHaveBeenCalled();
    expect(f.runtime.store.finish).toHaveBeenCalledWith(expect.anything(), "Save only", undefined, false, true, memoryAction);
  });
  it("refreshes same-session owner fragments after classification, excluding other voice sessions", async () => {
    const f = setup(), first: any = { id: "a", role: "user", text: "remember unit", sequence: 1 };
    const last: any = { id: "b", role: "user", text: "802", sequence: 3, voiceSource: { sessionId: "s" } };
    f.repo.messages.mockResolvedValueOnce({ messages: [first] } as any).mockResolvedValue({ messages: [first, last,
      { ...last, id: "other", text: "999", voiceSource: { sessionId: "other" } }] } as any);
    mock.create.mockResolvedValue({ output_text: JSON.stringify({ operation: "dispatch_case", assistant: "memory" }),
      usage: { input_tokens: 1, output_tokens: 1 } });
    const run = vi.fn(async (..._args: any[]) => ({ text: "card", question: false }));
    (f.runtime as any).memory = { run };
    await f.runtime.dispatch("u", "c", "s", "r", { context: () => "remember", thinking() {} }); await drain();
    expect(run.mock.calls[0][0].text).toContain("802");
    expect(run.mock.calls[0][0].text).not.toContain("999");
  });
  it("routes trip math to maps and its own fee meter, without Katya or text-chat execution", async () => {
    const f = setup(), run = vi.fn(async (_task: any, _meter: any, charge: any) => {
      await charge("case:1:1", 5000, "attempt"); return { text: "Road miles computed", question: false };
    });
    mock.create.mockResolvedValue({ output_text: JSON.stringify({ operation: "dispatch_case", assistant: "maps" }),
      usage: { input_tokens: 1, output_tokens: 1 } });
    vi.spyOn(f.runtime.store, "extendTableLease").mockResolvedValue();
    const fee = vi.spyOn(f.runtime.store, "mapsCharge").mockResolvedValue();
    (f.runtime as any).maps = { run };
    await f.runtime.dispatch("u", "c", "s", "r", { context: () => "road miles", thinking() {} }); await drain();
    expect(run).toHaveBeenCalled(); expect(fee).toHaveBeenCalled();
    expect(f.provider.generate).not.toHaveBeenCalled();
    expect(f.runtime.store.finish).toHaveBeenCalledWith(expect.anything(), "Road miles computed", undefined, false, true);
  });
  it("runs the read-only documents helper, not the Katya/text provider, and returns the common ready signal", async () => {
    const f = setup(), run = vi.fn(async () => ({ text: "Pickup 0008172", question: false }));
    mock.create.mockResolvedValue({ output_text: JSON.stringify({ operation: "dispatch_case", assistant: "documents" }),
      usage: { input_tokens: 1, output_tokens: 1 } });
    vi.spyOn(f.runtime.store, "extendTableLease").mockResolvedValue();
    (f.runtime as any).documents = { run };
    await f.runtime.dispatch("u", "c", "s", "r", { context: () => "read confirmation", thinking() {} }); await drain();
    expect(run).toHaveBeenCalled(); expect(f.provider.generate).not.toHaveBeenCalled();
    expect(f.runtime.store.finish).toHaveBeenCalledWith(expect.anything(), "Pickup 0008172", undefined, false, true);
  });
  it.each(["case_status", "cancel_case"])("%s for Hint never targets a newer unrelated Katya case", async operation => {
    const f = setup(operation);
    mock.create.mockResolvedValue({ output_text: JSON.stringify({ operation, assistant: "hint_prep" }),
      usage: { input_tokens: 1, output_tokens: 1 } });
    f.repo.messages.mockResolvedValue({ messages: [
      { id: "hint", role: "assistant", clientRequestId: "assistant-case:h" },
      { id: "katya", role: "assistant", clientRequestId: "assistant-case:k" },
    ] } as any);
    vi.mocked(f.runtime.store.get).mockImplementation(async (_u, _c, id) => id === "case"
      ? { ...f.task, state: "running" } as any
      : { ...f.task, id, state: "ready", assistant: id === "hint" ? "hint_prep" : "katya_card" } as any);
    vi.spyOn(f.runtime.store, "cancel").mockResolvedValue();
    await f.runtime.dispatch("u", "c", "s", "r", { context: () => "Hint status", thinking() {} }); await drain();
    if (operation === "cancel_case") expect(f.runtime.store.cancel).toHaveBeenCalledWith(expect.objectContaining({ id: "hint" }));
    else expect(f.runtime.store.finish).toHaveBeenCalledWith(expect.anything(), "Состояние дела: ready.", undefined, false, true);
    expect(f.provider.generate).not.toHaveBeenCalled();
  });
  it("reads the tail page of a relevant Katya call instead of losing its address", async () => {
    const read = vi.fn(async (name: string, args: any) => {
      if (name === "read_user_profile") return { truck: "TR-204" };
      if (name === "search_personal_history") return { matches: args.kind === "secretary_task"
        ? [{ source: { kind: "secretary_task", id: "task" } }] : [] };
      return args.offset === 0 ? { text: "Long transcript start", nextOffset: 4000 }
        : { text: "Agreed address: 1818 Park; $75 cash.", nextOffset: null };
    });
    const evidence = await hintPreparationEvidence({ read }, "BayFox", new AbortController().signal);
    expect(JSON.stringify(evidence)).toContain("1818 Park");
    expect(read).toHaveBeenCalledWith("read_personal_history",
      { kind: "secretary_task", id: "task", offset: 4000 }, expect.any(AbortSignal));
  });
  it("hint_prep reads profile and complete Katya/chat records, passes evidence to the same safe provider", async () => {
    const f = setup();
    mock.create.mockResolvedValue({ output_text: JSON.stringify({ operation: "dispatch_case", assistant: "hint_prep", historyQuery: "BayFox" }),
      usage: { input_tokens: 1, output_tokens: 1 } });
    const read = vi.fn(async (name: string, args: any) => name === "read_user_profile" ? { truck: "TR-204" }
      : name === "search_personal_history" ? { matches: [{ source: { kind: args.kind, id: "source-id" } }] }
        : { summary: "BayFox: $75 Friday 10:30 cash, 1818 Park", phone: "+12025550147" });
    f.repo.personalHistory.mockReturnValue({ read } as any);
    await f.runtime.dispatch("u", "c", "s", "r", { context: () => "prepare Hint", thinking() {} }); await drain();
    expect(read.mock.calls.filter(c => c[0] === "read_personal_history")).toHaveLength(2);
    expect(JSON.stringify(f.provider.generate.mock.calls[0][0])).toContain("TR-204");
    expect(JSON.stringify(f.provider.generate.mock.calls[0][0])).toContain("$75");
    expect(f.provider.generate.mock.calls[0][6]).toMatchObject({ assistantExecutor: "hint", assistantCardOnly: true });
  });
  it("a resumed question carries the selected helper to the dispatcher instead of defaulting back to Katya", async () => {
    const f = setup();
    (f.task as any).assistant = "hint_prep"; f.task.generation = 2;
    vi.mocked(f.runtime.store.get).mockResolvedValue({ ...f.task, state: "running" } as any);
    await f.runtime.dispatch("u", "c", "s", "r", { context: () => "Вот номер", thinking() {} }); await drain();
    expect(mock.create.mock.calls.at(-1)?.[0].instructions).toContain("Current unfinished assistant: hint_prep");
  });
  it("returns a stable case id while the helper is still pending", async () => {
    const f = setup(); let resume!: () => void;
    f.provider.generate.mockImplementation(async function* () {
      await new Promise<void>(r => { resume = r; }); yield { text: "Готово" };
    });
    const voice = { context: () => "prepare", thinking: vi.fn() };
    expect(await f.runtime.dispatch("u", "c", "s", "request", voice)).toBe("case");
    expect(voice.thinking).toHaveBeenCalledOnce();
    await drain();
    expect(f.runtime.store.finish).not.toHaveBeenCalled();
    resume(); await drain();
    expect(f.runtime.store.finish).toHaveBeenCalledOnce();
  });
  it("uses only the restricted shared preparer and carries the persistent question count", async () => {
    const f = setup();
    await f.runtime.dispatch("u", "c", "s", "request", { context: () => "prepare", thinking() {} }); await drain();
    expect(f.provider.generate.mock.calls[0][6]).toMatchObject({ assistantCardOnly: true, assistantQuestionsAsked: 2 });
    expect(f.runtime.store.finish).toHaveBeenCalledWith(expect.anything(), "Какой номер телефона?", undefined);
  });
  it("replay never regenerates if the durable claim was already taken", async () => {
    const f = setup(); vi.mocked(f.runtime.store.claim).mockResolvedValue(false);
    await f.runtime.dispatch("u", "c", "s", "request", { context: () => "prepare", thinking() {} }); await drain();
    expect(f.provider.generate).not.toHaveBeenCalled();
  });
  it("an authorized HintFox owner works in production without a pilot flag or NODE_ENV", async () => {
    const f = setup(); vi.stubEnv("REPLIT_DEPLOYMENT", "1"); vi.stubEnv("NODE_ENV", "");
    expect(await f.runtime.dispatch("u", "c", "s", "r", { context: () => "x", thinking() {} })).toBe("case");
    await drain(); expect(f.runtime.store.finish).toHaveBeenCalledOnce();
  });
  it("a nonowner cannot accept or run any task", async () => {
    const f = setup(); vi.mocked(f.runtime.store.authorized).mockResolvedValue(false);
    await expect(f.runtime.dispatch("u", "c", "s", "r", { context: () => "x", thinking() {} })).rejects.toThrow("ASSISTANTS_OWNER_ONLY");
    expect(f.runtime.store.accept).not.toHaveBeenCalled();
  });
  it("a model error fails the case, not the voice, and never retries", async () => {
    const f = setup(); mock.create.mockRejectedValue(Error("synthetic error"));
    await f.runtime.dispatch("u", "c", "s", "r", { context: () => "x", thinking() {} }); await drain();
    expect(f.runtime.store.finish).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("не запускался"), undefined, true);
    expect(f.provider.generate).not.toHaveBeenCalled();
  });
});
