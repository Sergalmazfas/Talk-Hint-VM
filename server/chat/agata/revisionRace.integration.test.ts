import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AgataBridge } from "./bridge";
import { ChatRepository } from "../repository";
import { ChatError, sendMessage } from "../contracts";

// Actual repository visibility/transactions, fake transport/model, private tables.
// No user, provider, phone, email, production route or budget is used.
describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("Agata revised-turn admission — isolated PostgreSQL", () => {
  const schema = `test_agata_revision_${randomUUID().replaceAll("-", "")}`;
  let admin: Pool, pool: Pool, repo: ChatRepository;
  beforeAll(async () => {
    if (process.env.NODE_ENV !== "test") throw Error("TEST_ONLY");
    admin = new Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    for (const table of ["chat_conversations", "chat_messages"])
      await admin.query(`CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`);
    pool = new Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema},public` });
    repo = new ChatRepository(pool);
  });
  afterAll(async () => {
    await pool?.end();
    if (admin) { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); }
  });
  it("keeps a third revision alive when replacement ownership admission is delayed", async () => {
    const user = randomUUID(), conv = (await repo.create(user, randomUUID())).id;
    const old = await repo.accept(user, conv, sendMessage.parse({
      clientRequestId: randomUUID(), mode: "voice", text: "Том это мой" }), true);
    await repo.save(user, old.reply.id, "", "failed", "GENERATION_INTERRUPTED");
    const socket = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), close: vi.fn() });
    const state: any = { joined: true, replyId: old.reply.id, userMessageId: old.message.id,
      userTurnCount: 1, language: "ru" };
    const row = { id: randomUUID(), user_id: user, conversation_id: conv,
      created_at: new Date(), max_seconds: 300, evidence: state };
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    const store: any = { own: async () => { if (++reads === 2) await delayed; return row; },
      evidence: async (_id: string, patch: object) => Object.assign(state, patch),
      played: vi.fn(), modelMeter: vi.fn(), settle: async () => true, unknown: vi.fn() };
    const chat: any = { repo, send: vi.fn(async (_u, _c, input) => {
      const pair = await repo.accept(user, conv, sendMessage.parse(input), true);
      await repo.save(user, pair.reply.id, "Уточни время прибытия.", "complete");
      return pair;
    }), cancelVoice: async (_u, _c, id) => repo.one(user, conv, id) };
    const provider: any = { stop: vi.fn(), get: async () => ({}) };
    const bridge = new AgataBridge(socket as any, row, chat, store, provider);
    try {
      await bridge.event({ interaction_type: "response_required", response_id: 1,
        transcript: [{ role: "user", content: "Том это мой диспетчер" }] });
      await expect(repo.one(user, conv, old.reply.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await bridge.event({ interaction_type: "response_required", response_id: 2,
        transcript: [{ role: "user", content: "Том это мой диспетчер, сообщи время" }] });
      release();
      await vi.waitFor(() => expect(chat.send).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(socket.send.mock.calls.some(([s]) =>
        JSON.parse(s).content === "Уточни время прибытия.")).toBe(true));
      expect(chat.send.mock.calls[0][2].text).toBe("Том это мой диспетчер, сообщи время");
      expect((await repo.messages(user, conv)).messages.map(m => m.text)).toEqual([
        "Том это мой диспетчер, сообщи время", "Уточни время прибытия.",
      ]);
      expect(provider.stop).not.toHaveBeenCalled();
    } finally { release(); await bridge.finish("user_closed"); }
  });
  it("does not turn a genuinely missing reply into a recoverable revision", async () => {
    const user = randomUUID(), conv = (await repo.create(user, randomUUID())).id;
    await expect(repo.one(user, conv, randomUUID())).rejects.toBeInstanceOf(ChatError);
    await expect(repo.one("another-owner", conv, randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
