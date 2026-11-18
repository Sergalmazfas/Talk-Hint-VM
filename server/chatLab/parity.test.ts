import { afterEach, beforeEach, expect, it, vi } from "vitest";
const wire = vi.hoisted(() => ({ body: null as any }));
vi.mock("openai", () => ({ default: class {
  responses = { create(body: any) { wire.body = body; return { withResponse: async () => ({
    request_id: "req_synthetic", data: (async function* () {
      yield { type: "response.output_text.delta", delta: "Synthetic answer" };
      yield { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 }, output: [] } };
    })(),
  }) }; } };
} }));
import { ResponsesChatProvider } from "../chat/provider";
import { initialContract } from "./snapshots";
beforeEach(() => {
  vi.stubEnv("OPENAI_API_KEY", "synthetic");
  for (const f of ["CHAT_READABLE_ANSWERS_ENABLED", "CHAT_TABLES_ENABLED", "CHAT_MEMORY_WRITES_ENABLED", "CHAT_DOCUMENT_RECOGNITION_ENABLED"])
    vi.stubEnv(f, "true");
});
afterEach(() => vi.unstubAllEnvs());
for (const track of ["text", "agata-text"] as const) it(`baseline matches the exact initial production request: ${track}`, async () => {
  const provider = new ResponsesChatProvider({ available: () => true, search: vi.fn() } as any);
  const history = [{ role: "user", text: "Synthetic", status: "complete" }] as any;
  const context = { language: "ru", personalHistory: { read: vi.fn() }, tableTools: true, documentTools: true } as any;
  const meter = track === "agata-text" ? { reserve: async () => ({}), settle: async () => {} } : undefined;
  for await (const _event of provider.generate(history, [], new AbortController().signal, undefined, undefined,
    track === "agata-text", context, meter as any)) { /* consume the mocked stream */ }
  const captured = initialContract(track, "ru");
  expect(captured.instructions).toBe(wire.body.instructions);
  expect(captured.tools).toEqual(wire.body.tools);
  expect(wire.body.model).toBe("gpt-6-sol");
  expect(wire.body.max_output_tokens).toBe(6000);
});
it("baseline honors disabled production capability flags instead of inventing tools", async () => {
  for (const f of ["CHAT_READABLE_ANSWERS_ENABLED", "CHAT_TABLES_ENABLED", "CHAT_MEMORY_WRITES_ENABLED", "CHAT_DOCUMENT_RECOGNITION_ENABLED"])
    vi.stubEnv(f, "false");
  const provider = new ResponsesChatProvider({ available: () => true, search: vi.fn() } as any);
  for await (const _event of provider.generate([{ role: "user", text: "Synthetic", status: "complete" }] as any, [],
    new AbortController().signal, undefined, undefined, false, {
      language: "ru", personalHistory: { read: vi.fn() }, tableTools: false, documentTools: true,
    } as any)) {}
  expect(initialContract("text").tools).toEqual(wire.body.tools);
  expect(initialContract("text").instructions).toBe(wire.body.instructions);
});
