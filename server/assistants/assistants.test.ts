import { describe, it, expect, vi, afterEach } from "vitest";
import { ASSISTANTS, assistantsDev, dispatchDecision, stableCaseText } from "./catalog";
import { AssistantStore } from "./store";
import { voiceCost } from "../chat/voiceMonthly";

afterEach(() => vi.unstubAllEnvs());
describe("shared assistant boundaries", () => {
  it("has only the approved Katya card helper, not a dialer or memory writer", () => {
    expect(ASSISTANTS.map(x => x.name)).toEqual(["katya_card"]);
    expect(ASSISTANTS[0].description).toContain("NEVER dial");
    expect(dispatchDecision.safeParse({ operation: "dial", assistant: "katya_card" }).success).toBe(false);
    expect(dispatchDecision.safeParse({ operation: "dispatch_case", assistant: "mail" }).success).toBe(false);
  });
  it("cannot enable the workspace in production, including a deployment without NODE_ENV", () => {
    expect(assistantsDev({ NODE_ENV: "production" })).toBe(false);
    expect(assistantsDev({ NODE_ENV: "development", REPLIT_DEPLOYMENT: "1" })).toBe(false);
    expect(assistantsDev({ REPLIT_DEPLOYMENT: "1" })).toBe(false);
    expect(assistantsDev({ NODE_ENV: "development" })).toBe(true);
  });
  it("rejects empty or oversized delegated context", () => {
    expect(() => stableCaseText(" ")).toThrow();
    expect(() => stableCaseText("a".repeat(12001))).toThrow();
    expect(stableCaseText("Need a call card")).toBe("Need a call card");
  });
  it("claims accepted work atomically, never reclaims running work blindly", async () => {
    const query = vi.fn().mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rowCount: 0 });
    const store = new AssistantStore({ query } as any), task = { id: "c", user: "u", generation: 1 } as any;
    expect(await store.claim(task)).toBe(true);
    expect(await store.claim(task)).toBe(false);
    expect(query.mock.calls[0][0]).toContain("->>'state'='accepted'");
    expect(query.mock.calls[0][0]).toContain("->>'generation'");
  });
  it("cancel invalidates generation and clears the executable card, without DELETE", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1 });
    await new AssistantStore({ query } as any).cancel({ id: "c", user: "u", generation: 2 } as any);
    const sql = query.mock.calls[0][0];
    expect(sql).toContain("action=NULL");
    expect(sql).toContain("'\"cancelled\"'");
    expect(sql).toContain("to_jsonb($3::int+1)");
    expect(sql).not.toMatch(/\b(ALTER|DROP|DELETE)\b/);
  });
  it("late results cannot overwrite cancellation or a newer revision", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 0 });
    expect(await new AssistantStore({ query } as any).finish({ id: "c", user: "u", generation: 1 } as any, "late")).toBe(false);
    expect(query.mock.calls[0][0]).toContain("->>'state'='running'");
    expect(query.mock.calls[0][0]).toContain("->>'generation'");
  });
  it("refuses Hint executor in the Katya-only helper", async () => {
    await expect(new AssistantStore({} as any).finish({} as any, "", { plan: { executor: "hint" } } as any))
      .rejects.toThrow("ASSISTANT_SCOPE_REJECTED");
  });
  it("counts actual assistant usage with native HintFox, and unknown as an explicit estimate", () => {
    const cost = voiceCost({ agent_id: "hintfox-live-v1", state: "ended", created_at: new Date(),
      evidence: { providerAttempted: true, providerSeconds: 60, modelRounds: {
        a: { state: "reported", committedMicro: 1000 },
        b: { state: "usage_unavailable", inputTokenBound: 4096, outputTokenBound: 6000 },
      } } });
    expect(cost.actual).toBe(51000);
    expect(cost.estimated).toBeGreaterThan(0);
  });
});
