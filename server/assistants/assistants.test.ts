import { describe, it, expect, vi, afterEach } from "vitest";
import { ASSISTANTS, dispatchDecision, stableCaseText } from "./catalog";
import { AssistantStore } from "./store";
import { voiceCost } from "../chat/voiceMonthly";

afterEach(() => vi.unstubAllEnvs());
describe("shared assistant boundaries", () => {
  it("has only the approved Katya and Hint preparers, not a dialer or memory writer", () => {
    expect(ASSISTANTS.map(x => x.name)).toEqual(["katya_card", "documents", "hint_prep", "tables", "maps", "memory", "web"]);
    expect(ASSISTANTS[0].description).toContain("NEVER dial");
    expect(dispatchDecision.safeParse({ operation: "dial", assistant: "katya_card" }).success).toBe(false);
    expect(dispatchDecision.safeParse({ operation: "dispatch_case", assistant: "mail" }).success).toBe(false);
  });
  it("verifies owner AND HintFox ledger/conversation binding, independent of environment", async () => {
    vi.stubEnv("BENCHMARK_ADMIN_EMAILS", "owner@example.invalid");
    const query = vi.fn().mockResolvedValue({ rows: [{ email: "owner@example.invalid" }] });
    const store = new AssistantStore({ query } as any);
    expect(await store.authorized("u", "c", "s")).toBe(true);
    expect(query.mock.calls[0][1]).toEqual(["u", "c", "s"]);
    expect(query.mock.calls[0][0]).toContain("s.agent_id='hintfox-live-v1'");
    query.mockResolvedValue({ rows: [{ email: "other@example.invalid" }] });
    expect(await store.authorized("u", "c", "s")).toBe(false);
    query.mockResolvedValue({ rows: [] });
    expect(await store.authorized("u", "c", "s")).toBe(false);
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
    const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [{ action: null }] });
    await new AssistantStore({ query, connect: async () => ({ query, release() {} }) } as any)
      .cancel({ id: "c", user: "u", generation: 2 } as any);
    const sql = query.mock.calls.find(c => c[0].includes("action=NULL"))![0];
    expect(sql).toContain("action=NULL");
    expect(sql).toContain("'\"cancelled\"'");
    expect(sql).toContain("to_jsonb($3::int+1)");
    expect(sql).not.toMatch(/\b(ALTER|DROP|DELETE)\b/);
  });
  it("late results cannot overwrite cancellation or a newer revision", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 0 });
    expect(await new AssistantStore({ query, connect: async () => ({ query, release() {} }) } as any)
      .finish({ id: "c", user: "u", generation: 1 } as any, "late")).toBe(false);
    expect(query.mock.calls[1][0]).toContain("->>'state'='running'");
    expect(query.mock.calls[1][0]).toContain("->>'generation'");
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
