import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SecretaryIvr, type IvrEvent } from "./ivr";
import { openingDecision } from "./openingDecision";
import { PhoneOpeningGate } from "./opening";
import { PhoneLineGuard } from "./phoneLineGuard";
import { voicemailTurn } from "./voicemail";
import { RetellEngineRegistry } from "../secretaryLab/retellEngine";
import { SecretaryConversationEngine, type EngineStream, type TelephoneTools } from "./conversationEngine";
import { secretaryEvidence } from "../aiCrew/secretaryReview";
import { renderProcessLetter } from "../callLab/processReport";
import { CResponseBuffer } from "../secretaryLab/cResponseBuffer";

// Production CA4b3a67d84d7e2b1a0bbd56a14e9b720f, 2026-11-16.
// Exact ASR excerpts, NOT synthesized audio / proof of destination acceptance.
const consent = "Thank you for calling. Can I text you after our call at this number with details of this community and a chance to learn more about available apartments? If so, please press one. To decline, press two.";
const homes = "This call and the information you provide may be recorded by property and third party service providers. For quality and product improvement purposes. Hello. Thank you for calling eighteen eighteen Park Residence. A one of a time living experience. For information about our homes at eight eighteen Park, press one. For our leasing gallery hours, press two. If you are a resident and have an after hours emergency maintenance issue, press three.";
const endOfMenu = "If you have an issue for a courtesy officer would like to reach our front desk concierge, press four. To leave a message for our team,";
const objective = "Call the leasing office of 1818 Park about apartment 700 and request information by email.";
const user = (content: string) => ({ role: "user" as const, content });
function fixture() {
  const events: IvrEvent[] = [];
  const io = { send: vi.fn(async (_digits: string, _signal?: AbortSignal) => {}),
    record: vi.fn(async (event: IvrEvent) => { events.push(event); }), notify: vi.fn(), remember: vi.fn() };
  const ivr = new SecretaryIvr(io, [], objective);
  const tools: TelephoneTools = {
    beforeTurn: async turns => { await ivr.observe(turns); return ivr.context(); },
    navigate: signal => ivr.navigate(signal), needsChoice: () => ivr.needsChoice(),
    fallback: signal => ivr.fallback(signal), blocksEnd: () => ivr.blocksEnd(),
    execute: (name, args, signal) => ivr.tool(name, args, signal),
  };
  return { ivr, events, io, tools };
}
class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0; sent: any[] = [];
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; this.emit("close"); }
  frame(value: object) { this.emit("message", Buffer.from(JSON.stringify(value)), false); }
}
afterEach(() => vi.useRealTimers());
describe("1818 Park navigation repair — offline, no network/model calls", () => {
  it.each([homes + " " + endOfMenu, endOfMenu,
    "To leave a message for our team,", "Please leave a message."])("menu/message ambiguity listens, never hangs up: %s", text => {
    expect(openingDecision(text, { ivr: true }).action).toBe("listen");
    expect(voicemailTurn([user(homes), user(text)])).toBe(false);
  });
  it("a menu cancels a voicemail timer armed on an earlier incomplete mailbox phrase", async () => {
    vi.useFakeTimers();
    const end = vi.fn(), guard = new PhoneLineGuard(true, end);
    guard.observe("At the tone, leave a message.", false);
    guard.observe(homes + " " + endOfMenu, false);
    await vi.advanceTimersByTimeAsync(1600);
    expect(guard.voicemail).toBe(false); expect(end).not.toHaveBeenCalled(); guard.close();
  });
  it("explicit actual mailbox after navigation still skips", async () => {
    vi.useFakeTimers();
    const end = vi.fn(), guard = new PhoneLineGuard(true, end);
    guard.observe(consent, false);
    guard.observe("The person you are trying to reach is not available. At the tone, leave a message.", false);
    await vi.advanceTimersByTimeAsync(1500);
    expect(end).toHaveBeenCalledWith("voicemail_skip");
    expect(guard.evidence?.rule).toBe("terminal_voicemail_instruction");
  });
  it("long second-level menu is not cut by 20s watchdog; repeated ASR is not progress", async () => {
    vi.useFakeTimers();
    const end = vi.fn(), guard = new PhoneLineGuard(true, end);
    guard.observe(consent, false); guard.progress("consent");
    for (const text of ["This call may be recorded.", "Hello. Thank you for calling 1818 Park.", homes, homes + endOfMenu]) {
      await vi.advanceTimersByTimeAsync(12000);
      guard.observe(text, false);
    }
    await vi.advanceTimersByTimeAsync(1500);
    expect(end).not.toHaveBeenCalled();
    guard.observe(homes + endOfMenu, false);
    await vi.advanceTimersByTimeAsync(18500);
    expect(end).toHaveBeenCalledWith("no_human_20s");
  });
  it("recording fragment does not latch human opening; menus remain silent even after a prior greeting", () => {
    const gate = new PhoneOpeningGate();
    expect(gate.permit([user("will be recorded for quality assurance.")])).toBe(false);
    expect(gate.live).toBe(false);
    expect(gate.permit([user("Hello, how can I help?")])).toBe(true);
    expect(gate.permit([user(homes)])).toBe(false);
  });
  it("replays 2 → 1 through native Retell frame boundary, including ASR extension during async send", async () => {
    const f = fixture(), end = vi.fn();
    // Replay the saved model choice for SMS consent; no model request.
    const stream = vi.fn<EngineStream>(async function* () {
      const tool = { name: "press_digits", call_id: "sms-choice", arguments: JSON.stringify({
        digits: "2", menu_complete: true, heard_menu: consent,
        reason: "Decline unsolicited texts; owner requested information by email.",
      }) };
      yield { type: "complete", tools: [tool], output: [tool] };
    });
    const registry = new RetellEngineRegistry(stream, {
      phone: true, phoneProfile: () => "C", phoneConversationVersion: () => "streaming-v1",
      telephoneTools: () => f.tools, onNoHuman: end,
    });
    const r = registry.reserve("fixture", objective, "task");
    registry.registered("task", "call_fixture");
    const ws = new Socket();
    registry.attach(ws as any, `/retell-phone-engine/${r.ticket}/call_fixture`);
    let current: ReturnType<typeof user>[] = [];
    f.io.send.mockImplementation(async (digits, signal) => {
      // Real io.send awaits task lookup: update_only can arrive before pressDigits.
      await Promise.resolve();
      if (digits === "1") ws.frame({ interaction_type: "update_only", turntaking: "user_turn",
        transcript: [...current, user("If you have an ")] });
      registry.pressDigits("task", digits, signal, f.ivr.status().menuHash);
    });
    try {
      ws.frame({ interaction_type: "call_details", call: { call_id: "call_fixture", call_type: "phone_call" } });
      ws.frame({ interaction_type: "response_required", response_id: 1,
        transcript: [user("will be recorded for quality assurance.")] });
      await vi.waitFor(() => expect(registry.diagnostics("task")?.events.some(e => e.type === "response_complete")).toBe(true));
      current = [user(consent)];
      ws.frame({ interaction_type: "response_required", response_id: 2, transcript: current });
      await vi.waitFor(() => expect(f.events.some(e => e.digits === "2" && !!e.sentAt)).toBe(true));
      current = [user(consent), user(homes)];
      ws.frame({ interaction_type: "response_required", response_id: 3, transcript: current });
      await vi.waitFor(() => expect(f.events.some(e => e.digits === "1" && !!e.sentAt)).toBe(true));
      ws.frame({ interaction_type: "update_only", transcript: [...current, user(endOfMenu)] });
      expect(ws.sent.filter(e => e.digit_to_press).map(e => e.digit_to_press)).toEqual(["2", "1"]);
      expect(ws.sent.some(e => e.content || e.end_call)).toBe(false);
      expect(f.events.filter(e => e.sentAt).every(e => e.destinationAccepted === "unknown")).toBe(true);
      expect(stream).toHaveBeenCalledTimes(1); expect(end).not.toHaveBeenCalled();
    } finally { registry.dispose(); }
  });
  it("retries once for proven not-sent; ambiguous dispatch never retries", async () => {
    const f = fixture();
    await f.ivr.observe([user(homes)]);
    f.io.send.mockRejectedValueOnce(Object.assign(Error("Output backpressure"), {
      code: "IVR_OUTPUT_BACKPRESSURE", delivery: "not_sent", retryable: true,
    }));
    expect(await f.ivr.navigate(new AbortController().signal)).toBe(true);
    expect(f.io.send).toHaveBeenCalledTimes(2);
    expect(f.events).toContainEqual(expect.objectContaining({ result: "dispatch_not_sent",
      error: expect.objectContaining({ code: "IVR_OUTPUT_BACKPRESSURE" }) }));
    expect(f.events).toContainEqual(expect.objectContaining({ dispatchStatus: "sent", destinationAccepted: "unknown",
      attempts: [expect.objectContaining({ status: "not_sent", error: expect.objectContaining({ code: "IVR_OUTPUT_BACKPRESSURE" }) }),
        expect.objectContaining({ status: "sent" })] }));
    const ambiguous = fixture();
    await ambiguous.ivr.observe([user(homes)]);
    ambiguous.io.send.mockRejectedValue(Error("Socket write outcome unavailable"));
    await expect(ambiguous.ivr.navigate(new AbortController().signal)).rejects.toThrow();
    expect(await ambiguous.ivr.navigate(new AbortController().signal)).toBe(false);
    expect(ambiguous.io.send).toHaveBeenCalledTimes(1);
    expect(ambiguous.events.at(-1)?.result).toBe("dispatch_outcome_unknown");
  });
  it("stale generation never retries and retry is bounded to two sends", async () => {
    const f = fixture(), controller = new AbortController();
    await f.ivr.observe([user(homes)]);
    f.io.send.mockImplementation(async () => {
      controller.abort();
      throw Object.assign(Error("Interrupted"), { code: "IVR_STALE_RESPONSE", delivery: "not_sent", retryable: false });
    });
    await expect(f.ivr.navigate(controller.signal)).rejects.toThrow();
    expect(f.io.send).toHaveBeenCalledTimes(1);
    const twice = fixture(); await twice.ivr.observe([user(homes)]);
    twice.io.send.mockRejectedValue(Object.assign(Error("Backpressure"), {
      code: "IVR_OUTPUT_BACKPRESSURE", delivery: "not_sent", retryable: true,
    }));
    await expect(twice.ivr.navigate(new AbortController().signal)).rejects.toThrow();
    expect(twice.io.send).toHaveBeenCalledTimes(2);
  });
  it("preserves exact safe failure on c_response_failed", async () => {
    const record = vi.fn(), buffer = new CResponseBuffer({
      generate: async () => { throw Object.assign(Error("Current telephone transport unavailable: IVR_RESPONSE_NOT_CURRENT"), { code: "IVR_RESPONSE_NOT_CURRENT", delivery: "not_sent" }); },
      send: vi.fn(), record, error: () => ({ message: "", end: false }),
    });
    buffer.request(1, [user("Hello")]);
    await vi.waitFor(() => expect(record).toHaveBeenCalledWith("c_response_failed", {
      error: expect.objectContaining({ code: "IVR_RESPONSE_NOT_CURRENT",
        message: "Current telephone transport unavailable: IVR_RESPONSE_NOT_CURRENT", delivery: "not_sent" }),
    })); buffer.close();
  });
  it("crew receives end rule / triggering phrase / digit error, and old report renders no false notice", () => {
    const e = secretaryEvidence("Ask about apartment", [{ role: "guest", text: homes }], "fixture", [], [],
      [{ kind: "press", at: "2026-11-16T20:01:03Z", digits: "1", result: "dispatch_not_sent",
        dispatchStatus: "not_sent", error: { code: "IVR_RESPONSE_NOT_CURRENT" } }],
      { reason: "voicemail_skip", rule: "terminal_voicemail_instruction", phrase: "At the tone" });
    expect(e.lineEnd).toMatchObject({ reason: "voicemail_skip", phrase: "At the tone" });
    expect(e.ivrNavigation?.events[0]).toMatchObject({ dispatchStatus: "not_sent",
      error: expect.stringContaining("IVR_RESPONSE_NOT_CURRENT") });
    const letter = renderProcessLetter({ mode: "secretary", execution: "mode_analysis_not_connected",
      secretaryReview: { checklist: [] }, team_review: { confirmed: false },
      letter: { subject: "разбор не подключён", body: "Разбор не подключён" } });
    expect(letter.subject + letter.body).not.toContain("разбор не подключён");
    expect(letter.body).toContain("Разбор команды выполнен");
  });
});
