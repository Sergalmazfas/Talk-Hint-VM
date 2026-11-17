import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { PersonalHistory } from "./personalHistory";
import { ChatRepository } from "./repository";
import { sendMessage } from "./contracts";
import { proposedPlan } from "./plans";
import { secretaryInstruction } from "../../shared/callPlan";
import { limitedHistory } from "./provider";

describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("own historical context — real Dev PostgreSQL, no providers", () => {
  const owner = randomUUID(), other = randomUUID(), task = randomUUID(), otherTask = randomUUID();
  const call = randomUUID(), savedHint = randomUUID(), workCard = randomUUID(), ownCard = randomUUID();
  let pool: Pool, repo: ChatRepository, current: string, old: string, foreign: string, oldMessage: string, privateMessage: string;
  let reader: ReturnType<PersonalHistory["forUser"]>;
  const plan = { executor: "secretary" as const, language: "en" as const, targetPhone: "+15555550181",
    goal: "1818 Park studio 700", ownerFacts: ["Interested in studio 700"], sayAsk: ["Ask lease term"],
    expectedQuestions: [], unknowns: [], disclosurePolicy: { allowed: [], forbidden: ["Do not reserve or pay"] } };
  const read = (name: string, args: unknown) => reader.read(name, args, new AbortController().signal) as Promise<any>;
  beforeAll(async () => {
    if (process.env.NODE_ENV !== "test") throw Error("Dev test guard");
    pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
    repo = new ChatRepository(pool);
    await pool.query(`INSERT INTO users(id,email,user_context) VALUES($1,$2,$3),($4,$5,$6)`,
      [owner, `${owner}@example.invalid`, JSON.stringify({ name: "Fixture Owner", homeCity: "Saved Home",
        apiKey: "NEVER_PROFILE_SECRET", professionCard: { profession: "driver" } }),
      other, `${other}@example.invalid`, "PRIVATE_OTHER_PROFILE"]);
    current = (await repo.create(owner, randomUUID())).id;
    old = (await repo.create(owner, randomUUID())).id;
    foreign = (await repo.create(other, randomUUID())).id;
    const pair = await repo.accept(owner, old, sendMessage.parse({ clientRequestId: randomUUID(), text: "1818 Park — old conversation" }), true);
    oldMessage = pair.reply.id;
    const action: any = proposedPlan(plan); action.result = { token: "NEVER_CAPABILITY" };
    await repo.save(owner, oldMessage, "Old card", "complete", null, { action });
    const internal = await repo.accept(owner, old, sendMessage.parse({ clientRequestId: randomUUID(), text: "Ordinary fixture" }), true);
    privateMessage = internal.reply.id;
    await repo.save(owner, privateMessage, "1818 Park PRIVATE_CREW_REPORT", "complete");
    await pool.query("UPDATE chat_messages SET usage=$2::jsonb WHERE id=$1",
      [privateMessage, JSON.stringify({ visibility: "admin" })]);
    await pool.query(`INSERT INTO secretary_tasks(id,user_id,phone_number,instruction,status,mode,notification_status,summary,outcome)
      VALUES($1,$2,$3,$4,'completed','live','sent','Asked about studio 700','needs_follow_up'),
        ($5,$6,$3,'1818 Park PRIVATE_OTHER_TASK','completed','live','sent',NULL,NULL)`,
      [task, owner, plan.targetPhone, secretaryInstruction(plan), otherTask, other]);
    await pool.query(`INSERT INTO calls(id,user_id,call_sid,from_number,to_number,status,direction,transcript,metadata)
      VALUES($1,$2,$3,$4,$5,'completed','outgoing',$6,$7::jsonb)`,
      [call, owner, `CA_fixture_${call}`, "+15555550100", "+15555550181", "1818 Park. What lease term? One year.",
        JSON.stringify({ mode: "hint", goalText: "1818 Park lease question", callPlan: { plan: { ...plan, executor: "hint" } },
          privateProviderToken: "NEVER_PROVIDER_SECRET" })]);
    await pool.query(`INSERT INTO hint_call_plans(id,user_id,request_id,plan,plan_hash,status,expires_at)
      VALUES($1,$2,$3,$4::jsonb,$5,'pending',now()+interval '1 day')`,
      [savedHint, owner, randomUUID(), JSON.stringify({ ...plan, executor: "hint" }), "a".repeat(64)]);
    await pool.query(`INSERT INTO knowledge_cards(id,user_id,card_type,title,body,profile_scope)
      VALUES($1,$2,'about','My card','Saved home city, not GPS','personal'),
        ($3,$2,'about','Work card','Own work fact','work')`, [ownCard, owner, workCard]);
    reader = new PersonalHistory(pool).forUser(owner, current);
    await pool.query(`INSERT INTO chat_messages(id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status)
      SELECT gen_random_uuid()::text,$1,$2,n,gen_random_uuid()::text,'fixture','user',
        CASE WHEN n=1 THEN 'ancient-current-discussion about leasing' ELSE 'later filler message' END,'complete'
      FROM generate_series(1,30) AS n`, [owner, current]);
  });
  afterAll(async () => {
    if (!pool) return;
    for (const table of ["chat_messages", "chat_conversations", "hint_call_plans", "secretary_tasks", "calls", "knowledge_cards"]) {
      // Fixed local allowlist, unique test users only.
      await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::varchar[])`, [[owner, other]]);
    }
    await pool.query("DELETE FROM users WHERE id=ANY($1::varchar[])", [[owner, other]]);
    await pool.end();
  });
  it("finds 1818 Park across an older conversation, Katya, Hint and pending plans", async () => {
    const found = await read("search_personal_history", { query: "1818 Park" });
    expect(new Set(found.matches.map((m: any) => m.source.kind))).toEqual(new Set(["chat_message", "secretary_task", "hint_call", "hint_plan"]));
    expect(JSON.stringify(found)).not.toMatch(/PRIVATE_OTHER|PRIVATE_CREW|NEVER_/);
    const saved = await read("read_personal_history", { kind: "secretary_task", id: task });
    expect(saved.plan).toEqual(plan);
    expect(saved.outcome).toBe("needs_follow_up");
    expect(saved.summary).toBe("Asked about studio 700");
    expect(saved.source.date).toBeTruthy();
  });
  it("retrieves a current-conversation message that no longer fits the model's last-24 window", async () => {
    const messages = (await repo.messages(owner, current)).messages;
    expect(limitedHistory(messages).some(m => m.text.includes("ancient-current"))).toBe(false);
    const found = await read("search_personal_history", { query: "ancient-current-discussion", kind: "chat_message" });
    expect(found.matches).toHaveLength(1);
    const full = await read("read_personal_history", { kind: "chat_message", id: found.matches[0].source.id });
    expect(full.text).toBe("ancient-current-discussion about leasing");
  });
  it("returns ambiguous distinct calls without choosing one or treating it as an approval", async () => {
    const another = randomUUID();
    await pool.query(`INSERT INTO secretary_tasks(id,user_id,phone_number,instruction,status,mode,notification_status)
      VALUES($1,$2,'+15555550182','1818 Park other office','completed','live','sent')`, [another, owner]);
    const found = await read("search_personal_history", { query: "1818 Park", kind: "secretary_task" });
    expect(found.matches).toHaveLength(2);
    expect(new Set(found.matches.map((m: any) => m.phone))).toEqual(new Set(["+15555550181", "+15555550182"]));
    expect(found.note).toContain("clarification");
    expect(found.note).toContain("No execution permission");
  });
  it("cannot read another owner's task, chat, profile cards or even use their current conversation", async () => {
    await expect(read("read_personal_history", { kind: "secretary_task", id: otherTask })).rejects.toThrow("NOT_FOUND");
    const stranger = new PersonalHistory(pool).forUser(owner, foreign);
    await expect(stranger.read("read_user_profile", {}, new AbortController().signal)).rejects.toThrow("NOT_FOUND");
    const profile = await read("read_user_profile", {});
    expect(profile.selfDescription.homeCity).toBe("Saved Home");
    expect(profile.cards).toHaveLength(2);
    expect(profile.cards.map((c: any) => c.source.id)).toEqual(expect.arrayContaining([ownCard, workCard]));
    expect(JSON.stringify(profile)).not.toMatch(/NEVER_|PRIVATE_OTHER/);
    const card = await read("read_personal_history", { kind: "knowledge_card", id: ownCard });
    expect(card.title).toBe("My card");
    expect(card.text).toBe("Saved home city, not GPS");
    expect((await read("read_personal_history", { kind: "knowledge_card", id: workCard })).text).toBe("Own work fact");
  });
  it("returns a Hint transcript and saved plan without provider metadata or invented outcome", async () => {
    const hint = await read("read_personal_history", { kind: "hint_call", id: call });
    expect(hint.plan.executor).toBe("hint");
    expect(hint.text).toContain("One year");
    expect(hint.outcome).toBeNull();
    expect(JSON.stringify(hint)).not.toContain("NEVER_PROVIDER");
    expect((await read("read_personal_history", { kind: "hint_plan", id: savedHint })).plan.executor).toBe("hint");
  });
  it("reads an old card as data only, with no stale acceptance token, and rejects admin messages", async () => {
    const card = await read("read_personal_history", { kind: "chat_message", id: oldMessage });
    expect(card.plan).toEqual(plan);
    expect(card.source.href).toContain(old);
    expect(JSON.stringify(card)).not.toContain("NEVER_CAPABILITY");
    await expect(read("read_personal_history", { kind: "chat_message", id: privateMessage })).rejects.toThrow("NOT_FOUND");
    expect((await read("search_personal_history", { query: "PRIVATE_CREW" })).matches).toEqual([]);
    expect((await read("search_personal_history", { query: "nothing-matches-this-fixture", kind: "hint_call" })).matches).toEqual([]);
  });
  it("doesn't create tasks or mutate stored cards/plans by reading and treats SQL syntax literally", async () => {
    const before = await pool.query("SELECT count(*)::int AS n FROM secretary_tasks WHERE user_id=$1", [owner]);
    expect((await read("search_personal_history", { query: "%' OR 1=1 --" })).matches).toEqual([]);
    const after = await pool.query("SELECT count(*)::int AS n FROM secretary_tasks WHERE user_id=$1", [owner]);
    expect(after.rows).toEqual(before.rows);
    const original = await repo.one(owner, old, oldMessage);
    expect(original.action?.status).toBe("proposed");
  });
});
