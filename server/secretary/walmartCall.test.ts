/** Regressions for the owner's Walmart call of 27.12.2026. No network or models. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { SecretaryConversationEngine, type EngineStream, type SpokenTurn } from "./conversationEngine";
import { PhoneOpeningGate } from "./opening";
import { openingDecision } from "./openingDecision";
import { AI_OPERATOR_POLICY, DEPARTMENT_ANSWERED_POLICY, REFUSED_SUMMARY, connectionRefused,
  secretaryCallFacts, secretaryCallFactLines } from "./callRules";
import { dropUnprovenRepeats } from "../aiCrew/secretaryEvidenceRules";
import { RetellEngineRegistry } from "../secretaryLab/retellEngine";
import { secretaryInstruction, type CallPlan } from "../../shared/callPlan";

afterEach(() => vi.useRealTimers());

const phrase = "Hi, I'm calling about console availability. Could you connect me with electronics?";
const plan: CallPlan = {
  goal: "Ask whether a PlayStation is in stock and its price.", ownerFacts: [],
  sayAsk: [phrase, "Is a PlayStation in stock?"], expectedQuestions: [], unknowns: [],
  disclosurePolicy: { allowed: [], forbidden: [] }, language: "en", executor: "secretary",
  targetPhone: "+19185550123", voicemail: "skip",
  secretaryOpening: { firstPhrase: phrase, recipient: "Store", address: null, phoneSource: "Owner" },
};
const operator = "I'm the Walmart AI agent. I can check inventory or help with your order. How can I help you?";
const refusal = "Thanks for calling Walmart. We're currently experiencing unusually high call volume, and " +
  "we're unable to connect you with an associate at the moment. Please try calling again a bit later.";
const question = "Is the PlayStation in stock at this store, and what's the price?";

function engine(reply = question) {
  const requests: any[] = [];
  const stream: EngineStream = async function* (request) {
    requests.push(request);
    if (reply) yield { type: "text", text: reply };
    yield { type: "complete", output: [], tools: [] };
  };
  const e = new SecretaryConversationEngine("owner", secretaryInstruction(plan), stream, true,
    undefined, [], undefined, undefined, "C", true, true);
  const say = async (turns: SpokenTurn[], reminder = false) => {
    const out: string[] = [];
    const end = await e.respond(turns, new AbortController().signal, t => out.push(t), reminder);
    return { out: out.join(""), end };
  };
  return { e, requests, say };
}
const developer = (request: any) => request.input.filter((m: any) => m.role === "developer").map((m: any) => m.content);
const afterHold = (last: string): SpokenTurn[] => [
  { role: "user", content: operator }, { role: "agent", content: question },
  { role: "user", content: "I'm connecting you to our electronics department now." },
  { role: "user", content: last },
];

describe("AI store operator", () => {
  it("is asked the product question instead of the connect-me phrase", async () => {
    const { say, requests } = engine();
    const { out } = await say([{ role: "user", content: operator }]);
    expect(out).toBe(question);
    expect(developer(requests[0])).toContain(AI_OPERATOR_POLICY);
    expect(AI_OPERATOR_POLICY).toContain("Yes, please send it");
  });
  it("still gets the approved phrase verbatim for an ordinary greeting", async () => {
    const { say, requests } = engine();
    expect((await say([{ role: "user", content: "How can I help you?" }])).out).toBe(phrase);
    expect(requests).toHaveLength(0);
  });
});

describe("after transfer or hold", () => {
  it.each(["Electronics, one moment.", "Thank you for calling Walmart electronics.",
    "Walmart electronics, please hold.", "How can I help?"])("answers %s", async greeting => {
    const { say, requests } = engine("Hi, is the PlayStation in stock?");
    expect((await say(afterHold(greeting))).out).toBe("Hi, is the PlayStation in stock?");
    if (greeting !== "How can I help?") expect(developer(requests[0])).toContain(DEPARTMENT_ANSWERED_POLICY);
  });
  it("answers a department that follows an initial hold recording", () => {
    const gate = new PhoneOpeningGate();
    const turns = [{ role: "user" as const, content: "Please hold." }];
    expect(gate.permit(turns)).toBe(false);
    expect(gate.permit([...turns, { role: "user", content: "Electronics, one moment." }])).toBe(true);
  });
  it("treats a department as a recording when it is the very first phrase", () => {
    expect(new PhoneOpeningGate().permit([{ role: "user", content: "Thank you for calling Walmart pharmacy." }])).toBe(false);
  });
  it("drops the AI-operator rule once a person introduces themselves", async () => {
    const { say, requests } = engine("Is it in stock?");
    await say(afterHold("Hi, this is Mike, how can I help?"));
    expect(developer(requests[0])).not.toContain(AI_OPERATOR_POLICY);
  });
  it("keeps the first-phrase filter and keypad menus", () => {
    expect(new PhoneOpeningGate().permit([{ role: "user", content: "Thank you for calling Walmart." }])).toBe(false);
    expect(openingDecision("For electronics, press 1.").action).toBe("listen");
    expect(openingDecision("Please hold while we connect you to electronics.").action).toBe("listen");
    const gate = new PhoneOpeningGate();
    gate.permit([{ role: "user", content: "How can I help you?" }]);
    expect(gate.permit([{ role: "user", content: "For pharmacy, press 2." }])).toBe(false);
  });
});

describe("connection refused", () => {
  it("says goodbye and ends without a model request, logging the phrase", async () => {
    const { say, requests, e } = engine();
    const { out, end } = await say(afterHold(refusal));
    expect(out).toBe("Okay, I understand. Thank you, goodbye.");
    expect(end).toMatchObject({ reason: "follow_up", farewell: out });
    expect(requests).toHaveLength(0);
    expect(e.report.events.find(x => x.type === "department_unavailable")?.phrase).toContain("unable to connect");
  });
  it.each(["We are experiencing high call volume. Please stay on the line.",
    "Our menu changed. If we get disconnected, please call back later.",
    "All associates are busy, please hold and the next available one will help, or call back later."])(
    "does not hang up on: %s", text => expect(connectionRefused(text)).toBe(false));
  it.each(["We're unable to connect you.", "Please call again later.", refusal])(
    "detects: %s", text => expect(connectionRefused(text)).toBe(true));

  it.each(["C-reserve", "streaming-v1"] as const)("sends end_call to Retell (%s)", async version => {
    vi.useFakeTimers();
    class Socket extends EventEmitter {
      readyState = 1; bufferedAmount = 0; sent: any[] = [];
      send(s: string) { this.sent.push(JSON.parse(s)); }
      close() { this.readyState = 3; this.emit("close"); }
      frame(f: object) { this.emit("message", Buffer.from(JSON.stringify(f)), false); }
    }
    const registry = new RetellEngineRegistry(async function* () {
      yield { type: "complete", output: [], tools: [] };
    }, { phone: true, phoneProfile: () => "C", phoneConversationVersion: () => version, onNoHuman: async () => {} });
    const entry = registry.reserve("fixture", "Ask about a console", "task");
    registry.registered("task", "call_x");
    const ws = new Socket(); registry.attach(ws as any, `/retell-phone-engine/${entry.ticket}/call_x`);
    ws.frame({ interaction_type: "call_details", call: { call_id: "call_x", call_type: "phone_call" } });
    ws.frame({ interaction_type: "response_required", response_id: 5,
      transcript: [{ role: "user", content: refusal }] });
    await vi.advanceTimersByTimeAsync(500);
    expect(ws.sent.map(f => f.content ?? "").join("")).toContain("Thank you, goodbye.");
    expect(ws.sent.some(f => f.response_id === 5 && f.end_call)).toBe(true);
    registry.dispose();
  });
});

describe("empty model reply", () => {
  it("never leaves 'Are you still there?' unanswered", async () => {
    const { say, e } = engine("");
    expect((await say(afterHold("Are you still there?"))).out).toBe("Yes, I'm still here.");
    expect(e.report.events.find(x => x.type === "empty_reply_fallback")).toMatchObject({
      phrase: "Are you still there?", emptyReason: "model_completed_without_text" });
  });
  it("answers the silence check too", async () => {
    const { say } = engine("");
    expect((await say(afterHold("Let me check."), true)).out).toBe("I'm still on the line.");
  });
  it("logs phrase, gate decision and reason when staying silent", async () => {
    const { say, e } = engine("");
    await say([{ role: "user", content: "How can I help you?" }]);
    expect((await say(afterHold("Please hold."))).out).toBe("");
    expect(e.report.events.find(x => x.type === "empty_reply")).toMatchObject({
      phrase: "Please hold.", gate: expect.stringContaining("listen:"), emptyReason: "model_completed_without_text" });
  });
  it("logs a gated first phrase too", async () => {
    const { say, e } = engine("");
    await say([{ role: "user", content: "Please hold." }]);
    expect(e.report.events.find(x => x.type === "opening_wait_recording_or_human")).toMatchObject({
      phrase: "Please hold.", emptyReason: "gate_blocked" });
  });
});

describe("report facts", () => {
  it("states outcome, disconnection reason and the longest silence", () => {
    const facts = secretaryCallFacts([{ speaker: "guest", text: refusal }], {
      disconnection_reason: "user_hangup", duration_ms: 245200,
      transcript_object: [{ words: [{ start: 73.6, end: 78.8 }] }, { words: [{ start: 226.5, end: 244.2 }] }],
    });
    expect(facts).toMatchObject({ departmentUnavailable: true, longestSilenceSeconds: 148 });
    const text = secretaryCallFactLines(facts).join("\n");
    expect(text).toContain("отдел не ответил, предложено перезвонить позже");
    expect(text).toContain("user_hangup");
    expect(text).toContain("148 с");
    expect(REFUSED_SUMMARY).toContain("Отдел не ответил");
  });
  it("removes an unproven 'twice' and keeps a proven one", () => {
    const transcript = [
      { speaker: "secretary", text: "No, thank you. Please connect me with electronics." },
      { speaker: "secretary", text: "Neither. Please connect me with electronics." },
    ];
    const letter = dropUnprovenRepeats({ learned: [
      { text: "Катя дважды отказалась от ссылки.", quote: "No, thank you." },
      { text: "Катя дважды попросила электронику.", quote: "Please connect me with electronics." },
    ] }, transcript);
    expect(letter.learned[0].text).toBe("Катя отказалась от ссылки. (число повторов не подтверждено)");
    expect(letter.learned[1].text).toBe("Катя дважды попросила электронику.");
  });
});
