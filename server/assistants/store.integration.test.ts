import { describe, it, expect } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { AssistantStore } from "./store";

/** All writes rolled back, including nested tx via savepoints. No cleanup DELETE/DDL. */
describe.skipIf(process.env.ASSISTANT_DB_TESTS !== "1")("Assistant existing-schema durability", () => {
  it("persists/reloads, resumes once, cancels late writes, recovers without recharging, and delivers once", async () => {
    if (process.env.NODE_ENV !== "test" || process.env.REPLIT_DEPLOYMENT === "1") throw Error("DEV_TEST_ONLY");
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    const db = await pool.connect();
    await db.query("BEGIN");
    let depth = 0;
    const query = async (sql: string, params?: any[]) => {
      if (sql === "BEGIN") return db.query(`SAVEPOINT assistant_test_${++depth}`);
      if (sql === "COMMIT") return db.query(`RELEASE SAVEPOINT assistant_test_${depth--}`);
      if (sql === "ROLLBACK") return db.query(`ROLLBACK TO SAVEPOINT assistant_test_${depth--}`);
      return db.query(sql, params);
    };
    const facade = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
    try {
      const user = "assistant_test_" + randomUUID(), conversation = randomUUID(), session = randomUUID();
      await db.query(`INSERT INTO chat_conversations(id,user_id,client_request_id,input_hash,title)
        VALUES($1,$2,$3,'test','Assistant rollback test')`, [conversation, user, randomUUID()]);
      const store = new AssistantStore(facade);
      const a = await store.accept(user, conversation, session, "delegation-a", "Prepare a card");
      expect((await new AssistantStore(facade).get(user, conversation, a.id))?.state).toBe("accepted");
      expect((await store.accept(user, conversation, session, "delegation-a", "Prepare a card")).id).toBe(a.id);
      expect(await store.get("other", conversation, a.id)).toBeUndefined();
      expect(await store.claim(a)).toBe(true);
      expect(await store.claim(a)).toBe(false);
      expect(await store.finish(a, "Which phone number?")).toBe(true);
      const resumed = await store.accept(user, conversation, session, "delegation-b", "Use the known number");
      expect(resumed.id).toBe(a.id); expect(resumed.generation).toBe(2);
      expect(resumed.questionsAsked).toBe(1);
      expect((await store.accept(user, conversation, session, "delegation-b", "same replay")).generation).toBe(2);
      expect(await store.claim(resumed)).toBe(true);
      await store.cancel(resumed);
      expect(await store.finish(resumed, "late")).toBe(false);
      const first = await store.delivery(user, conversation, session);
      expect(first?.task.state).toBe("cancelled");
      expect(await store.delivery(user, conversation, "reconnected-session")).toBeUndefined();
      const next = await store.accept(user, conversation, session, "delegation-c", "Another card");
      await store.claim(next);
      await db.query("UPDATE chat_messages SET lease_until=now()-interval '1 second' WHERE id=$1", [next.id]);
      expect(await store.recover()).toEqual([]);
      expect((await store.get(user, conversation, next.id))?.state).toBe("failed");
    } finally { await db.query("ROLLBACK"); db.release(); await pool.end(); }
  });
});
