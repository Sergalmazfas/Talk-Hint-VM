import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ChatRepository } from "./repository";
import { ChatService } from "./service";
import { sendMessage } from "./contracts";

describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("Explicit answer-only retries — isolated PostgreSQL", () => {
  const schema = `test_answer_retry_${randomUUID().replaceAll("-", "")}`;
  let admin: Pool, pool: Pool, repo: ChatRepository;
  beforeAll(async () => {
    if (process.env.NODE_ENV !== "test") throw Error("TEST_ONLY");
    admin = new Pool({ connectionString: process.env.DATABASE_URL });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    for (const t of ["chat_conversations", "chat_messages"])
      await admin.query(`CREATE TABLE "${schema}"."${t}" (LIKE public."${t}" INCLUDING ALL)`);
    pool = new Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema},public` });
    repo = new ChatRepository(pool);
  });
  afterAll(async () => {
    await pool?.end();
    if (admin) { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end(); }
  });
  async function fixture() {
    const user = randomUUID(), conversation = (await repo.create(user, randomUUID())).id;
    const pair = await repo.accept(user, conversation, sendMessage.parse({
      clientRequestId: randomUUID(), text: "Не повторяй запись. Объясни ответ." }), true);
    await repo.save(user, pair.reply.id, "Partial answer", "failed", "MODEL_REQUEST_FAILED",
      { usage: { toolDiagnostics: [{ tool: "table_append_rows", outcome: "unknown" }] } });
    // Keep the retry independent from real user memory/DB configuration.
    const simple = Object.create(repo) as ChatRepository;
    simple.personalHistory = () => undefined as any;
    simple.professionCard = async () => undefined;
    simple.professionScenario = async () => undefined;
    return { user, conversation, pair, simple };
  }
  it("reconciles a lost POST and simultaneous taps without duplicate generation or a new user turn", async () => {
    const f = await fixture(), request = randomUUID();
    const generate = vi.fn(async function* (_h, _a, _s, _c, _r, _v, context) {
      expect(context.answerOnly).toBe(true);
      expect(context.documentTools).toBe(false);
      expect(context.tableTools).toBe(false);
      yield { text: "Результат записи неизвестен. Повторно не записываю.", complete: true };
    });
    const backend = { saveHint: vi.fn(), reviewSecretary: vi.fn() };
    const svc = new ChatService(f.simple, { available: () => true, generate }, {} as any, backend);
    svc.documents = { batch: vi.fn() } as any;
    svc.tables = {} as any;
    const results = await Promise.all([1, 2].map(() =>
      svc.retryAnswer(f.user, f.conversation, f.pair.reply.id, request, "ru")));
    expect(results.map(r => r.reply.id)[0]).toBe(results[1].reply.id);
    await vi.waitFor(async () => expect((await repo.one(f.user, f.conversation, results[0].reply.id)).status).toBe("complete"));
    expect(generate).toHaveBeenCalledOnce();
    await svc.retryAnswer(f.user, f.conversation, f.pair.reply.id, request, "ru");
    expect(generate).toHaveBeenCalledOnce();
    expect((await repo.messages(f.user, f.conversation)).messages.filter(m => m.role === "user")).toHaveLength(1);
    expect(backend.saveHint).not.toHaveBeenCalled();
    expect(backend.reviewSecretary).not.toHaveBeenCalled();
    expect(svc.documents.batch).not.toHaveBeenCalled();
    const row = (await pool.query("SELECT usage FROM chat_messages WHERE id=$1", [results[0].reply.id])).rows[0];
    expect(row.usage).toMatchObject({ answerOnly: true, retryOf: f.pair.reply.id });
  });
  it("refuses cross-owner, changed key, stale, hidden and nonterminal targets", async () => {
    const f = await fixture(), request = randomUUID();
    await expect(repo.retryAnswer("other", f.conversation, f.pair.reply.id, request, true)).rejects.toThrow("NOT_FOUND");
    const retry = await repo.retryAnswer(f.user, f.conversation, f.pair.reply.id, request, true);
    await expect(repo.retryAnswer(f.user, f.conversation, f.pair.message.id, request, true)).rejects.toThrow("IDEMPOTENCY_CONFLICT");
    await expect(repo.retryAnswer(f.user, f.conversation, f.pair.reply.id, randomUUID(), true)).rejects.toThrow("ANSWER_RETRY_STALE");
    await expect(repo.retryAnswer(f.user, f.conversation, retry.reply.id, randomUUID(), true)).rejects.toThrow("ANSWER_RETRY_NOT_AVAILABLE");
    await pool.query(`UPDATE chat_messages SET usage='{"agataSuperseded":true}' WHERE id=$1`, [f.pair.reply.id]);
    await expect(repo.retryAnswer(f.user, f.conversation, f.pair.reply.id, randomUUID(), true)).rejects.toThrow("NOT_FOUND");
  });
  it("rejects unexpected action events even from a faulty provider before persistence", async () => {
    const f = await fixture();
    const svc = new ChatService(f.simple, { available: () => true, generate: async function* () {
      yield { action: { plan: { executor: "secretary" } } as any };
    } }, {} as any);
    const r = await svc.retryAnswer(f.user, f.conversation, f.pair.reply.id, randomUUID(), "ru");
    await vi.waitFor(async () => expect((await repo.one(f.user, f.conversation, r.reply.id)).errorCode)
      .toBe("ANSWER_ONLY_ACTION_REJECTED"));
    expect((await repo.one(f.user, f.conversation, r.reply.id)).action).toBeNull();
  });
});
