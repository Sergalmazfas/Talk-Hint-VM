import { afterEach, describe, expect, it, vi } from "vitest";
import { MonthlyVoiceBudget, modelEstimate, voiceCost, voiceDay } from "./voiceMonthly";
import { VoiceLifecycle } from "./voiceLifecycle";
import { VoiceMonthlyMonitor } from "./voiceMonthlyMonitor";
import { AgataStore } from "./agata/store";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });
const now = new Date("2026-12-02T20:00:00Z").getTime();
function row(patch: any = {}) {
  return { id: "session", agent_id: "hintfox-live-v1", state: "ended", max_seconds: 300,
    created_at: new Date(now - 60_000), ended_at: new Date(now), evidence: { providerAttempted: true }, ...patch };
}
describe("Monthly postpaid chat voice policy", () => {
  it("uses Chicago calendar months, including the UTC month boundary", () => {
    expect(voiceDay(new Date("2027-01-01T05:59:59Z"))).toBe("2026-12-31");
    expect(voiceDay(new Date("2027-01-01T06:00:00Z"))).toBe("2027-01-01");
  });
  it("records valid HintFox usage including zero without a pre-start reserve", () => {
    expect(voiceCost(row({ evidence: { providerAttempted: true, providerSeconds: 60 } }), now))
      .toMatchObject({ actual: 50_000, estimated: 0 });
    expect(voiceCost(row({ evidence: { providerAttempted: true, providerSeconds: 0 } }), now).actual).toBe(0);
    expect(voiceCost(row({ evidence: { providerAttempted: false } }), now)).toMatchObject({ actual: 0, estimated: 0 });
  });
  it("estimates unknown by elapsed duration, never treats no-input as free", () => {
    expect(voiceCost(row(), now)).toMatchObject({ actual: 0, estimated: 50_000 });
    expect(voiceCost(row({ state: "unknown", ended_at: null, created_at: new Date(now - 900_000) }), now).estimated)
      .toBe(300_000);
  });
  it("does not charge an ongoing conversation up front", () => {
    expect(voiceCost(row({ state: "active", evidence: { providerAttempted: true, modelRounds: {} } }), now))
      .toEqual({ actual: 0, estimated: 0, inProgress: true });
  });
  it("does not estimate provider usage after a proven pre-session rejection", () => {
    expect(voiceCost(row({ agent_id: "retell", end_reason: "provider_rejected" }), now))
      .toMatchObject({ actual: 0, estimated: 0 });
  });
  it("uses Retell's actual cents and reported model usage; estimates missing model receipts", () => {
    const quote = { inputTokenBound: 8_000, outputTokenBound: 6_000 };
    const cost = voiceCost(row({ agent_id: "retell-agent", provider_cost: { combined_cost: 12.5 },
      reserve_micro_usd: 9_000_000, evidence: { modelRounds: {
        known: { state: "reported", committedMicro: 350 },
        unknown: { ...quote, state: "usage_unavailable", committedMicro: 99_999 },
      } } }), now);
    expect(cost).toMatchObject({ actual: 125350, estimated: modelEstimate(quote) });
    expect(cost.estimated).toBeLessThan(99_999);
  });
  it("keeps legacy unknown/active sessions from becoming individual budget blocks", async () => {
    const query = vi.fn(async () => ({ rows: [row({ state: "unknown" }), row({ state: "active" })] }));
    const status = await new MonthlyVoiceBudget({ query } as any).status("owner");
    expect(status).toMatchObject({ limitMicroUsd: 60_000_000, blockedByUnknown: false, activeSession: null, blocked: false });
    expect(query.mock.calls[0][0]).toContain("day LIKE $2");
  });
  it("adds the Hint pilot's actual and estimated cancelled requests to the existing $60 month", async () => {
    const query = vi.fn(async (sql: string) => ({ rows: sql.includes("jsonb_each")
      ? [{ charge: { microUsd: 10_000_000, estimated: false } }, { charge: { microUsd: 500_000, estimated: true } }]
      : [row({ agent_id: "retell", provider_cost: { combined_cost: 5000 } })] }));
    const b = await new MonthlyVoiceBudget({ query } as any).status("owner");
    expect(b).toMatchObject({ actualMicroUsd: 60_000_000, estimatedMicroUsd: 500_000, blocked: false, thresholdReached: true,
      blockedByUnknown: false, activeSession: null });
  });
  it("Hint usage upgrades unknown to known idempotently without tables or active-voice locks", async () => {
    const query = vi.fn(async () => ({ rows: [{ id: "call" }], rowCount: 1 }));
    const b = new MonthlyVoiceBudget({ query } as any);
    await b.recordHintCharge("owner", "CA" + "a".repeat(32), "43d94521-baf0-4477-b58d-186740def41d",
      { microUsd: 100, estimated: false, cancelled: true, model: "gpt-5.6-terra" });
    expect(query.mock.calls[0][0]).toContain("hintVoiceCosts");
    expect(query.mock.calls[0][0]).not.toMatch(/ALTER|DROP|DELETE|INSERT|reserve_micro_usd/);
  });
  it.each([59.99, 60, 60.01, 600])("never blocks $%s or queries accounting during admission", async dollars => {
    const query = vi.fn(async () => ({ rows: [row({ agent_id: "retell", provider_cost: { combined_cost: dollars * 100 } })] }));
    const budget = new MonthlyVoiceBudget({ query } as any);
    await expect(budget.assertStart("owner", { query } as any)).resolves.toMatchObject({ blocked: false, budgetEnforced: false });
    expect(query).not.toHaveBeenCalled();
  });
  it("model accounting is zero-held and cannot stop a conversation on a monthly threshold", async () => {
    const saved: any[] = [];
    const r = row({ state: "active", conversation_id: "conversation", evidence: { modelRounds: {}, retellReserveMicroUsd: 0 } });
    const query = vi.fn(async (sql: string, p: any[] = []) => {
      if (sql.includes("FOR UPDATE")) return { rows: [r] };
      if (sql.includes("SET reserve_micro_usd")) {
        saved.push(p); Object.assign(r.evidence, JSON.parse(p[2]));
      }
      return { rows: [] };
    });
    const store = new AgataStore({ query, connect: async () => ({ query, release: vi.fn() }) } as any);
    const meter = store.modelMeter("owner", "conversation", "session");
    const key = await meter.reserve({ model: "gpt-6-sol", inputTokenBound: 4096, outputTokenBound: 6000, reserveMicro: 70240 });
    expect(saved[0][1]).toBe(0);
    await meter.settle(key, { usage: { input_tokens: 100_000_000, output_tokens: 0 } });
    expect(r.evidence.modelRounds[key].committedMicro).toBe(250_000_000);
    expect(query.mock.calls.some(([sql]) => sql.includes("SET state="))).toBe(false);
    expect(query.mock.calls.some(([sql]) => sql.includes("sum(reserve"))).toBe(false);
  });
});

