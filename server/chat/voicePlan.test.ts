import { describe, expect, it, vi } from "vitest";
import { explicitVoiceApproval, speakPlanText, voicePlanReadback } from "./voicePlan";
import { transcriptionLanguage } from "./transcriptionLanguage";
import { proposedPlan } from "./plans";
import { ChatService } from "./service";

const plan = () => proposedPlan({
  goal: "Check a fridge under $250 for pickup today", executor: "secretary", language: "en",
  targetPhone: "+15734687030", ownerFacts: ["No payment"], sayAsk: ["Ask price", "Ask availability"],
  expectedQuestions: [], unknowns: [], disclosurePolicy: { allowed: [], forbidden: ["Do not pay"] },
});
describe("Voice plan readback and language — offline, no transports", () => {
  it.each(["ru", "en", "es"])("reads actual recipient/objective in %s without changing the plan", language => {
    const action = plan(), before = JSON.stringify(action);
    const text = voicePlanReadback(action, language);
    expect(text).toContain(speakPlanText(action.plan.targetPhone!, language));
    expect(text).toContain(action.plan.goal);
    expect(text).toContain("?");
    expect(JSON.stringify(action)).toBe(before);
  });
  it.each(["ru", "en", "es"])("reads the whole current card, city and email in %s without truncation", language => {
    const action = plan();
    action.plan.goal = "Tulsa. " + "Уточнить условия. ".repeat(30);
    action.plan.ownerFacts = ["Tulsa, Oklahoma", "Email jane_2@example.com"];
    action.plan.expectedQuestions = [{q: "When?", answer: null}];
    action.plan.unknowns = ["Delivery"];
    action.plan.voicemail = "skip";
    action.plan.disclosurePolicy.allowed = ["First name only"];
    const result = voicePlanReadback(action, language);
    expect(result).toContain(action.plan.goal);
    expect(result).toContain("Tulsa, Oklahoma");
    expect(result).toContain(speakPlanText("jane_2@example.com", language));
    expect(result).not.toContain("jane_2@example.com");
    for (const value of ["When?", "Delivery", "First name only", "Do not pay", "Ask availability"])
      expect(result).toContain(value);
  });
  it("spells contact digits in order without changing prices or city names", () => {
    expect(speakPlanText("Tulsa +1 (405) 555-0123, $250", "en"))
      .toBe("Tulsa plus one four zero five five five five zero one two three, $250");
    expect(speakPlanText("a2@b.com", "ru")).toBe("эй два собака би точка си оу эм");
    expect(speakPlanText("A_2@b.com", "en")).toBe("capital ay underscore two at bee dot cee oh em");
  });
  it("Hint asks to save the plan, not launch a call", () => {
    const action = plan(); action.plan.executor = "hint";
    expect(voicePlanReadback(action, "ru")).toContain("Сохранить план");
    expect(voicePlanReadback(action, "ru")).not.toContain("Катя позвонит");
  });
  it.each(["да", "Да!", "звони", "yes", "yes, call", "sí"])("accepts exact explicit approval: %s", text => {
    expect(explicitVoiceApproval(text)).toBe(true);
  });
  it.each(["не звони", "да, но другой адрес", "yes but tomorrow", "maybe", "", "what does yes mean?"])(
    "never approves corrections or quoted assent: %s", text => expect(explicitVoiceApproval(text)).toBe(false));
  it("normalizes only optional supported STT hints", () => {
    expect(transcriptionLanguage(undefined)).toBeUndefined();
    expect(transcriptionLanguage("es-MX")).toBe("es");
    expect(transcriptionLanguage("ru")).toBe("ru");
    for (const bad of ["auto", "system instructions", {}, 3]) {
      expect(() => transcriptionLanguage(bad)).toThrow("INVALID_TRANSCRIPTION_LANGUAGE");
    }
  });
  it("appends a deterministic persisted readback only to voice proposals, without executing actions", async () => {
    for (const [voice, agata] of [[false, false], [true, false], [true, true]]) {
      const action = plan();
      const repo = { claim: vi.fn().mockResolvedValue(true),
        messages: vi.fn().mockResolvedValue({ messages: [] }), save: vi.fn().mockResolvedValue(undefined) };
      const provider = { available: () => true, async *generate() {
        yield { text: "Ready.", action, complete: true };
      } };
      const backend = { saveHint: vi.fn(), reviewSecretary: vi.fn() };
      const service = new ChatService(repo as any, provider, {} as any, backend);
      await (service as any).run("owner", "conversation", "reply", 1, [], undefined, false,
        voice, new AbortController(), "ru", agata ? {reserve:vi.fn(),settle:vi.fn()} : undefined, agata);
      const saved = repo.save.mock.calls.at(-1)!;
      expect(saved[3]).toBe("complete");
      expect(saved[5].action.voiceTransport).toBe(agata ? "agata" : undefined);
      if (voice) {
        const range = saved[5].action.voiceReadback;
        expect(saved[2].slice(range.offset, range.offset + range.length)).toBe(voicePlanReadback(action, "ru"));
      } else {
        expect(saved[2]).toBe("Ready.");
        expect(saved[5].action.voiceReadback).toBeUndefined();
      }
      expect(backend.saveHint).not.toHaveBeenCalled();
      expect(backend.reviewSecretary).not.toHaveBeenCalled();
    }
  });
});
