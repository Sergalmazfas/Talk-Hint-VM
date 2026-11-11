import { afterEach, describe, expect, it, vi } from "vitest";
import { MANNERS_V1_ID, MANNERS_V1_POLICY, RehearsalMannersV1Gate, withMannersV1 } from "./mannersV1";
import { rehearsalVersions, rehearsalInstruction, defaultRehearsalScenes } from "./catalog";
import { phoneRolloutInput } from "../secretary/phoneRollout";
import type { SpokenTurn } from "../secretary/conversationEngine";
const user = (content: string): SpokenTurn => ({ role: "user", content });
afterEach(() => vi.unstubAllEnvs());
describe("manners v1 — isolated prompt and listen-first replay, no providers", () => {
  it("is a separate rehearsal C variant, never an allowed production selection", () => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
    expect(rehearsalVersions().find(v => v.id === MANNERS_V1_ID)).toMatchObject({
      productionRules: true, speed: "C", waiting: false, manners: false, noLoop: false,
    });
    expect(phoneRolloutInput.safeParse({ revision: 0, variant: MANNERS_V1_ID }).success).toBe(false);
    expect(phoneRolloutInput.safeParse({ revision: 0, variant: "C", conversationVersion: MANNERS_V1_ID }).success).toBe(false);
  });
  it("passes the very first text delta without holding a phrase or completion", async () => {
    let release!: () => void;
    const completed = new Promise<void>(resolve => { release = resolve; });
    const stream = withMannersV1(async function* (req) {
      expect(req.instructions).toBe("unchanged\n\n" + MANNERS_V1_POLICY);
      expect(req.input).toEqual([]);
      yield { type: "text", text: "The price" };
      await completed;
      yield { type: "complete", output: [], tools: [] };
    });
    const iterator = stream({ instructions: "unchanged", input: [], signal: new AbortController().signal })[Symbol.asyncIterator]();
    expect(await iterator.next()).toMatchObject({ value: { text: "The price" } });
    release(); expect(await iterator.next()).toMatchObject({ value: { type: "complete" } });
  });
  it("Walmart: answers the transfer OFFER, then remains silent during actual transfer/music/reminders and resumes on the employee", () => {
    const gate = new RehearsalMannersV1Gate();
    let turns = [user("Would you like me to transfer you to someone in electronics?")];
    expect(gate.decide(turns, false).silence).toBe(false);
    turns = [...turns, { role: "agent", content: "Yes, please." }, user("I'm connecting you to our electronics department now.")];
    expect(gate.decide(turns, false)).toEqual({ silence: true });
    expect(gate.decide(turns, true)).toEqual({ silence: true });
    turns = [...turns, user("[hold music]")];
    expect(gate.decide(turns, false)).toEqual({ silence: true });
    turns = [...turns, user("Hello. Walmart electronics photo. How may I help you?")];
    expect(gate.decide(turns, false)).toEqual({ silence: false });
    expect(gate.decide([...turns, user("And who are you with?")], false)).toEqual({ silence: false });
  });
  it.each(["One moment", "Hold on", "Секунду, посмотрю на складе"])("acknowledges %s once, no repeated probe, resumes on actual return", phrase => {
    const gate = new RehearsalMannersV1Gate(), turns: SpokenTurn[] = [user("Hello"), { role: "agent", content: "Is the item in stock?" }, user(phrase)];
    expect(gate.decide(turns, false)).toEqual({ silence: true, acknowledgement: "Sure." });
    expect(gate.decide(turns, false)).toEqual({ silence: true });
    expect(gate.decide(turns, true)).toEqual({ silence: true });
    expect(gate.decide([...turns, user("The corrected total is $220, not $250.")], false)).toEqual({ silence: false });
  });
  it("allows Yes/No as new turns after a question, without classifying them as hold", () => {
    const gate = new RehearsalMannersV1Gate();
    for (const text of ["Yes", "No", "Да", "Нет"])
      expect(gate.decide([user("Hello"), { role: "agent", content: "In stock?" }, user(text)], false)).toEqual({ silence: false });
  });
  it("does not acknowledge a recording or IVR as if it were a person asking to wait", () => {
    const gate = new RehearsalMannersV1Gate();
    expect(gate.decide([user("Thank you for calling. Please hold.")], false)).toEqual({ silence: true });
    expect(gate.decide([user("One moment.")], false)).toEqual({ silence: true });
  });
  it("uses the authorized English language for the real mixed-language hold, not an isolated Russian word", () => {
    const turns: SpokenTurn[] = [user("Hello"), { role: "agent", content: "What's the model?" },
      user("Окей, hold on, заотмечает.")];
    expect(new RehearsalMannersV1Gate("en").decide(turns, false)).toEqual({ silence: true, acknowledgement: "Sure." });
    expect(new RehearsalMannersV1Gate("ru").decide(turns, false)).toEqual({ silence: true, acknowledgement: "Конечно." });
    expect(new RehearsalMannersV1Gate("es").decide(turns, false)).toEqual({ silence: true, acknowledgement: "Claro." });
    expect(MANNERS_V1_POLICY).toContain("coherent full phrases");
  });
  it("removes the conflicting immediate introduction only for this stand", () => {
    const scene = defaultRehearsalScenes()[0];
    expect(rehearsalInstruction(scene)).toContain("introduce yourself ONCE");
    expect(rehearsalInstruction(scene, { mannersV1: true })).not.toContain("introduce yourself ONCE");
    expect(rehearsalInstruction(scene, { mannersV1: true })).toContain("FIRST reply is ONE short recipient/location check");
    expect(MANNERS_V1_POLICY).toContain('Hi, is this Walmart in Sullivan?');
  });
  it.each([
    ["Got it. Is Galanz the brand?", "Is Galanz the brand?"],
    ["Got it, what's the model number?", "what's the model number?"],
    ["Got it — is that in stock?", "is that in stock?"],
    ["Got itself a price", "Got itself a price"],
    ["What’s the model?", "What’s the model?"],
  ])("streams %s without the unwanted first acknowledgement", async (text, expected) => {
    const stream = withMannersV1(async function* () {
      for (const char of text) yield { type: "text" as const, text: char };
      yield { type: "complete", output: [], tools: [] };
    });
    let result = "", completed = 0;
    for await (const event of stream({ instructions: "unchanged", input: [], signal: new AbortController().signal })) {
      if (event.type === "text") result += event.text;
      if (event.type === "complete") completed++;
    }
    expect(result.trimStart()).toBe(expected);
    expect(completed).toBe(1);
  });
});
