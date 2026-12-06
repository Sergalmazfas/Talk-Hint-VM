import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ mode: "normal", sent: [] as any[] }));
vi.mock("ws", () => ({ default: class extends EventEmitter {
  static OPEN = 1; readyState = 1;
  constructor() { super(); queueMicrotask(() => this.emit("open")); }
  send(raw: string) {
    const e = JSON.parse(raw); state.sent.push(e);
    const reply = (x: any) => queueMicrotask(() => this.emit("message", Buffer.from(JSON.stringify(x))));
    if (e.type === "session.update") reply({ type: "session.updated", session: {
      model: state.mode === "wrongModel" ? "other" : "gpt-realtime-2.1", output_modalities: ["text"],
      reasoning: { effort: "minimal" } } });
    if (e.type === "response.create") {
      reply({ type: "response.created", response: { id: "response-1" } });
      if (state.mode === "wait") return;
      reply({ type: "response.output_text.delta", response_id: "old-response", delta: "WRONG" });
      reply({ type: "response.output_text.delta", response_id: "response-1", delta: "OK" });
      reply({ type: "response.done", response: { id: "response-1", status: "completed",
        usage: state.mode === "noUsage" ? undefined : { input_tokens: 10, output_tokens: 2 } } });
    }
    if (e.type === "response.cancel") reply({ type: "response.done", response: {
      id: "response-1", status: "cancelled", usage: { input_tokens: 10, output_tokens: 2 } } });
  }
  close() { this.readyState = 3; this.emit("close"); }
  terminate() { this.close(); }
} }));
import { realtimeBrain, terraBrain, brainFor } from "./brains";
afterEach(() => { state.mode = "normal"; state.sent.length = 0; vi.unstubAllGlobals(); });
it("Realtime uses only text, real response IDs and real usage; never sends audio", async () => {
  const delta = vi.fn(), c = new AbortController();
  const result = await realtimeBrain({ system: "common", text: "guest", signal: c.signal, delta });
  expect(result.raw).toBe("OK"); expect(result.completed).toBe(true);
  expect(result.charge).toMatchObject({ microUsd: 88, estimated: false });
  expect(state.sent.find(e => e.type === "response.create").response.input[0].content[0])
    .toEqual({ type: "input_text", text: "guest" });
  expect(state.sent.some(e => /audio/.test(e.type))).toBe(false);
});
it("Realtime rejects wrong model echo without a paid response", async () => {
  state.mode = "wrongModel";
  const result = await realtimeBrain({ system: "", text: "", signal: new AbortController().signal, delta: vi.fn() });
  expect(result.charge).toMatchObject({ microUsd: 0, estimated: false });
  expect(state.sent.some(e => e.type === "response.create")).toBe(false);
});
it("missing Realtime usage is an observed prompt/delta estimate, not $0.30", async () => {
  state.mode = "noUsage";
  const result = await realtimeBrain({ system: "common", text: "guest", signal: new AbortController().signal, delta: vi.fn() });
  expect(result.charge).toMatchObject({ estimated: true, bounded: true, evidenceRank: 10 });
  expect(result.charge.microUsd).toBeLessThan(1000);
});
it("a warm handshake creates NO paid response or audio before the reserved request", async () => {
  const b = brainFor("liveHint"); b.prepare!();
  for (let i = 0; i < 6; i++) await Promise.resolve();
  expect(state.sent.some(e => e.type === "response.create")).toBe(false);
  const result = await b({ system: "same", text: "guest", signal: new AbortController().signal, delta: vi.fn() });
  expect(result.raw).toBe("OK");
  expect(state.sent.filter(e => e.type === "response.create")).toHaveLength(1);
  b.close!();
});
it("Realtime cancellation asks provider to stop and retains cancelled usage", async () => {
  state.mode = "wait"; const c = new AbortController();
  const result = realtimeBrain({ system: "", text: "", signal: c.signal, delta: vi.fn() });
  for (let i = 0; i < 12; i++) await Promise.resolve();
  c.abort();
  expect((await result).charge).toMatchObject({ cancelled: true, microUsd: 88, estimated: false });
  expect(state.sent.some(e => e.type === "response.cancel")).toBe(true);
});
it("Terra streams content and charges actual usage including cancellation-independent input", async () => {
  const fetchMock = vi.fn(async () => new Response([
    'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}',
    "data: [DONE]", "",
  ].join("\n")));
  vi.stubGlobal("fetch", fetchMock);
  const result = await terraBrain({ system: "common", text: "guest", signal: new AbortController().signal, delta: vi.fn() });
  expect(result).toMatchObject({ raw: "OK", completed: true, charge: { microUsd: 44, estimated: false } });
  const body = JSON.parse((fetchMock.mock.calls[0] as any)[1].body);
  expect(body.model).toBe("gpt-5.6-terra"); expect(body.stream).toBe(true);
  expect(body.reasoning_effort).toBe("none");
});
