import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { withTableLab } from "../../scripts/assistants-step3-fixture";
import { AssistantStore } from "./store";
describe.skipIf(process.env.ASSISTANT_DB_TESTS !== "1")("web fee ledger — existing PG/root rollback", () => {
  it("counts actual calls once, rejects replay/other owner, never changes schema", async () => {
    await withTableLab(async l => {
      const store = new AssistantStore(l.pool);
      const task = await store.accept(l.user, l.conversation, l.session, randomUUID(), "public query");
      await store.claim(task); await store.assign(task, "web");
      await store.webCharge(task, "attempt");
      await expect(store.webCharge(task, "attempt")).rejects.toThrow("WEB_LEDGER_OR_REPEAT_REJECTED");
      await store.webCharge(task, "reported", 2);
      const e = (await l.pool.query("SELECT evidence FROM chat_agata_sessions WHERE id=$1", [l.session])).rows[0].evidence;
      expect(e.webRequests[`${task.id}:1`]).toMatchObject({ state: "reported", calls: 2, microUsd: 20000 });
      await expect(store.webCharge({ ...task, user: l.other }, "reported", 0)).rejects.toThrow("WEB_LEDGER_OR_REPEAT_REJECTED");
      expect(l.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE)\b/i.test(s))).toBe(false);
    });
  }, 45000);
});
