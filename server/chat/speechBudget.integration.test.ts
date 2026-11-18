import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { ChatVoiceBudget, voiceDay } from "./voiceBudget";

describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("Dev PostgreSQL voice spending guards, no provider or mail", () => {
  const user = `__voice_test_${randomUUID()}`;
  let pool: Pool;
  beforeAll(() => {
    if (process.env.NODE_ENV !== "test") throw Error("TEST_DB_ONLY");
    pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  });
  afterAll(async () => {
    await pool.query("DELETE FROM chat_voice_requests WHERE user_id=$1", [user]);
    await pool.query("DELETE FROM chat_voice_days WHERE user_id=$1", [user]);
    await pool.end();
  });
  it("reserves duplicate submissions once across concurrent transactions and processes", async () => {
    const id = randomUUID(), other = new ChatVoiceBudget(pool);
    const first = new ChatVoiceBudget(pool);
    const outcomes = await Promise.allSettled([
      first.reserve(user, id, "same-segment", 0, "Hello!", "voice"),
      other.reserve(user, id, "same-segment", 0, "Hello!", "voice"),
    ]);
    expect(outcomes.filter(x => x.status === "fulfilled")).toHaveLength(1);
    const row = (await pool.query("SELECT reserved_micro_usd FROM chat_voice_days WHERE user_id=$1", [user])).rows[0];
    expect(row.reserved_micro_usd).toBe(480);
    await expect(other.reserve(user, randomUUID(), "same-segment", 0, "Hello!", "voice")).rejects.toThrow("VOICE_AUDIO_ALREADY_REQUESTED");
    await first.record(id, "interrupted_charge_reserved");
    expect((await first.status(user)).conservativeReservedUsd).toBe(0.00048);
  });
  it("allows one read-aloud stream across processes, blocks legacy overlap and never retries unknown audio",async()=>{
    const a=new ChatVoiceBudget(pool),b=new ChatVoiceBudget(pool);
    const id=randomUUID(),resource=`read-aloud:reply:${randomUUID()}`;
    await a.reserve(user,id,resource,0,"Hello","voice",true);
    await expect(b.reserve(user,randomUUID(),"old-voice-overlap",0,"Hello","voice")).rejects.toThrow("READ_ALOUD_BUSY");
    await expect(b.reserve(user,randomUUID(),"read-aloud:other",0,"Hello","voice",true)).rejects.toThrow("READ_ALOUD_BUSY");
    await a.record(id,"failed_unknown_charge_reserved");
    await expect(b.reserve(user,randomUUID(),resource,0,"Hello","voice",true)).rejects.toThrow("VOICE_AUDIO_ALREADY_REQUESTED");
  });
  it("cannot exceed $5 with concurrent requests and sends one stubbed alert only", async () => {
    const mail = { bindingFor: vi.fn(async () => ({ recipient: "owner@example.invalid", connection_id: "test" })),
      sendNotice: vi.fn(async () => "fake-gmail-id") };
    const a = new ChatVoiceBudget(pool, mail as any), b = new ChatVoiceBudget(pool, mail as any);
    await a.reserve(user, randomUUID(), "prefill", 0, "a".repeat(60000), "voice");
    const results = await Promise.allSettled(Array.from({ length: 4 }, (_, i) =>
      (i % 2 ? a : b).reserve(user, randomUUID(), `race-${i}`, 0, "b".repeat(1500), "voice")));
    expect(results.filter(x => x.status === "fulfilled")).toHaveLength(1);
    const status = await a.status(user);
    expect(status.conservativeReservedUsd).toBeLessThanOrEqual(5);
    expect(status.blocked).toBe(true);
    await expect(b.reserve(user, randomUUID(), "after-stop", 0, "Hi", "voice")).rejects.toThrow("VOICE_DAILY_BUDGET_REACHED");
    await Promise.all([a.notifyIfNeeded(user, "owner@example.invalid"), b.notifyIfNeeded(user, "owner@example.invalid")]);
    expect(mail.sendNotice).toHaveBeenCalledOnce();
    expect((await a.status(user)).mailStatus).toBe("delivered");
  });
  it("persists the stopped state across a fresh budget instance", async () => {
    const fresh = new ChatVoiceBudget(pool);
    expect((await fresh.status(user)).blocked).toBe(true);
    expect(voiceDay()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it("never repeats an email whose send outcome is unknown", async () => {
    await pool.query("UPDATE chat_voice_days SET alert_state='pending' WHERE user_id=$1", [user]);
    const mail = { bindingFor: vi.fn(async () => ({ recipient: "owner@example.invalid", connection_id: "test" })),
      sendNotice: vi.fn(async () => { throw Error("connection lost after send"); }) };
    const budget = new ChatVoiceBudget(pool, mail as any);
    await budget.notifyIfNeeded(user, "owner@example.invalid");
    await budget.notifyIfNeeded(user, "owner@example.invalid");
    expect(mail.sendNotice).toHaveBeenCalledOnce();
    expect((await budget.status(user)).mailStatus).toBe("unknown_no_retry");
  });
});
