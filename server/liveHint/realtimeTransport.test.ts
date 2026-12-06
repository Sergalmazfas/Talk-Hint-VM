import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { afterEach, expect, it, vi } from "vitest";
import { RealtimeHintTransport } from "./realtimeTransport";

class Peer extends EventEmitter {
  readyState: number = WebSocket.OPEN; bufferedAmount = 0;
  sent: any[] = [];
  send(value: string) { this.sent.push(JSON.parse(value)); }
  close() { this.readyState = WebSocket.CLOSED; queueMicrotask(() => this.emit("close", 1000)); }
  terminate() { this.close(); }
  message(e: any) { this.emit("message", Buffer.from(JSON.stringify(e))); }
}
function rig() {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
  const peer = new Peer(), events: any[] = [], trace = vi.fn();
  const t = new RealtimeHintTransport("one common prompt", e => events.push(e), trace, () => peer as any);
  const started = t.connect(); peer.emit("open");
  return { peer, t, events, started, trace };
}
const echo = { type: "session.updated", session: { model: "gpt-realtime-2.1",
  output_modalities: ["text"], audio: { input: { format: { type: "audio/pcmu" }, turn_detection: null } } } };
afterEach(() => vi.unstubAllEnvs());
it("real text-only configuration and explicit manual turn-end, one response only", async () => {
  const r = rig(); r.peer.message(echo); await r.started;
  expect(r.peer.sent[0].session).toMatchObject({ model: "gpt-realtime-2.1", output_modalities: ["text"],
    instructions: "one common prompt", tools: [], audio: { input: { turn_detection: null } } });
  r.t.send({ type: "session.input_audio.append", audio: "AAAA" });
  r.t.finishInput(); r.t.finishInput();
  r.t.send({ type: "session.input_audio.append", audio: "////" });
  expect(r.peer.sent.map(e => e.type)).toEqual(["session.update", "input_audio_buffer.append", "input_audio_buffer.commit", "response.create"]);
  await r.t.close();
});
it("correlates real response IDs; ignores a foreign text delta", async () => {
  const r = rig(); r.peer.message(echo); await r.started;
  r.peer.message({ type: "response.created", response: { id: "current" } });
  r.peer.message({ type: "response.output_text.delta", response_id: "old", delta: "wrong" });
  r.peer.message({ type: "response.output_text.delta", response_id: "current", delta: '{"options":[' });
  expect(r.events.filter(e => e.type === "response.output_text.delta")).toHaveLength(1);
  await r.t.close();
});
it("preserves known per-response usage without claiming provider session receipt", async () => {
  const r = rig(); r.peer.message(echo); await r.started;
  r.peer.message({ type: "response.done", response: { status: "completed", usage: { total_tokens: 20 } } });
  await r.t.close();
  expect(r.events.find(e => e.type === "session.closed")).toMatchObject({ synthetic: true,
    usage: { scope: "response_usage_not_session_invoice", responses: [{ total_tokens: 20 }] } });
});
it("never interprets unexpected model audio as a card", async () => {
  const r = rig(); r.peer.message(echo); await r.started;
  r.peer.message({ type: "response.output_audio.delta", delta: "AAAA" });
  expect(r.events.at(-1)).toEqual({ type: "error", code: "REALTIME_UNEXPECTED_AUDIO" });
  await r.t.close();
});
it("rejects audio-mode echo and does not send any input", async () => {
  const r = rig();
  const expected = expect(r.started).rejects.toThrow("CONFIGURATION_MISMATCH");
  r.peer.message({ ...echo, session: { ...echo.session, output_modalities: ["audio"] } });
  await expected;
  expect(r.peer.sent.map(e => e.type)).toEqual(["session.update"]);
  await r.t.close();
});
it("production marker cannot open the socket even with development NODE_ENV", async () => {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "1");
  const factory = vi.fn();
  await expect(new RealtimeHintTransport("test", () => {}, undefined, factory).connect()).rejects.toThrow("DEV_ONLY");
  expect(factory).not.toHaveBeenCalled();
});
