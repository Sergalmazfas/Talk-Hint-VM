import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { UserMemory, memoryDigest } from "./store";
import { cardInput, descriptionInput, MEMORY_TTL_MS } from "./contracts";
import { ChatRepository } from "../repository";
import { PersonalHistory } from "../personalHistory";
import { sendMessage } from "../contracts";

describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("confirmed user memory — real Dev PG, no providers", () => {
  const user = randomUUID(), other = randomUUID();
  let pool: Pool, memory: UserMemory, repo: ChatRepository;
  const card = (scope = "work") => ({ title: "Fixture card", body: "Known fact", profileScope: scope, cardType: "company", sortOrder: 0 });
  const source = { kind: "user", quote: "unit 25", certainty: "confirmed" };
  const readSignal = () => new AbortController().signal;
  async function pair(owner = user, text = "Теперь я трак-драйвер, unit 25, MC 00123, USDOT 00456") {
    const conversation = (await repo.create(owner, randomUUID())).id;
    const p = await repo.accept(owner, conversation, sendMessage.parse({ clientRequestId: randomUUID(), text }), true);
    return { conversation, reply: p.reply.id, sourceMessage: p.message.id };
  }
  async function proposed(input: any, owner = user) {
    const p = await pair(owner);
    const action = await memory.propose(owner, p.conversation, p.reply, p.sourceMessage, { source, ...input });
    await repo.save(owner, p.reply, "Memory proposal", "complete", null, { memoryAction: action });
    return { ...p, action };
  }
  const save = (p: Awaited<ReturnType<typeof proposed>>, owner = user) =>
    memory.decide(owner, p.conversation, p.reply, p.action.memoryHash, "save");
  const list = async () => {
    const conversation = (await repo.create(user, randomUUID())).id;
    return memory.list(user, conversation, {});
  };
  beforeAll(async () => {
    if (process.env.NODE_ENV !== "test") throw Error("Dev fixture only");
    pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
    memory = new UserMemory(pool); repo = new ChatRepository(pool);
    await pool.query("INSERT INTO users(id,email,user_context) VALUES($1,$2,'Original description'),($3,$4,'Other private')",
      [user, `${user}@example.invalid`, other, `${other}@example.invalid`]);
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    if (!pool) return;
    for (const table of ["user_memory_proposals", "user_memory_versions", "user_memory_states", "chat_messages", "chat_conversations", "knowledge_cards"])
      await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::varchar[])`, [[user, other]]);
    await pool.query("DELETE FROM users WHERE id=ANY($1::varchar[])", [[user, other]]);
    await pool.end();
  });
  it("uses independent canonical hash and 24-hour TTL", async () => {
    expect(memoryDigest({ b: 1, a: 2 })).toBe(memoryDigest({ a: 2, b: 1 }));
    const p = await proposed({ operation: "set_card", card: card() });
    expect(Date.parse(p.action.expiresAt) - Date.parse(p.action.createdAt)).toBe(MEMORY_TTL_MS);
    expect(p.action.memoryHash).toMatch(/^[a-f0-9]{64}$/);
    expect((await pool.query("SELECT id FROM knowledge_cards WHERE user_id=$1 AND id=$2",
      [user, p.action.patches[0].id])).rowCount).toBe(0);
  });
  it("reads all own scopes, never another user's card, without saving proposals", async () => {
    for (const scope of ["personal", "work", "shared"]) await memory.editCard(user, undefined, card(scope));
    await memory.editCard(other, undefined, { ...card(), body: "OTHER_PRIVATE" });
    const records = await list();
    expect(new Set(records.cards.map(c => c.content.profileScope))).toEqual(new Set(["personal", "work", "shared"]));
    expect(JSON.stringify(records)).not.toContain("OTHER_PRIVATE");
    expect(records.profile.state.source).toBeNull();
  });
  it("button save is idempotent, including a retry after expiry", async () => {
    const p = await proposed({ operation: "set_card", card: card() });
    expect((await save(p)).status).toBe("saved");
    const count = async () => (await pool.query("SELECT count(*)::int n FROM user_memory_versions WHERE proposal_id=$1", [p.action.id])).rows[0].n;
    expect(await count()).toBe(1);
    await pool.query("UPDATE user_memory_proposals SET expires_at=now()-interval '1 hour' WHERE id=$1", [p.action.id]);
    expect((await save(p)).status).toBe("saved");
    expect(await count()).toBe(1);
  });
  it("cancel writes no current card and cannot be confirmed afterwards", async () => {
    const p = await proposed({ operation: "set_card", card: card() });
    expect((await memory.decide(user, p.conversation, p.reply, p.action.memoryHash, "cancel")).status).toBe("cancelled");
    await expect(save(p)).rejects.toMatchObject({ code: "MEMORY_CANCELLED" });
    expect((await pool.query("SELECT id FROM knowledge_cards WHERE id=$1", [p.action.patches[0].id])).rowCount).toBe(0);
  });
  it("expiry is persisted and gives a readable expired card", async () => {
    const p = await proposed({ operation: "set_card", card: card() });
    await pool.query("UPDATE user_memory_proposals SET expires_at=now()-interval '1 second' WHERE id=$1", [p.action.id]);
    await expect(save(p)).rejects.toMatchObject({ code: "MEMORY_EXPIRED" });
    const message = await repo.one(user, p.conversation, p.reply);
    expect(message.memoryAction?.status).toBe("expired");
    expect(message.memoryAction?.notice).toContain("Срок предложения истёк");
  });
  it("rejects a foreign owner and a call-plan hash without writing", async () => {
    const p = await proposed({ operation: "set_card", card: card() });
    await expect(save(p, other)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(memory.decide(user, p.conversation, p.reply, "0".repeat(64), "save"))
      .rejects.toMatchObject({ code: "MEMORY_HASH_MISMATCH" });
  });
  it("stales an outstanding proposal after an old form changes the card", async () => {
    const c = await memory.editCard(user, undefined, card());
    const p = await proposed({ operation: "set_card", id: c!.id, card: { ...card(), body: "Proposed" } });
    await memory.editCard(user, c!.id, { body: "Changed in old editor" });
    await expect(save(p)).rejects.toMatchObject({ code: "MEMORY_STALE" });
    expect((await list()).cards.find(c1 => c1.id === c!.id)?.content.body).toBe("Changed in old editor");
  });
  it("only one of two racing cards for the same record is applied", async () => {
    const c = await memory.editCard(user, undefined, card());
    const a = await proposed({ operation: "set_card", id: c!.id, card: { ...card(), body: "A" } });
    const b = await proposed({ operation: "set_card", id: c!.id, card: { ...card(), body: "B" } });
    const results = await Promise.allSettled([save(a), save(b)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")).toHaveLength(1);
  });
  it("forgets softly, hides from active readers and restores by button", async () => {
    const c = await memory.editCard(user, undefined, { ...card("personal"), title: "FORGET_MARKER" });
    const p = await proposed({ operation: "forget", kind: "card", id: c!.id }); await save(p);
    expect((await pool.query("SELECT id FROM knowledge_cards WHERE id=$1", [c!.id])).rowCount).toBe(1);
    const conversation = (await repo.create(user, randomUUID())).id;
    await expect(new PersonalHistory(pool).forUser(user, conversation).read("read_personal_history",
      { kind: "knowledge_card", id: c!.id }, readSignal())).rejects.toMatchObject({ code: "NOT_FOUND" });
    const restore = await proposed({ operation: "restore", kind: "card", id: c!.id }); await save(restore);
    expect((await list()).cards.find(x => x.id === c!.id)?.state.status).toBe("active");
  });
  it("switches work profession atomically and recalls it in a new conversation", async () => {
    const old = await memory.editCard(user, undefined, { ...card(), title: "Mobile Massage" });
    const p = await proposed({ operation: "switch_profession", replaceCardId: old!.id,
      templateId: "truck_driver", fields: { unit: "25", mc: "00123", usdot: "00456" } });
    const before = await list();
    expect(before.cards.find(c => c.id === old!.id)?.state.status).toBe("active");
    await save(p);
    const after = await list();
    expect(after.cards.find(c => c.id === old!.id)?.state.status).toBe("inactive");
    const newId = p.action.patches.find(x => x.kind === "card" && x.id !== old!.id)!.id;
    expect(after.cards.find(c => c.id === newId)?.content.profileScope).toBe("work");
    expect(after.profile.content.raw).toBe("Original description");
    expect(after.professionCard.requirements.mc).toEqual(["00123"]);
    expect(after.profile.state.professionCardId).toBe(newId);
    const conversation = (await repo.create(user, randomUUID())).id;
    const profile: any = await new PersonalHistory(pool).forUser(user, conversation).read("read_user_profile", {}, readSignal());
    expect(profile.professionCard.profession).toBe("Трак-драйвер");
    expect(JSON.stringify(profile)).not.toContain("Mobile Massage");
    const version = after.versions.find(v => v.record_id === newId)!;
    const undo = await proposed({ operation: "rollback", kind: "card", id: newId, versionId: version.id });
    await save(undo);
    const undone = await list();
    expect(undone.cards.find(c => c.id === old!.id)?.state.status).toBe("active");
    expect(undone.cards.find(c => c.id === newId)?.state.status).toBe("deleted");
    expect(undone.profile.content.raw).toBe("Original description");
  });
  it("preserves partial fields and marks missing requirements without blocking", async () => {
    const p = await proposed({ operation: "switch_profession", templateId: "truck_driver", fields: { unit: "25" } });
    expect(p.action.patches.find(x => x.kind === "card")?.after.state.missingFields).toEqual(["mc", "usdot"]);
    await save(p);
  });
  it("preserves unknown profile fields and detects a profile form edit", async () => {
    await memory.editProfile(user, JSON.stringify({ about: "A", custom: { keep: true }, professionCard: { profession: "Driver" } }));
    const p = await proposed({ operation: "set_description", description: "New description" });
    await memory.editProfile(user, "Old editor changed this");
    await expect(save(p)).rejects.toMatchObject({ code: "MEMORY_STALE" });
    const raw = JSON.parse((await list()).profile.content.raw);
    expect(raw.custom).toEqual({ keep: true }); expect(raw.professionCard.profession).toBe("Driver");
  });
  it("doesn't promote model assumptions to verified facts on Save", async () => {
    const p = await proposed({ operation: "set_card", card: card(), source: { ...source, certainty: "assumed" } });
    await save(p);
    expect((await list()).cards.find(x => x.id === p.action.patches[0].id)?.state.certainty).toBe("assumed");
  });
  it("source ownership and quote are checked, arbitrary owner args rejected", async () => {
    const foreign = await pair(other); await repo.save(other, foreign.reply, "Other", "complete");
    const p = await pair();
    for (const bad of [
      { source: { kind: "chat", id: foreign.sourceMessage, quote: source.quote, certainty: "confirmed" } },
      { source: { ...source, quote: "NOT_IN_SOURCE" } },
      { source, userId: other },
    ]) await expect(memory.propose(user, p.conversation, p.reply, p.sourceMessage,
      { operation: "set_card", card: card(), ...bad })).rejects.toBeTruthy();
    await repo.save(user, p.reply, "Rejected", "complete");
  });
  it("has no truncation at 120/600/4000 limits", () => {
    expect(cardInput.safeParse({ ...card(), title: "a".repeat(121) }).success).toBe(false);
    expect(cardInput.safeParse({ ...card(), body: "a".repeat(601) }).success).toBe(false);
    expect(descriptionInput.safeParse("a".repeat(4001)).success).toBe(false);
    expect(descriptionInput.safeParse("a".repeat(4000)).success).toBe(true);
  });
  it("read-only rollback switch blocks new proposals and Save but leaves Cancel working", async () => {
    const p = await proposed({ operation: "set_card", card: card() });
    vi.stubEnv("CHAT_MEMORY_WRITES_ENABLED", "false");
    await expect(save(p)).rejects.toMatchObject({ code: "MEMORY_READ_ONLY" });
    await expect(memory.propose(user, p.conversation, p.reply, p.sourceMessage,
      { operation: "set_card", card: card(), source })).rejects.toMatchObject({ code: "MEMORY_READ_ONLY" });
    expect((await memory.decide(user, p.conversation, p.reply, p.action.memoryHash, "cancel")).status).toBe("cancelled");
  });
  it("lets the old form edit a legacy card without silently changing its type", async () => {
    const id = randomUUID();
    await pool.query(`INSERT INTO knowledge_cards(id,user_id,card_type,title,body,profile_scope)
      VALUES($1,$2,'about','Legacy','Before','personal')`, [id, user]);
    const result = await memory.editCard(user, id, { body: "After" });
    expect(result?.cardType).toBe("about"); expect(result?.body).toBe("After");
    expect((await list()).versions.some(v => v.record_id === id)).toBe(true);
  });
});
