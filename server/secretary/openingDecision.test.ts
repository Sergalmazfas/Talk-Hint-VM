import { afterEach, describe, expect, it, vi } from "vitest";
import { openingDecision, PhoneOpeningGate, openingTiming, PHONE_OPENING_POLICY } from "./opening";
import { PhoneLineGuard } from "./phoneLineGuard";
import { voicemailTurn } from "./voicemail";
import calls from "./opening.real-calls.fixture.json";

afterEach(() => vi.useRealTimers());
describe("Terminal greeting intent — offline, no provider calls", () => {
  it.each([
    [calls.walmart[0], "ai_operator", "speak"],
    [calls.fleetpride[0], "ivr", "listen"],
    [calls.flying706.join(" "), "recording", "listen"],
    [calls.rd[0], "voicemail", "voicemail"],
    [calls.anytime[0], "unknown", "speak"],
    [calls.pilot208[0], "human", "speak"],
  ])("saved opening %s → %s / %s", (text, answeredBy, action) => {
    expect(openingDecision(text)).toMatchObject({ answeredBy, action });
    expect(new PhoneOpeningGate().permit([{ role: "user", content: text }])).toBe(action !== "listen");
  });
  it.each([
    "How can I help you today?", "How may I direct your call?", "What can I do for you?",
    "Who are you calling for?", "Which department do you need?",
  ])("terminal invitation overrides an announcement: %s", ending => {
    const text = "Thank you for calling. Calls may be recorded. " + ending;
    expect(openingDecision(text).action).toBe("speak");
    expect(new PhoneOpeningGate().permit([{role:"user", content:text}], false)).toBe(false);
  });
  it.each([
    "press one for parts.", "please hold.", "stay on the line.", "your call is important.",
    "leave a message.", "at the tone, record your name.", "press one?",
  ])("later instruction wins over an earlier question: %s", ending => {
    expect(openingDecision("How can I help? " + ending).action).not.toBe("speak");
  });
  it("last intent works without sentence punctuation; a question mark on menu text is not a person", () => {
    expect(openingDecision("thanks for calling please hold how may I direct your call").action).toBe("speak");
    expect(openingDecision("how can I help you please hold").action).toBe("listen");
    expect(openingDecision("For parts press one?").action).toBe("listen");
  });
  it("a later interactive operator supersedes old voicemail instructions", () => {
    const content = "At the tone leave a message. Hello, how can I help?";
    expect(voicemailTurn([{role:"user",content}])).toBe(false);
    const g = new PhoneOpeningGate();
    expect(g.permit([{role:"user",content}])).toBe(true);
  });
  it("Walmart full final greeting cancels the no-human countdown", async () => {
    vi.useFakeTimers();
    const end = vi.fn(), guard = new PhoneLineGuard(true, end), gate = new PhoneOpeningGate();
    guard.observe("Thanks for calling Walmart", false);
    await vi.advanceTimersByTimeAsync(1000);
    const text = calls.walmart[0];
    guard.observe(text, gate.permit([{role:"user",content:text}]), true);
    await vi.advanceTimersByTimeAsync(60000);
    expect(end).not.toHaveBeenCalled(); guard.close();
  });
  it("audit separates expected classification from observed speech/overlap", () => {
    const timing = openingTiming([{speaker:"guest",text:calls.walmart[0]}], undefined);
    expect(timing.openingClassification).toMatchObject({answeredBy:"ai_operator",action:"speak"});
    expect(timing.recordingTurns).toEqual([]);
    expect(timing.spokeOverRecording).toBeNull();
    expect(PHONE_OPENING_POLICY).toContain("relevant department or employee");
  });
  it("review joins a fragmented announcement and final invitation before Katya replies", () => {
    const timing = openingTiming([
      {speaker:"guest",text:"AI agent. Thanks for calling Walmart."},
      {speaker:"guest",text:"How can I help you today?"},
      {speaker:"secretary",text:"Hello."},
    ], undefined);
    expect(timing.openingClassification).toMatchObject({answeredBy:"ai_operator",action:"speak"});
    expect(timing.recordingTurns).toEqual([]);
  });
});
