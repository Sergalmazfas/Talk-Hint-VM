import { describe, expect, it, vi } from "vitest";
import { explicitVoiceApproval, voicePlanReadback } from "./voicePlan";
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
    expect(text).toContain(action.plan.targetPhone);
    expect(text).toContain(action.plan.goal);
    expect(text).toContain("?");
    expect(JSON.stringify(action)).toBe(before);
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
    for (const voice of [false, true]) {
      const action = plan();
      const repo = { claim: vi.fn().mockResolvedValue(true),
        messages: vi.fn().mockResolvedValue({ messages: [] }), save: vi.fn().mockResolvedValue(undefined) };
      const provider = { available: () => true, async *generate() {
        yield { text: "Ready.", action, complete: true };
      } };
      const backend = { saveHint: vi.fn(), reviewSecretary: vi.fn() };
      const service = new ChatService(repo as any, provider, {} as any, backend);
      await (service as any).run("owner", "conversation", "reply", 1, [], undefined, false,
        voice, new AbortController(), "ru");
      const saved = repo.save.mock.calls.at(-1)!;
      expect(saved[3]).toBe("complete");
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
