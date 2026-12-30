import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { RetellEngineRegistry } from "./retellEngine";
import { bareGreeting, openingCutOff } from "../secretary/greeting";
import { openingAgreed } from "../assistants/front";

class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0; sent: any[] = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.emit("close"); }
  frame(frame: object) { this.emit("message", Buffer.from(JSON.stringify(frame)), false); }
}
const phrase = "Hi, what time do you close today?";
const registries: RetellEngineRegistry[] = [];
function call() {
  vi.useFakeTimers();
  const registry = new RetellEngineRegistry(async function* () { throw Error("No model in this test"); },
    { phone: true, phoneProfile: () => "C" });
  registries.push(registry);
  const r = registry.reserve("owner", "Ask about closing time", "opening-test");
  registry.registered("opening-test", "CA_opening");
  const ws = new Socket();
  registry.attach(ws as any, `/retell-phone-engine/${r.ticket}/CA_opening`);
  Object.defineProperty((registry as any).entries.get("opening-test").engine, "openingPhrase", { get: () => phrase });
  ws.frame({ interaction_type: "call_details", call: { call_id: "CA_opening", call_type: "phone_call" } });
  const said = () => ws.sent.filter(f => f.response_type === "agent_interrupt").map(f => f.content);
  const hear = (content: string) => ws.frame({ interaction_type: "update_only", turntaking: "user_turn",
    transcript: [{ role: "user", content }] });
  return { ws, said, hear };
}
afterEach(() => { registries.splice(0).forEach(r => r.dispose()); vi.useRealTimers(); });

it("says the approved opening when the caller's turn is never ended, only once", async () => {
  const { ws, said, hear } = call();
  hear("Алло");
  await vi.advanceTimersByTimeAsync(1400);
  expect(said()).toEqual([]);
  await vi.advanceTimersByTimeAsync(200);
  expect(said()).toEqual([phrase]);
  ws.frame({ interaction_type: "response_required", response_id: 1, transcript: [{ role: "user", content: "Алло?" }] });
  await vi.advanceTimersByTimeAsync(1000);
  expect(said()).toEqual([phrase]);
  expect(ws.sent.find(f => f.response_id === 1)?.content).toBe("");
});
it("does not speak over a recording", async () => {
  const { said, hear } = call();
  hear("Hello, thank you for calling.");
  await vi.advanceTimersByTimeAsync(5000);
  expect(said()).toEqual([]);
});
it("recognizes only bare pickups and cut-off openings", () => {
  for (const t of ["Алло", "Hello?", "CDEK, hello", "Yes"]) expect(bareGreeting(t)).toBe(true);
  for (const t of ["Thank you", "Hi, who is this?", "For English press one", "Hello, how can I help you today"])
    expect(bareGreeting(t)).toBe(false);
  const turns = (agent: string, user: string) => [{ role: "agent" as const, content: agent }, { role: "user" as const, content: user }];
  expect(openingCutOff(phrase, turns("Hi,", "Hello?"))).toBe(true);
  expect(openingCutOff(phrase, turns(phrase, "Hello?"))).toBe(false);
  expect(openingCutOff(phrase, turns("Hi,", "Who is this?"))).toBe(false);
});
it("a phrase is agreed only when the owner typed it or answered to it", () => {
  const ask = { role: "assistant" as const, text: `Начнём так — «${phrase}»?` };
  expect(openingAgreed(phrase, [{ role: "user", text: "Позвони в CDEK" }])).toBe(false);
  expect(openingAgreed(phrase, [{ role: "user", text: "Позвони" }, ask])).toBe(false);
  expect(openingAgreed(phrase, [ask, { role: "user", text: "Давай" }])).toBe(true);
  expect(openingAgreed(phrase, [{ role: "user", text: `Скажи: ${phrase}` }])).toBe(true);
});
