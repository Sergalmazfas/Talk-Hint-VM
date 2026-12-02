import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialState } from "../aiCrew/domain";
import { bindPhoneRollout, changePhoneVariant, rolloutState, selectedPhoneConfiguration } from "./phoneRollout";
import { RetellEngineRegistry } from "../secretaryLab/retellEngine";
import { SECRETARY_CALL_LIMIT_MS } from "./limits";
import { briefSecretaryIntroductionPolicy, secretaryIntroductionPolicy } from "./ownerIdentity";
import { PURPOSE_FIRST_CORE } from "./purposeFirst";

class Socket extends EventEmitter {
  readyState = 1; bufferedAmount = 0; sent: any[] = [];
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; this.emit("close"); }
}
const registries: RetellEngineRegistry[] = [];
afterEach(() => { registries.splice(0).forEach(r => r.dispose()); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("Owner-approved Dev mechanisms promoted to telephone C, with exact C reserve", () => {
  it("reads an old saved C as streaming-v1 without rewriting existing state/history", async () => {
    const s = initialState();
    s.secretaryPhoneRollout = { variant: "C", changedAt: "previous", changedBy: "owner",
      reviews: [{ callRef: "existing", ordinal: 1 }] };
    const before = structuredClone(s);
    expect(rolloutState(s)).toMatchObject({ variant: "C", conversationVersion: "streaming-v1" });
    bindPhoneRollout(() => ({ read: async () => s, change: async () => { throw Error("Read only"); } }));
    expect(await selectedPhoneConfiguration()).toEqual({ variant: "C", conversationVersion: "streaming-v1" });
    expect(s).toEqual(before);
  });
  it("reserve selection persists across restart and changes neither model variant nor other state", () => {
    const s = initialState(), previous = structuredClone(s);
    changePhoneVariant(s, { revision: 0, variant: "C", conversationVersion: "C-reserve" }, "owner");
    const restored = JSON.parse(JSON.stringify(s));
    expect(rolloutState(restored)).toMatchObject({ variant: "C", conversationVersion: "C-reserve" });
    for (const key of ["control", "agents", "tasks", "runs", "testSeries"] as const)
      expect((restored as any)[key]).toEqual((previous as any)[key]);
    changePhoneVariant(restored, { revision: 0, variant: "C", conversationVersion: "streaming-v1" }, "owner");
    expect(rolloutState(restored).conversationVersion).toBe("streaming-v1");
    expect(() => changePhoneVariant(restored, { revision: 1, variant: "C", conversationVersion: "C-reserve" }, "owner"))
      .toThrow("STALE_REVISION");
    expect(() => changePhoneVariant(restored, { revision: 0, variant: "C", conversationVersion: "other" }, "owner")).toThrow();
    expect(() => changePhoneVariant(restored, { revision: 0, variant: "C", voice: "other" }, "owner")).toThrow();
  });
  it.each(["streaming-v1", "C-reserve"] as const)("freezes %s at phone admission; limits stay 600 s", version => {
    vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("REPLIT_DEPLOYMENT", "1");
    vi.useFakeTimers();
    let selected = version;
    const failed = vi.fn();
    const registry = new RetellEngineRegistry(undefined, { phone: true, phoneProfile: () => "C",
      phoneConversationVersion: () => selected, onFailure: failed });
    registries.push(registry);
    const reservation = registry.reserve("owner", "Ask total price. Keep budget $400. Never pay.", "phone-task");
    selected = version === "streaming-v1" ? "C-reserve" : "streaming-v1";
    registry.registered("phone-task", "call_fixture");
    registry.attach(new Socket() as any, `/retell-phone-engine/${reservation.ticket}/call_fixture`);
    const entry = (registry as any).entries.get("phone-task");
    expect(entry.buffer.deps.advanceCompletedTurn).toBe(version === "streaming-v1");
    expect(entry.buffer.deps.retellStreaming).toBe(version === "streaming-v1");
    expect(registry.diagnostics("phone-task")!.runtime).toMatchObject({
      variant: "C", conversationVersion: version, reasoning: "low", maxOutput: 300,
    });
    expect(entry.engine.instructions).toContain("$400");
    expect(entry.waiting).toBeUndefined(); // No rehearsal waiting/manners/timer enters telephone.
    expect(entry.expiresAt - Date.now()).toBe(SECRETARY_CALL_LIMIT_MS);
    vi.advanceTimersByTime(180_001);
    expect(failed).not.toHaveBeenCalled();
    expect(entry.closed).toBe(false);
    vi.advanceTimersByTime(SECRETARY_CALL_LIMIT_MS - 180_001);
    expect(failed).toHaveBeenCalledOnce();
  });
  it.each([
    { brief: true, long: false },
    { brief: false, long: false },
    { brief: true, long: true },
    { brief: false, long: true },
  ])("C and reserve differ only by the approved opening; rollback preserves the exact reserve (brief=$brief, long=$long)", ({ brief, long }) => {
    // This matrix exercises the explicit v1 rollback. The current v2 policy
    // applies to both versions and is checked separately below.
    vi.stubEnv("SECRETARY_PURPOSE_FIRST_ENABLED", "false");
    vi.stubEnv("SECRETARY_BRIEF_OPENING_ENABLED", String(brief));
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-21T12:00:00Z"));
    const prompts: string[] = [];
    const assignment = "Confirm availability, $400 total, arrive in 2 hours. Never pay." +
      (long ? " Owner-supplied authorized details.".repeat(200) : "");
    for (const version of ["streaming-v1", "C-reserve"] as const) {
      const registry = new RetellEngineRegistry(undefined, { phone: true, phoneProfile: () => "C",
        phoneConversationVersion: () => version });
      registries.push(registry);
      const r = registry.reserve("owner", assignment, version);
      const entry = (registry as any).entries.get(version);
      const usesBriefOpening = brief && version === "streaming-v1";
      const opening = usesBriefOpening ? briefSecretaryIntroductionPolicy() : secretaryIntroductionPolicy();
      // Replace exactly the independently verified policy block, not an
      // arbitrary range that could conceal changed facts or safety instructions.
      expect(entry.engine.instructions.split(opening)).toHaveLength(2);
      prompts.push(entry.engine.instructions.replace(opening, "VERIFIED_INTRODUCTION_POLICY"));
      expect(r.engine.phoneRuntime).toMatchObject({
        variant: "C", promptMode: long ? "full" : "compact",
        openingPolicy: usesBriefOpening ? "brief-purpose-v1" : "legacy",
        reasoning: "low", maxOutput: 300,
      });
      expect(r.engine.model).toBe("gpt-6-sol");
      expect(entry.engine.instructions).toContain("$400");
      expect(entry.engine.instructions).toContain("Never pay.");
      expect(entry.waiting).toBeUndefined();
      expect(entry.expiresAt - Date.now()).toBe(SECRETARY_CALL_LIMIT_MS);
    }
    expect(prompts[0]).toBe(prompts[1]);
  });
  it.each([false, true])("current v2 keeps C and reserve instructions/model identical (long=$0)", long => {
    vi.stubEnv("SECRETARY_PURPOSE_FIRST_ENABLED", "true");
    vi.stubEnv("SECRETARY_BRIEF_OPENING_ENABLED", "true");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-21T12:00:00Z"));
    const prompts: string[] = [];
    const assignment = "Confirm availability, $400 total, arrive in 2 hours. Never pay." +
      (long ? " Owner-supplied authorized details.".repeat(400) : "");
    for (const version of ["streaming-v1", "C-reserve"] as const) {
      const registry = new RetellEngineRegistry(undefined, { phone: true, phoneProfile: () => "C",
        phoneConversationVersion: () => version });
      registries.push(registry);
      const r = registry.reserve("owner", assignment, version);
      const entry = (registry as any).entries.get(version);
      expect(r.engine.model).toBe("gpt-6-sol");
      expect(r.engine.phoneRuntime).toMatchObject({ openingPolicy: "approved-first-phrase-v2",
        reasoning: "low", maxOutput: 300 });
      expect(entry.engine.instructions).toContain(PURPOSE_FIRST_CORE);
      expect(entry.engine.instructions).toContain("$400");
      expect(entry.engine.instructions).toContain("Never pay.");
      expect(entry.waiting).toBeUndefined();
      expect(entry.expiresAt - Date.now()).toBe(SECRETARY_CALL_LIMIT_MS);
      prompts.push(entry.engine.instructions);
    }
    expect(prompts[0]).toBe(prompts[1]);
  });
  it.each(["streaming-v1", "C-reserve"] as const)("keeps %s on the same approved v2 opening with no bridge", async version => {
    // This is the v2 contract, even if the developer environment selects rollback.
    vi.stubEnv("SECRETARY_PURPOSE_FIRST_ENABLED", "true");
    vi.stubEnv("SECRETARY_BRIEF_OPENING_ENABLED", "true");
    vi.useFakeTimers();
    const registry = new RetellEngineRegistry(async function* () {
      yield { type: "text", text: "A supported task answer." };
      yield { type: "complete", output: [], tools: [] };
    }, { phone: true, phoneProfile: () => "C", phoneConversationVersion: () => version });
    registries.push(registry);
    const instruction = "Owner-approved call plan.\n" + JSON.stringify({
      goal: "Ask about a lost case", ownerFacts: [], sayAsk: ["Hi, I'm calling about a lost case."],
      expectedQuestions: [], unknowns: [], disclosurePolicy: { allowed: [], forbidden: [] },
      language: "en", executor: "secretary", targetPhone: "+19185550123", voicemail: "skip",
      secretaryOpening: { firstPhrase: "Hi, I'm calling about a lost case.",
        recipient: "Shop", address: null, phoneSource: null },
    });
    const r = registry.reserve("owner", instruction, version);
    registry.registered(version, "call_fixture");
    const ws = new Socket();
    registry.attach(ws as any, `/retell-phone-engine/${r.ticket}/call_fixture`);
    const entry = (registry as any).entries.get(version);
    expect(entry.engine.report.phoneRuntime.openingPolicy).toBe("approved-first-phrase-v2");
    expect(entry.buffer.deps.bridgeAllowed([])).toBe(false);
    ws.emit("message", JSON.stringify({ interaction_type: "response_required", response_id: 1,
      transcript: [{ role: "user", content: "How can I help you?" }] }));
    await vi.advanceTimersByTimeAsync(2000);
    const text = ws.sent.filter(f => f.response_id === 1).map(f => f.content ?? "").join("");
    expect(text).toBe("Hi, I'm calling about a lost case.");
  });
});
