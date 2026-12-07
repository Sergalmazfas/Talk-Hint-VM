import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { withTableLab, appendLabMessage } from "../../scripts/assistants-step3-fixture";
import { AssistantStore } from "./store";
import { UserMemory } from "../chat/memory/store";
import { ChatRepository } from "../chat/repository";

describe.skipIf(process.env.ASSISTANT_DB_TESTS !== "1")("HintFox memory — existing PG schema/root rollback", () => {
  it("publishes existing Save DTO; rejects stale/wrong case; cancel unchanged and button Save applies once", async () => {
    await withTableLab(async l => {
      const store = new AssistantStore(l.pool), memory = new UserMemory(l.pool), repo = new ChatRepository(l.pool);
      await l.pool.query("UPDATE users SET user_context=$2 WHERE id=$1", [l.user, "Truck 101; VIN KEEP0007"]);
      const source = await appendLabMessage(l.pool, l.user, l.conversation, "Запомни номер трака 802", []);
      const prepare = async () => {
        const task = await store.accept(l.user, l.conversation, l.session, randomUUID(), "Запомни номер трака 802");
        await store.claim(task); await store.assign(task, "memory"); return task;
      };
      const input = { operation: "set_description", description: "Truck 802; VIN KEEP0007",
        source: { kind: "user", id: source, quote: "номер трака 802", certainty: "confirmed" } };
      const t = await prepare();
      await expect(memory.propose(l.user, l.conversation, t.id, source, input, 90)).rejects.toThrow("MEMORY_REPLY_NOT_READY");
      await expect(memory.propose(l.user, l.conversation, t.id, source, input)).rejects.toThrow("MEMORY_REPLY_NOT_READY");
      const action = await memory.propose(l.user, l.conversation, t.id, source, input, t.generation);
      await store.finish(t, "Only Save", undefined, false, true, action);
      const message = (await repo.messages(l.user, l.conversation, undefined, false)).messages.find(m => m.id === t.id)!;
      expect(message.memoryAction?.status).toBe("proposed");
      const raw = async () => (await l.pool.query("SELECT user_context FROM users WHERE id=$1", [l.user])).rows[0].user_context;
      expect(await raw()).toContain("101"); // proposal, natural-language yes and case delivery are not Save.
      await appendLabMessage(l.pool, l.user, l.conversation, "Да", []);
      expect(await raw()).toContain("101");
      await memory.decide(l.user, l.conversation, t.id, action.memoryHash, "cancel");
      expect(await raw()).toContain("101");
      const next = await prepare();
      const a = await memory.propose(l.user, l.conversation, next.id, source, input, next.generation);
      await store.finish(next, "Only Save", undefined, false, true, a);
      await expect(memory.decide(l.other, l.conversation, next.id, a.memoryHash, "save")).rejects.toThrow();
      await memory.decide(l.user, l.conversation, next.id, a.memoryHash, "save");
      expect(await raw()).toBe("Truck 802; VIN KEEP0007");
      expect(l.sql.some(s => /^\s*(ALTER|DROP|DELETE|CREATE)\b/i.test(s))).toBe(false);
    });
  }, 45000);
});
