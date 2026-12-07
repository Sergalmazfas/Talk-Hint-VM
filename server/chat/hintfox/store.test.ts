import { afterEach, describe, expect, it, vi } from "vitest";
import { HintFoxStore } from "./store";
import { AgataStore } from "../agata/store";
import { digest } from "../agata/policy";
import { VOICE_MONTHLY_LIMIT } from "../voiceMonthly";
import { dayKey, LEDGER_AGENT, revision } from "./policy";
import { randomUUID } from "node:crypto";

/** Offline SQL boundary fixtures, NOT a claim of PostgreSQL integration testing. */
function fixture(handler: (sql: string, args: any[]) => any) {
  const query = vi.fn(async (sql: string, args: any[] = []) => {
    const result = handler(sql, args);
    return result ?? { rows: [], rowCount: 0 };
  }), release = vi.fn(), pool = { query, connect: vi.fn(async () => ({ query, release })) };
  return { query, release, pool, store: new HintFoxStore(pool as any) };
}
afterEach(() => vi.unstubAllEnvs());
describe("Shared ledger admission and settlement", () => {
  it("persists only the first sanitized provider error, scoped to this owner's HintFox", async () => {
    const f = fixture(() => undefined);
    await f.store.recordProviderError("owner", "session", "server_error", "Try again; Bearer private-key");
    const [sql, args] = f.query.mock.calls[0];
    expect(sql).toContain("NOT (evidence ? 'providerError')");
    expect(args.slice(0, 3)).toEqual(["owner", "session", LEDGER_AGENT]);
    expect(JSON.parse(args[3]).providerError).toMatchObject({ code: "server_error",
      message: "Try again; [credential]", textRedacted: true });
  });
  it("uses the approved $60 monthly threshold independently of the retired daily setting", () => {
    expect(VOICE_MONTHLY_LIMIT).toBe(60_000_000);
  });
  it("does not copy balances; includes Retell, model and HintFox rows", async () => {
    const rows = [{ id: "old", agent_id: "retell", day: dayKey(), state: "ended", provider_cost: { combined_cost: 150 }, evidence: {} },
      { id: "fox", agent_id: LEDGER_AGENT, day: dayKey(), state: "ended",
        evidence: { providerAttempted: true, providerSeconds: 240 } }];
    const f = fixture(sql => sql.includes("SELECT id,agent_id") ? { rows } : undefined);
    const b = await f.store.budget("owner");
    expect(b.occupiedMicroUsd).toBe(1700000); expect(b.remainingMicroUsd).toBe(58300000);
    expect(f.query).toHaveBeenCalledWith(expect.stringContaining("chat_agata_sessions"), ["owner", dayKey().slice(0,7) + "-%"]);
  });
  it("reports unknown as an estimate, not an individual startup block", async () => {
    const f = fixture(sql => sql.includes("SELECT id,agent_id") ? { rows: [{ id: "old", agent_id: LEDGER_AGENT,
      day: dayKey(), state: "unknown", max_seconds: 300, evidence: { providerAttempted: true } }] } : undefined);
    expect(await f.store.budget("owner")).toMatchObject({ blockedByUnknown: false, estimatedMicroUsd: 300000,
      activeSession: null });
  });
  it("preserves unknown model commitments in settled Agata rows", async () => {
    const f = fixture(sql => sql.includes("SELECT id,agent_id") ? { rows: [{ day: dayKey(), state: "ended",
      reserve_micro_usd: 123, evidence: { modelRounds: { a: { state: "usage_unavailable" } } } }] } : undefined);
    expect((await f.store.budget("owner")).blockedByUnknown).toBe(false);
  });
  it("requires conversation ownership before inserting a hold", async () => {
    const f = fixture(() => undefined);
    await expect(f.store.prepare("other", randomUUID(), { clientRequestId: randomUUID(), language: "ru",
      consent: { budgetRevision: revision() } })).rejects.toThrow("NOT_FOUND");
    expect(f.query.mock.calls.some(([sql]) => sql.startsWith("INSERT"))).toBe(false);
    expect(f.query).toHaveBeenCalledWith("ROLLBACK");
    expect(f.release).toHaveBeenCalledOnce();
  });
  it("serializes on the exact Agata lock and stores only hashed tickets", async () => {
    const f = fixture(sql => sql.startsWith("SELECT id FROM chat_conversations") ? { rowCount: 1, rows: [{ id: "c" }] }
      : sql.includes("SELECT id,agent_id") ? { rows: [] } : undefined);
    const result = await f.store.prepare("owner", randomUUID(), { clientRequestId: randomUUID(),
      language: "en", consent: { budgetRevision: revision() } });
    expect(f.query).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(hashtextextended($1,66218))", ["owner"]);
    const insert = f.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO chat_agata_sessions"))!;
    expect(insert[1][4]).toBe(digest(result.token));
    expect(insert[1][4]).not.toBe(result.token); expect(insert[1][8]).toBe(0);
    expect(insert[1][6]).toBe(LEDGER_AGENT);
    expect(JSON.parse(insert[1][9])).toMatchObject({ persona: "hintfox", providerAttempted: false,
      phase: "prepared", modelBudgetRevision: 2, languageDetection: "auto" });
    expect(JSON.parse(insert[1][9])).not.toHaveProperty("language");
    expect(JSON.parse(insert[1][9])).not.toHaveProperty("voiceLanguage");
    expect(result.budget.reservedSessionMicroUsd).toBe(0);
  });
  it("admits beyond the monthly notification threshold without a provider attempt", async () => {
    const f = fixture(sql => sql.startsWith("SELECT id FROM chat_conversations") ? { rows: [{}], rowCount: 1 }
      : sql.includes("SELECT id,agent_id") ? { rows: [{ agent_id: "retell", state: "ended", evidence: {},
        provider_cost: { combined_cost: 6000 } }] } : undefined);
    await expect(f.store.prepare("owner", randomUUID(), { clientRequestId: randomUUID(), language: "ru",
      consent: { budgetRevision: revision() } })).resolves.toHaveProperty("id");
    expect(f.query.mock.calls.some(([sql]) => sql.startsWith("INSERT"))).toBe(true);
  });
  it("rejects reuse even with plenty of budget; never reissues ticket", async () => {
    const f = fixture(sql => sql.startsWith("SELECT id FROM chat_conversations") ? { rows: [{}], rowCount: 1 }
      : sql.startsWith("SELECT id FROM chat_agata_sessions") ? { rows: [{ id: "old" }], rowCount: 1 } : undefined);
    await expect(f.store.prepare("owner", "c", { clientRequestId: randomUUID(), language: "ru",
      consent: { budgetRevision: revision() } })).rejects.toThrow("REQUEST_ALREADY_USED");
  });
  it("does not require the retired settings consent or revision", async () => {
    const f = fixture(sql => sql.startsWith("SELECT id FROM chat_conversations") ? { rows: [{}], rowCount: 1 } : undefined);
    await expect(f.store.prepare("owner", "c", { clientRequestId: randomUUID(), language: "ru",
      consent: { budgetRevision: "0".repeat(64) } })).resolves.toHaveProperty("id");
  });
  it("ticket consumption and upstream admission require unexpired owner-bound phases", async () => {
    const f = fixture(() => undefined);
    await expect(f.store.consume("owner", "x")).rejects.toThrow("TOKEN_EXPIRED_OR_USED");
    await expect(f.store.consume("owner", "x".repeat(43))).rejects.toThrow("TOKEN_EXPIRED_OR_USED");
    expect(f.query).toHaveBeenCalledWith(expect.stringContaining("evidence->>'phase'='prepared'"),
      ["owner", digest("x".repeat(43)), LEDGER_AGENT]);
    await expect(f.store.markAttempt("owner", randomUUID())).rejects.toThrow("TOKEN_EXPIRED_OR_USED");
    expect(f.query.mock.calls.some(([sql]) => sql.includes("evidence->>'phase'='attached'"))).toBe(true);
  });
  it.each([
    { attempted: false, seconds: null, state: "ended", cost: 0 },
    { attempted: true, seconds: null, state: "ended", cost: 300000 },
    { attempted: true, seconds: NaN, state: "ended", cost: 300000 },
    { attempted: true, seconds: 321, state: "ended", cost: 267500 },
    { attempted: true, seconds: 12, state: "ended", cost: 10000 },
    { attempted: true, seconds: 0, state: "ended", cost: 0 },
  ])("settles conservatively $attempted / $seconds", async scenario => {
    const f = fixture(sql => sql.startsWith("SELECT * FROM chat_agata_sessions") ? {
      rows: [{ state: "active", reserve_micro_usd: 266667, evidence: { providerAttempted: scenario.attempted } }] } : undefined);
    await f.store.finish("owner", "id", "stop", scenario.seconds);
    const update = f.query.mock.calls.find(([sql]) => sql.includes("SET state=$3"))!;
    expect(update[1][2]).toBe(scenario.state); expect(update[1][3]).toBe(scenario.cost);
  });
  it("expired preparations are freed only when no upstream admission happened", async () => {
    const f = fixture(() => undefined); await f.store.refreshBudget("owner");
    const sql = f.query.mock.calls.find(([sql]) => sql.includes("prepared_expired"))![0];
    expect(sql).toContain("('prepared','attached')"); expect(sql).toContain("state='admitting'");
    expect(sql).not.toContain("'connecting'");
  });
  it("replaces an estimate with a late receipt and preserves the original close reason", async () => {
    const current: any = { state: "ended", end_reason: "audio_interrupted",
      evidence: { providerAttempted: true, usageKind: "estimated" } };
    const f = fixture((sql, p) => {
      if (sql.startsWith("SELECT * FROM chat_agata_sessions")) return { rows: [current] };
      if (sql.includes("SET state=$3")) current.evidence = { ...current.evidence, ...JSON.parse(p[5]) };
    });
    await f.store.finish("owner", "id", "provider_receipt", 0);
    await f.store.finish("owner", "id", "provider_receipt", 0);
    const updates = f.query.mock.calls.filter(([sql]) => sql.includes("SET state=$3"));
    expect(updates).toHaveLength(1);
    expect(updates[0][1].slice(2,5)).toEqual(["ended", 0, "audio_interrupted"]);
  });
  it("Agata cannot operate on a HintFox ID", async () => {
    const store = new AgataStore({ query: async () => ({ rows: [{ agent_id: LEDGER_AGENT }] }) } as any);
    await expect(store.own("owner", "fox")).rejects.toThrow("NOT_FOUND");
  });
  it("stores captions under a per-conversation sequence without model dispatch", async () => {
    const f = fixture(sql => sql.startsWith("SELECT next_sequence") ? { rows: [{ next_sequence: 9 }] } : undefined);
    const result = await f.store.saveMessage({ user_id: "owner", conversation_id: "c", id: "session" },
      { id: "segment", role: "user", text: "Hi" });
    expect(result.sequence).toBe(9);
    const insert = f.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO chat_messages"))!;
    expect(insert[1][4]).toBe("hintfox:session:segment");
    expect(JSON.parse(insert[1][8])).toMatchObject({ source: "hintfox_voice", playback: "unverified" });
  });
  it("duplicate caption returns existing message and consumes no sequence", async () => {
    const f = fixture(sql => sql.startsWith("SELECT next_sequence") ? { rows: [{ next_sequence: 9 }] }
      : sql.includes("SELECT id,sequence") ? { rows: [{ id: "existing", sequence: 8 }] } : undefined);
    expect(await f.store.saveMessage({ user_id: "owner", conversation_id: "c", id: "session" },
      { id: "segment", role: "user", text: "Hi" })).toEqual({ id: "existing", sequence: 8 });
    expect(f.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO chat_messages"))).toBe(false);
  });
});
