import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { MonthlyVoiceBudget, voiceDay } from "../chat/voiceMonthly";

// Real PostgreSQL JSONB/operator test, not an in-memory substitute. Entirely
// rolled back: no production URL, schema changes, emails or DELETE cleanup.
it.skipIf(!process.env.DATABASE_URL || process.env.REPLIT_DEPLOYMENT === "1")(
  "shares the existing month and atomically upgrades an unknown Hint receipt exactly once", async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    const db = await pool.connect();
    const user = randomUUID(), id = randomUUID(), call = "CA" + randomUUID().replace(/-/g, "");
    try {
      await db.query("BEGIN");
      await db.query("INSERT INTO users(id,email) VALUES($1,$2)", [user, `${user}@hint-eager.invalid`]);
      await db.query(`INSERT INTO calls(id,user_id,call_sid,from_number,to_number,direction,status,metadata)
        VALUES($1,$2,$3,'synthetic','synthetic','outgoing','completed','{"preserve":true}')`, [id, user, call]);
      const b = new MonthlyVoiceBudget(db as any);
      const attempt = randomUUID();
      await b.recordHintCharge(user, call, attempt, {
        microUsd: 500_000, estimated: true, model: "gpt-realtime-2.1", cancelled: false,
      });
      expect(await b.status(user, db)).toMatchObject({ estimatedMicroUsd: 500_000, actualMicroUsd: 0, blocked: false });
      const measured = { microUsd: 120, estimated: true, evidenceRank: 10,
        observation: { outputTokens: 2, outputBytes: 10 }, model: "gpt-realtime-2.1", cancelled: false };
      expect(await b.recordHintCharge(user, call, attempt, measured)).toBe(true);
      expect(await b.recordHintCharge(user, call, attempt, { ...measured, cancelled: true })).toBe(true);
      expect(await b.recordHintCharge(user, call, attempt, measured)).toBe(false);
      expect(await b.recordHintCharge(user, call, attempt, { ...measured, microUsd: 144,
        observation: { outputTokens: 1, outputBytes: 15 } })).toBe(true);
      expect(await b.recordHintCharge(user, call, attempt, measured)).toBe(false);
      expect(await b.status(user, db)).toMatchObject({ estimatedMicroUsd: 144, actualMicroUsd: 0 });
      await b.recordHintCharge(user, call, attempt, {
        microUsd: 100, estimated: false, model: "gpt-realtime-2.1", cancelled: true,
      });
      await b.recordHintCharge(user, call, attempt, {
        microUsd: 1, estimated: false, model: "gpt-realtime-2.1", cancelled: true,
      });
      expect(await b.status(user, db)).toMatchObject({ estimatedMicroUsd: 0, actualMicroUsd: 100 });
      expect(await b.recordHintCharge(user, call, attempt, measured)).toBe(false);
      const metadata = (await db.query("SELECT metadata FROM calls WHERE id=$1", [id])).rows[0].metadata;
      expect(metadata.preserve).toBe(true);
      expect(metadata.hintVoiceCosts[attempt]).toMatchObject({ month: voiceDay().slice(0, 7),
        microUsd: 100, estimated: false, cancelled: true });
      expect(await b.recordHintCharge("another-owner", call, randomUUID(), {
        microUsd: 100, estimated: false, model: "gpt-realtime-2.1", cancelled: false,
      })).toBe(false);
    } finally { await db.query("ROLLBACK"); db.release(); await pool.end(); }
  });