describe("80% monthly owner email", () => {
  function fixture(dollars: number, failSend = false) {
    vi.stubEnv("BENCHMARK_ADMIN_EMAILS", "owner@example.invalid");
    const anchor = row({ agent_id: "retell", provider_cost: { combined_cost: dollars * 100 }, evidence: {} as any });
    const query = vi.fn(async (sql: string, p: any[] = []) => {
      if (sql.includes("SELECT email")) return { rows: [{ email: "owner@example.invalid" }] };
      if (sql.includes("SELECT id,evidence")) return { rows: [anchor] };
      if (sql.includes("jsonb_set")) anchor.evidence[sql.includes("monthlyWarning100") ? "monthlyWarning100" : "monthlyWarning"] = JSON.parse(p[1]);
      if (sql.includes("SELECT id,agent_id")) return { rows: [anchor] };
      return { rows: [] };
    });
    const mail = { bindingFor: vi.fn(async () => ({ recipient: "owner@example.invalid", connection_id: "fixture" })),
      sendNotice: vi.fn(async () => { if (failSend) throw Error("ambiguous"); return "gmail_fixture"; }) };
    const pool = { query, connect: async () => ({ query, release: vi.fn() }) };
    return { anchor, mail, budget: new MonthlyVoiceBudget(pool as any, mail as any) };
  }
  it("does not email below 80%, sends once at $48 and does not repeat after restart", async () => {
    const low = fixture(47.99); await low.budget.notify("owner"); expect(low.mail.sendNotice).not.toHaveBeenCalled();
    const f = fixture(48); await f.budget.notify("owner"); await f.budget.notify("owner");
    expect(f.mail.sendNotice).toHaveBeenCalledOnce();
    expect(f.anchor.evidence.monthlyWarning).toMatchObject({ state: "delivered", providerId: "gmail_fixture" });
  });
  it("does not blindly resend ambiguous email", async () => {
    const f = fixture(50, true); await f.budget.notify("owner"); await f.budget.notify("owner");
    expect(f.mail.sendNotice).toHaveBeenCalledOnce();
    expect(f.anchor.evidence.monthlyWarning.state).toBe("unknown_no_retry");
  });
  it("sends independent 80% and 100% notices once, with different message IDs and no stop wording", async () => {
    const f = fixture(61);
    await f.budget.notify("owner"); await f.budget.notify("owner");
    expect(f.mail.sendNotice).toHaveBeenCalledTimes(2);
    expect(f.anchor.evidence.monthlyWarning.state).toBe("delivered");
    expect(f.anchor.evidence.monthlyWarning100.state).toBe("delivered");
    const sent = f.mail.sendNotice.mock.calls as unknown as any[][];
    expect(sent[0][1]).not.toBe(sent[1][1]);
    expect(sent.map(c => c[2])).toEqual([expect.stringContaining("80%"), expect.stringContaining("100%")]);
    for (const call of sent) {
      expect(call[3]).toContain("не блокируются и не останавливаются");
      expect(call[3]).not.toContain("не стартуют");
    }
  });
  it("at 100% does not resend the already delivered 80% notice", async () => {
    const f = fixture(60);
    f.anchor.evidence.monthlyWarning = { month: voiceDay().slice(0, 7), state: "delivered" };
    await f.budget.notify("owner");
    expect(f.mail.sendNotice).toHaveBeenCalledOnce();
    expect(f.anchor.evidence.monthlyWarning100.state).toBe("delivered");
  });
  it("never repeats either threshold after an ambiguous send", async () => {
    const f = fixture(65, true);
    await f.budget.notify("owner"); await f.budget.notify("owner");
    expect(f.mail.sendNotice).toHaveBeenCalledTimes(2);
    expect(f.anchor.evidence.monthlyWarning100.state).toBe("unknown_no_retry");
  });
  it("old-month notices do not suppress the next month's two notices", async () => {
    const f = fixture(65);
    f.anchor.evidence.monthlyWarning = f.anchor.evidence.monthlyWarning100 = { month: "2000-01", state: "delivered" };
    await f.budget.notify("owner");
    expect(f.mail.sendNotice).toHaveBeenCalledTimes(2);
  });
  it("checks owner binding before accessing Gmail", async () => {
    const f = fixture(50); vi.stubEnv("BENCHMARK_ADMIN_EMAILS", "another@example.invalid");
    await f.budget.notify("owner"); expect(f.mail.bindingFor).not.toHaveBeenCalled();
  });
});

