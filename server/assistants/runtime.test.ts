import { describe, it, expect, vi, afterEach } from "vitest";
const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mock.create }; } }));
import { AssistantsRuntime } from "./runtime";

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
  vi.spyOn(runtime.store, "claim").mockResolvedValue(true);
  vi.spyOn(runtime.store, "get").mockResolvedValue({ ...task, state: "running" } as any);
  vi.spyOn(runtime.store, "finish").mockResolvedValue(true);
  vi.spyOn(runtime.store, "meter").mockReturnValue({ reserve: vi.fn(async () => "r"), settle: vi.fn(async () => {}) });
  return { runtime, provider, repo, task };
}
describe("dispatcher and common Katya helper", () => {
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
  it("production cannot start a dispatcher or mutate storage", async () => {
    const f = setup(); vi.stubEnv("REPLIT_DEPLOYMENT", "1");
    await expect(f.runtime.dispatch("u", "c", "s", "r", { context: () => "x", thinking() {} })).rejects.toThrow("ASSISTANTS_DEV_ONLY");
    expect(f.runtime.store.accept).not.toHaveBeenCalled();
  });
  it("a model error fails the case, not the voice, and never retries", async () => {
    const f = setup(); mock.create.mockRejectedValue(Error("synthetic error"));
    await f.runtime.dispatch("u", "c", "s", "r", { context: () => "x", thinking() {} }); await drain();
    expect(f.runtime.store.finish).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("не запускался"), undefined, true);
    expect(f.provider.generate).not.toHaveBeenCalled();
  });
});
