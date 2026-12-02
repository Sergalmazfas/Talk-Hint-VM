import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { HintFoxStore } from "./store";
import { AgataStore } from "../agata/store";
import { ChatRepository } from "../repository";
import { revision } from "./policy";
import { quoteModelRound } from "../roundMeter";
import { VoiceLifecycle } from "../voiceLifecycle";

describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("HintFox shared Dev PG ledger, no paid providers", () => {
  const user = `__hintfox_test_${randomUUID()}`, other = `__hintfox_other_${randomUUID()}`;
  let pool: Pool, store: HintFoxStore, agata: AgataStore, conversation: string;
  const input = () => ({ clientRequestId: randomUUID(), language: "ru", consent: { budgetRevision: revision() } });
  beforeAll(async () => {
    if (process.env.NODE_ENV !== "test" || process.env.REPLIT_DEPLOYMENT === "1") throw Error("TEST_DEV_DB_ONLY");
    vi.stubEnv("CHAT_AGATA_DAILY_USD", "5");
    pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, max: 4 });
    await pool.query("SELECT id FROM chat_agata_sessions WHERE user_id=$1 LIMIT 1", [user]);
    store = new HintFoxStore(pool); agata = new AgataStore(pool);
    conversation = (await new ChatRepository(pool).create(user, randomUUID())).id;
  });
  beforeEach(async () => {
    await pool.query("DELETE FROM chat_agata_sessions WHERE user_id=$1", [user]);
    await pool.query("DELETE FROM chat_messages WHERE user_id=$1", [user]);
  });
  afterAll(async () => {
    if (pool) {
      await pool.query("DELETE FROM chat_agata_sessions WHERE user_id=$1", [user]);
      await pool.query("DELETE FROM chat_messages WHERE user_id=$1", [user]);
      await pool.query("DELETE FROM chat_conversations WHERE user_id=$1", [user]);
      await pool.end();
    }
    vi.unstubAllEnvs();
  });
  it("serializes concurrent Agata vs HintFox across independent store instances", async () => {
    const results = await Promise.allSettled([
      store.prepare(user, conversation, input()), new AgataStore(pool).admit(user, conversation, randomUUID(), "agent_fixture", "ru"),
    ]);
    expect(results.filter(v => v.status === "fulfilled")).toHaveLength(1);
    expect(Number((await pool.query("SELECT count(*) AS n FROM chat_agata_sessions WHERE user_id=$1", [user])).rows[0].n)).toBe(1);
  });
  it("keeps one request single-use and binds the token to owner and expiry", async () => {
    const i = input(), s = await store.prepare(user, conversation, i);
    await expect(store.prepare(user, conversation, i)).rejects.toThrow("REQUEST_ALREADY_USED");
    await expect(store.consume(other, s.token)).rejects.toThrow("TOKEN_EXPIRED_OR_USED");
    await store.consume(user, s.token);
    await expect(new HintFoxStore(pool).consume(user, s.token)).rejects.toThrow("TOKEN_EXPIRED_OR_USED");
    await expect(agata.own(user, s.id)).rejects.toThrow("NOT_FOUND");
  });
  it("keeps production-v2 evidence with monthly policy on this synthetic Dev database only", async () => {
    // No production connection: the existing synthetic-user pool was opened in beforeAll.
    vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("CHAT_AGATA_DAILY_USD", "50");
    try {
      const b = await store.budget(user);
      expect(b.limitMicroUsd).toBe(60_000_000);
      const s = await store.prepare(user, conversation, { ...input(), contractVersion: 2 });
      const row = await store.consume(user, s.token);
      expect(row.evidence.contractVersion).toBe(2);
      await expect(store.consume(user, s.token)).rejects.toThrow("TOKEN_EXPIRED_OR_USED");
      await store.markAttempt(user, s.id); await store.finish(user, s.id, "lost", null);
      expect(await store.budget(user)).toMatchObject({ blockedByUnknown: false, blocked: false });
      await expect(agata.admit(user, conversation, randomUUID(), "agent_fixture", "en"))
        .resolves.toHaveProperty("id");
    } finally {
      vi.stubEnv("NODE_ENV", "test"); vi.stubEnv("CHAT_AGATA_DAILY_USD", "5");
    }
  });
  it("frees only expired never-attempted preparation", async () => {
    const s = await store.prepare(user, conversation, input());
    await pool.query(`UPDATE chat_agata_sessions SET evidence=evidence||'{"expiresAt":"2000-01-01T00:00:00Z"}'::jsonb
      WHERE user_id=$1 AND id=$2`, [user, s.id]);
    expect((await store.refreshBudget(user)).activeSession).toBeNull();
    expect((await store.own(user, s.id)).reserve_micro_usd).toBe(0);
    await expect(store.consume(user, s.token)).rejects.toThrow("TOKEN_EXPIRED_OR_USED");
  });
  it("does not carry an old-month unknown as an individual startup block", async () => {
    const s = await store.prepare(user, conversation, input());
    await store.consume(user, s.token); await store.markAttempt(user, s.id);
    await store.finish(user, s.id, "lost", null);
    await pool.query("UPDATE chat_agata_sessions SET day='2000-01-01' WHERE user_id=$1 AND id=$2", [user, s.id]);
    expect(await new HintFoxStore(pool).budget(user)).toMatchObject({ blockedByUnknown: false, remainingMicroUsd: 60_000_000 });
    await expect(agata.admit(user, conversation, randomUUID(), "agent_fixture", "en")).resolves.toHaveProperty("id");
  });
  it("both admissions count settled HintFox costs", async () => {
    const s = await store.prepare(user, conversation, input());
    await store.consume(user, s.token); await store.markAttempt(user, s.id);
    await store.finish(user, s.id, "normal", 60);
    expect((await store.budget(user)).occupiedMicroUsd).toBe(50000);
    expect((await agata.budget(user, s.budget.day)).committedUsd).toBe(0.05);
    const a = await agata.admit(user, conversation, randomUUID(), "agent_fixture", "ru");
    expect(a.seconds).toBe(300);
  });
  it("shared monthly total blocks a new Agata start but never money-stops ongoing model rounds", async () => {
    const s = await store.prepare(user, conversation, input());
    await store.consume(user, s.token); await store.markAttempt(user, s.id); await store.finish(user, s.id, "normal", 60);
    // Artificial fixture balance, NOT a provider receipt or a real user's spend.
    await pool.query(`UPDATE chat_agata_sessions SET evidence=evidence||'{"providerSeconds":72000}'::jsonb WHERE user_id=$1 AND id=$2`, [user, s.id]);
    await expect(agata.admit(user, conversation, randomUUID(), "agent_fixture", "ru")).rejects.toThrow("VOICE_MONTHLY_LIMIT_REACHED");
    await pool.query(`UPDATE chat_agata_sessions SET evidence=evidence||'{"providerSeconds":36000}'::jsonb WHERE user_id=$1 AND id=$2`, [user, s.id]);
    const a = await agata.admit(user, conversation, randomUUID(), "agent_fixture", "ru");
    await agata.active(a.id, "call_fixture");
    await pool.query(`UPDATE chat_agata_sessions SET evidence=evidence||'{"providerSeconds":72000}'::jsonb WHERE user_id=$1 AND id=$2`, [user, s.id]);
    const quote = quoteModelRound({ model: "gpt-6-sol", max_output_tokens: 6000, input: [{ role: "user", content: "Hello" }] });
    await expect(agata.modelMeter(user, conversation, a.id).reserve(quote)).resolves.toBeTruthy();
  });
  it("new starts replace the old voice serially without dropping the one-active index", async () => {
    const gate = new VoiceLifecycle(pool);
    gate.register("hintfox", async (u, id) => store.finish(u, id, "user", null));
    // More taps than the four available connections: waiting must not exhaust PG.
    const sessions = await Promise.all(Array.from({ length: 8 }, () => {
      const i = input();
      return gate.start(user, i.clientRequestId, () => store.prepare(user, conversation, i));
    }));
    expect(sessions).toHaveLength(8);
    expect(Number((await pool.query("SELECT count(*) AS n FROM chat_agata_sessions WHERE user_id=$1 AND state<>'ended'", [user])).rows[0].n)).toBe(1);
  });
  it("deduplicates captions and exposes source after reloading normal chat", async () => {
    const s = await store.prepare(user, conversation, input()), row = await store.own(user, s.id);
    const segment = { id: randomUUID(), role: "user", text: "Test caption only" };
    const [a, b] = await Promise.all([store.saveMessage(row, segment), new HintFoxStore(pool).saveMessage(row, segment)]);
    expect(a).toEqual(b);
    const messages = await new ChatRepository(pool).messages(user, conversation);
    expect(messages.messages).toHaveLength(1);
    expect(messages.messages[0]).toMatchObject({ text: segment.text, voiceSource: {
      persona: "hintfox", sessionId: s.id, segmentId: segment.id, playback: "unverified" } });
    await expect(store.saveMessage({ ...row, user_id: other }, segment)).rejects.toThrow("NOT_FOUND");
  });
  it("persists null Agata/HintFox timing with dedup and ownership validation", async () => {
    const s = await store.prepare(user, conversation, input()), id = randomUUID();
    const value = { measurementId: id, sessionId: s.id, persona: "hintfox", segmentId: null,
      method: "device_signal_estimate_v1", speechEndMonoMs: 1000000000, firstRenderMonoMs: null,
      outputLatencyMs: null, delayMs: null, association: "unavailable", reason: "no_render_hook",
      route: "unknown", interrupted: false };
    await store.latency(user, value); await store.latency(user, value);
    const row = await store.own(user, s.id);
    expect(row.evidence.latency).toHaveLength(1); expect(row.evidence.latency[0].delayMs).toBeNull();
    await expect(store.latency(other, value)).rejects.toThrow("NOT_FOUND");
    await expect(store.latency(user, { ...value, persona: "agata" })).rejects.toThrow("NOT_FOUND");
  });
  it("bounds context and filters hidden/admin/superseded messages", async () => {
    const s = await store.prepare(user, conversation, input()), row = await store.own(user, s.id);
    const m = await store.saveMessage(row, { id: randomUUID(), role: "user", text: "Private admin fixture" });
    await pool.query(`UPDATE chat_messages SET usage=usage||'{"visibility":"admin"}'::jsonb WHERE user_id=$1 AND id=$2`, [user, m.id]);
    await store.saveMessage(row, { id: randomUUID(), role: "assistant", text: "Visible fixture" });
    const context = await store.context(user, conversation);
    expect(context.history).toEqual([{ role: "assistant", text: "Visible fixture" }]);
    await expect(store.context(other, conversation)).rejects.toThrow("NOT_FOUND");
  });
});