describe("One active voice without an active-session blocker", () => {
  it("serializes replacing this owner's previous voice before creating the next; no DDL", async () => {
    const order: string[] = [];
    const query = vi.fn(async (sql: string, p: any[] = []) => {
      if (sql.includes("request_id")) return { rows: [], rowCount: 0 };
      if (sql.includes("SELECT id,agent_id")) { expect(p).toEqual(["owner"]); return { rows: [{ id: "old", agent_id: "hintfox-live-v1" }] }; }
      if (sql.includes("UPDATE")) order.push("record-ended");
      return { rows: [] };
    });
    const lifecycle = new VoiceLifecycle({ query, connect: async () => ({ query, release: vi.fn() }) } as any);
    lifecycle.register("hintfox", async () => { order.push("stop-and-reconcile"); });
    await lifecycle.start("owner", "new-request", async () => { order.push("create"); });
    expect(order).toEqual(["stop-and-reconcile", "record-ended", "create"]);
    expect(query.mock.calls.some(([sql]) => /ALTER|DROP|DELETE/.test(sql))).toBe(false);
  });
  it("a duplicate request never stops the current session", async () => {
    const close = vi.fn(), create = vi.fn();
    const query = vi.fn(async (sql: string) => ({ rows: [], rowCount: sql.includes("request_id") ? 1 : 0 }));
    const lifecycle = new VoiceLifecycle({ connect: async () => ({ query, release: vi.fn() }) } as any);
    lifecycle.register("hintfox", close);
    await expect(lifecycle.start("owner", "duplicate", create)).rejects.toMatchObject({ code: "REQUEST_ALREADY_USED" });
    expect(close).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  });
  it("closes stale sessions using maxSeconds+60, retaining the one-active index and lab boundary", async () => {
    vi.stubEnv("BENCHMARK_ADMIN_EMAILS", "owner@example.invalid");
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes("SELECT DISTINCT") ? [{ id: "owner", email: "owner@example.invalid" }] :
        sql.includes("SELECT id,agent_id") ? [{ id: "old", agent_id: "hintfox-live-v1" }] : [],
    }));
    const close = vi.fn(async () => {}), notify = vi.fn(async () => {});
    await new VoiceMonthlyMonitor({ query } as any, close, { notify } as any).tick();
    expect(close).toHaveBeenCalledWith("hintfox", "owner", "old");
    expect(query.mock.calls.some(([sql]) => sql.includes("max_seconds+60"))).toBe(true);
    expect(query.mock.calls.some(([sql]) => sql.includes("NOT (s.evidence ? 'labSeries')"))).toBe(true);
    expect(query.mock.calls.some(([sql]) => /ALTER|DROP|DELETE/.test(sql))).toBe(false);
  });
});
