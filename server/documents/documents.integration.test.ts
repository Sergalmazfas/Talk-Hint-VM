import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { DocumentService } from "./service";
import { ChatRepository } from "../chat/repository";
import { sendMessage } from "../chat/contracts";
import { UserMemory } from "../chat/memory/store";
import { documentDefinition } from "./contracts";
import { validateExtraction } from "./recognition";
import seed from "./catalog.seed.json";
import { ChatService } from "../chat/service";
import { PersonalHistory } from "../chat/personalHistory";

const types = seed.filter(t => t.enabled).map(t => documentDefinition.parse(t));
describe.skipIf(process.env.CHAT_DB_TESTS !== "1")("documents — real Dev PG, synthetic bytes, zero provider calls", () => {
  let pool: Pool, service: DocumentService, repo: ChatRepository;
  const user = randomUUID(), other = randomUUID(), signal = () => new AbortController().signal;
  const files = new Map<string, Buffer>();
  const deleteObject = vi.fn(async () => ({ ok: true as const, value: null }));
  let classification: { typeId: string | null; confidence: number; typeName?: string; category?: "identity" | "cargo" | "general" }
    = { typeId: "cdl", confidence: .95 };
  const classify = vi.fn(), extract = vi.fn();
  const raw = (type: typeof types[number]) => ({ fields: Object.fromEntries(type.fields.map(f => [f.id, {
    value: f.type === "date" ? "2026-01-01" : "000123", confidence: .95, page: 1, evidence: "000123",
  }])) });
  async function pair(count = 1, bytes?: Buffer, owner = user) {
    const conversation = (await repo.create(owner, randomUUID())).id;
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = randomUUID(), body = bytes ?? Buffer.from(randomUUID());
      files.set(id, body); ids.push(id);
      await pool.query(`INSERT INTO chat_attachments(id,user_id,client_request_id,input_hash,name,mime_type,size,storage_key,status)
        VALUES($1::varchar,$2,$1::varchar,$1::text,'synthetic.png','image/png',$3,$1::text,'ready')`, [id, owner, body.length]);
    }
    const p = await repo.accept(owner, conversation, sendMessage.parse({ clientRequestId: randomUUID(), text: "Распознай документ", attachmentIds: ids }), true);
    await repo.claim(owner, p.reply.id);
    await repo.save(owner, p.reply.id, "Synthetic fixture reply", "complete");
    return { ...p, conversation, ids };
  }
  const process = async (p: Awaited<ReturnType<typeof pair>>) =>
    service.batch(user, p.conversation, p.message.id, { attachmentIds: p.ids }, signal());
  async function proposed() {
    const p = await pair();
    const results = await process(p), id = results.results[0].documentId;
    const messages = await repo.messages(user, p.conversation);
    const message = messages.messages.find(m => m.memoryAction)!;
    return { ...p, id, message };
  }
  async function save(p: Awaited<ReturnType<typeof proposed>>) {
    return new UserMemory(pool).decide(user, p.conversation, p.message.id, p.message.memoryAction!.memoryHash, "save");
  }
  beforeAll(async () => {
    if (processEnv() !== "test") throw Error("Dev fixtures only");
    pool = new Pool({ connectionString: globalThis.process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
    await pool.query("INSERT INTO users(id,email) VALUES($1,$2),($3,$4)", [user, `${user}@example.invalid`, other, `${other}@example.invalid`]);
    repo = new ChatRepository(pool);
    service = new DocumentService(pool, async (_user, id) => {
      const row = (await pool.query("SELECT status FROM chat_attachments WHERE id=$1 AND user_id=$2", [id, _user])).rows[0];
      if (!row || row.status !== "ready") throw Error("No own file");
      return { bytes: files.get(id)!, attachment: { mimeType: "image/png", storageKey: id } };
    }, { delete: deleteObject } as any, meter => ({
      classify: async (catalog, media, signal) => meter("classification", async receipt => {
        classify(catalog, media, signal);
        receipt({ status: "completed", requestId: "synthetic", usage: { input_tokens: 100, output_tokens: 20 } });
        return { ...classification, reason: "Synthetic classification" };
      }),
      extract: async (type, media) => meter("extraction", async receipt => {
        extract(type, media);
        receipt({ status: "completed", usage: { input_tokens: 200, output_tokens: 40 } });
        return validateExtraction(type, raw(type), media.pageCount);
      }),
    }), async bytes => {
      if (bytes.toString() === "bad") throw Error("Synthetic corrupt file");
      return { images: ["synthetic"], pageCount: 1, warnings: [] };
    });
    await service.catalog.active();
  });
  beforeEach(async () => {
    classify.mockClear(); extract.mockClear(); deleteObject.mockClear(); classification = { typeId: "cdl", confidence: .95 };
    await pool.query("UPDATE document_attempts SET created_at=now()-interval '2 hours' WHERE user_id=$1", [user]);
  });
  afterAll(async () => {
    if (!pool) return;
    for (const table of ["document_attempts", "document_versions", "document_files", "user_documents", "user_memory_versions",
      "user_memory_proposals", "user_memory_states", "chat_messages", "chat_conversations", "chat_attachments", "knowledge_cards"])
      await pool.query(`DELETE FROM ${table} WHERE user_id=ANY($1::varchar[])`, [[user, other]]);
    await pool.query("DELETE FROM document_types WHERE user_id=ANY($1::varchar[])", [[user, other]]);
    await pool.query("DELETE FROM users WHERE id=ANY($1::varchar[])", [[user, other]]);
    await pool.end();
  });
  function processEnv() { return globalThis.process.env.NODE_ENV; }
  it.each(types)("creates one whole-document proposal for $id; no card applied before Save", async type => {
    classification.typeId = type.id;
    const p = await proposed();
    expect(p.message.memoryAction?.patches.length).toBeGreaterThan(0);
    const cards = await pool.query("SELECT id FROM knowledge_cards WHERE user_id=$1 AND id=ANY($2::varchar[])",
      [user, p.message.memoryAction!.patches.map(p => p.id)]);
    expect(cards.rowCount).toBe(0);
    await save(p);
    const row = (await pool.query("SELECT status,saved_result FROM user_documents WHERE id=$1", [p.id])).rows[0];
    expect(row.status).toBe("saved"); expect(row.saved_result.fields).toBeTruthy();
    const state = p.message.memoryAction!.patches[0].after.state;
    expect(state.source.kind).toBe("document"); expect(state.callDisclosure).toBe(false); expect(state.status).toBe("inactive");
    const versions = await pool.query("SELECT id FROM document_versions WHERE user_id=$1 AND document_id=$2", [user, p.id]);
    expect(versions.rowCount).toBe(1);
  });
  it("a weak match still extracts with warnings; a credential never becomes an auto-saved archive", async () => {
    classification.confidence = .699;
    const p = await pair(), result = await process(p);
    expect(result.results[0].status).toBe("pending");
    expect(classify).toHaveBeenCalledOnce(); expect(extract).toHaveBeenCalledOnce();
    expect((await pool.query("SELECT saved_result,result FROM user_documents WHERE id=$1", [result.results[0].documentId])).rows[0])
      .toMatchObject({ saved_result: null, result: { warnings: expect.arrayContaining([expect.stringContaining("неуверенно")]) } });
    classification.confidence = .7;
    expect((await process(await pair())).results[0].status).toBe("pending");
  });
  it.each([
    ["Rate confirmation", "cargo"], ["BOL", "cargo"], ["POD", "cargo"],
    ["Договор массажиста", "general"], ["Неизвестное письмо", "general"],
  ] as const)("archives %s immediately with summary, no memory card or table ingestion", async (typeName, category) => {
    classification = { typeId: null, confidence: .95, typeName, category };
    const p = await pair(), result = await process(p), id = result.results[0].documentId;
    expect(result.results[0]).toMatchObject({ status: "saved", summary: expect.stringContaining(`Сохранил: ${typeName}`) });
    expect((await service.read(user, p.conversation, id)).document.result.definition.category).toBe(category);
    expect((await repo.messages(user, p.conversation)).messages.some(m => !!m.memoryAction)).toBe(false);
    expect((await pool.query("SELECT 1 FROM user_memory_states WHERE user_id=$1 AND state->>'documentId'=$2", [user, id])).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM user_workbook_rows WHERE user_id=$1", [user])).rowCount).toBe(0);
    const list = await service.list(user, p.conversation);
    const shown = list.documents.find(d => d.id === id)!;
    expect(list.types.find(t => t.id === shown.type_id)?.title).toBe(typeName);
    await expect(service.renewProposal(user, p.conversation, id)).rejects.toThrow("DOCUMENT_ARCHIVE_NEEDS_NO_PROPOSAL");
    const before = classify.mock.calls.length;
    const duplicate = await process(await pair(1, files.get(p.ids[0])));
    expect(duplicate.results[0]).toMatchObject({ duplicate: true, status: "saved" });
    expect(classify.mock.calls.length).toBe(before);
    await service.control(user, p.conversation, id, "forget");
    const hidden = (await pool.query("SELECT hidden_at,purge_at FROM user_documents WHERE id=$1", [id])).rows[0];
    expect(new Date(hidden.purge_at).getTime() - new Date(hidden.hidden_at).getTime()).toBe(30 * 86400_000);
    await expect(service.read(user, p.conversation, id)).rejects.toThrow("NOT_FOUND");
  });
  it("learns a private type after two distinct saved files, never from a byte duplicate; no values in template", async () => {
    const title = `Договор ${randomUUID()}`;
    classification = { typeId: null, confidence: .96, typeName: title, category: "general" };
    const p = await pair(); await process(p);
    await process(await pair(1, files.get(p.ids[0])));
    expect((await service.catalog.active(user)).some(t => t.title === title)).toBe(false);
    await process(await pair());
    const learned = (await service.catalog.active(user)).find(t => t.title === title)!;
    expect(learned.id.startsWith("personal_")).toBe(true);
    expect(JSON.stringify(learned)).not.toContain("000123");
    expect((await service.catalog.active(other)).some(t => t.title === title)).toBe(false);
    expect(await service.catalog.version(learned.id, 1, other)).toBeNull();
  });
  it("an explicit attachment question uses saved sources, answers first and never sends PDF/image twice", async () => {
    classification = { typeId: null, confidence: .96, typeName: "Rate con", category: "cargo" };
    const p = await pair();
    const generate = vi.fn(async function* (history: any[], attachments: unknown[]) {
      expect(attachments).toHaveLength(0);
      expect(history.at(-1).text).toContain("Сохранил: Rate con");
      yield { text: "Номер: 000123.", complete: true };
    });
    const chat = new ChatService(repo, { available: () => true, generate } as any, {} as any);
    chat.documents = service;
    chat.download = async (_user, id) => ({ attachment: { id, mimeType: "image/png" } as any, bytes: files.get(id)! });
    const sent = await chat.send(user, p.conversation, sendMessage.parse({
      clientRequestId: randomUUID(), text: "Какой ключевой номер в документе?", attachmentIds: p.ids,
    }));
    await vi.waitFor(async () => expect((await repo.one(user, p.conversation, sent.reply.id)).status).toBe("complete"), { timeout: 5000 });
    const message = await repo.one(user, p.conversation, sent.reply.id);
    expect(message.text).toBe("Номер: 000123.");
    expect(message.memoryAction).toBeUndefined();
    expect(classify).toHaveBeenCalledOnce(); expect(extract).toHaveBeenCalledOnce(); expect(generate).toHaveBeenCalledOnce();
    const stored = (await pool.query("SELECT id FROM user_documents WHERE user_id=$1 AND content_hash=$2",
      [user, (await import("./contracts")).digestBytes(files.get(p.ids[0])!)])).rows[0];
    await service.control(user, p.conversation, stored.id, "forget");
    await expect(repo.one(user, p.conversation, sent.reply.id)).rejects.toThrow("NOT_FOUND");
  });
  it("an attachment alone returns the short archive summary without another chat-model request",async()=>{
    classification={typeId:null,confidence:.96,typeName:"Rate con",category:"cargo"};
    const p=await pair(),generate=vi.fn(async function*(){throw Error("No second model call for default summary");});
    const chat=new ChatService(repo,{available:()=>true,generate} as any,{} as any);
    chat.documents=service;
    chat.download=async(_user,id)=>({attachment:{id,mimeType:"image/png"} as any,bytes:files.get(id)!});
    const sent=await chat.send(user,p.conversation,sendMessage.parse({
      clientRequestId:randomUUID(),text:"",attachmentIds:p.ids,
    }));
    await vi.waitFor(async()=>expect((await repo.one(user,p.conversation,sent.reply.id)).status).toBe("complete"),{timeout:5000});
    const answer=await repo.one(user,p.conversation,sent.reply.id);
    expect(answer.text.startsWith("Сохранил: Rate con")).toBe(true);
    expect(answer.text.split("\n").length).toBeLessThanOrEqual(10);
    expect(answer.presentation?.documentIds).toHaveLength(1);
    expect(generate).not.toHaveBeenCalled();
  });
  it("an explicit spoken/text forget command hides the last document in this conversation, never another conversation", async () => {
    classification = { typeId: null, confidence: .95, typeName: "BOL", category: "cargo" };
    const p = await pair(), result = await process(p);
    const elsewhere = await pair(), otherResult = await process(elsewhere);
    const q = await repo.accept(user, p.conversation, sendMessage.parse({
      clientRequestId: randomUUID(), text: "удали последний документ",
    }), true);
    await repo.claim(user, q.reply.id);
    const reader = new PersonalHistory(pool).forUser(user, p.conversation, q.reply.id, q.message.id);
    expect(await reader.read("forget_user_document", { latest: true, quote: "удали последний документ" }, signal()))
      .toMatchObject({ applied: true, documentId: result.results[0].documentId });
    await repo.save(user, q.reply.id, "Документ скрыт", "complete");
    await expect(service.read(user, p.conversation, result.results[0].documentId)).rejects.toThrow("NOT_FOUND");
    expect((await service.read(user, elsewhere.conversation, otherResult.results[0].documentId)).document.result).toBeTruthy();
  });
  it("pauses new paid processing without losing saved archives or owner scoping", async () => {
    classification = { typeId: null, confidence: .95, typeName: "BOL", category: "cargo" };
    const p = await pair(), result = await process(p);
    classify.mockClear(); extract.mockClear();
    vi.stubEnv("CHAT_DOCUMENT_RECOGNITION_ENABLED", "false");
    try {
      expect((await service.read(user, p.conversation, result.results[0].documentId)).document.result).toBeTruthy();
      await expect(process(p)).rejects.toThrow("DOCUMENT_RECOGNITION_PAUSED");
      expect(classify).not.toHaveBeenCalled(); expect(extract).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
  it("SHA duplicate under concurrent requests makes just one pair of model attempts", async () => {
    const p = await pair(1, Buffer.from(randomUUID()));
    const [a, b] = await Promise.all([process(p), process(p)]);
    expect([a, b].filter(r => r.results[0].duplicate)).toHaveLength(1);
    expect(classify).toHaveBeenCalledOnce(); expect(extract).toHaveBeenCalledOnce();
  });
  it("processes 10 files independently; corrupt first file does not cancel nine others", async () => {
    const p = await pair(10);
    files.set(p.ids[0], Buffer.from("bad"));
    const result = await process(p);
    expect(result.results).toHaveLength(10);
    expect(result.results[0].error).toBe("DOCUMENT_OPERATION_FAILED");
    expect(result.results.slice(1).every(r => r.status === "pending")).toBe(true);
  });
  it("rejects foreign files, type selection, reads, controls and memory confirmation", async () => {
    const p = await proposed();
    await expect(service.batch(other, p.conversation, p.message.id, { attachmentIds: p.ids }, signal())).rejects.toThrow("DOCUMENT_SOURCE_INVALID");
    await expect(service.read(other, p.conversation, p.id)).rejects.toThrow("NOT_FOUND");
    await expect(service.control(other, p.conversation, p.id, "forget")).rejects.toThrow("NOT_FOUND");
    await expect(new UserMemory(pool).decide(other, p.conversation, p.message.id, p.message.memoryAction!.memoryHash, "save")).rejects.toThrow("NOT_FOUND");
  });
  it("cancel, expired and stale proposals never apply any chunks", async () => {
    for (const mode of ["cancel", "expired", "stale"]) {
      const p = await proposed(), action = p.message.memoryAction!;
      if (mode === "expired") await pool.query("UPDATE user_memory_proposals SET expires_at=now()-interval '1 second' WHERE id=$1", [action.id]);
      if (mode === "stale") await pool.query("UPDATE user_documents SET revision=$2 WHERE id=$1", [p.id, randomUUID()]);
      const decide = new UserMemory(pool).decide(user, p.conversation, p.message.id, action.memoryHash, mode === "cancel" ? "cancel" : "save");
      if (mode === "cancel") expect((await decide).status).toBe("cancelled");
      else await expect(decide).rejects.toThrow(`MEMORY_${mode.toUpperCase()}`);
      expect((await pool.query("SELECT id FROM knowledge_cards WHERE user_id=$1 AND id=ANY($2::varchar[])", [user, action.patches.map(p => p.id)])).rowCount).toBe(0);
    }
  });
  it("wrong hash fails; repeat Save is idempotent and document cards cannot be activated by generic memory tools", async () => {
    const p = await proposed();
    await expect(new UserMemory(pool).decide(user, p.conversation, p.message.id, "a".repeat(64), "save")).rejects.toThrow("MEMORY_HASH_MISMATCH");
    await save(p); await save(p);
    expect((await pool.query("SELECT id FROM document_versions WHERE user_id=$1 AND document_id=$2", [user, p.id])).rowCount).toBe(1);
    await expect(new UserMemory(pool).editCard(user, p.message.memoryAction!.patches[0].id, { title: "activate" })).rejects.toThrow("DOCUMENT_USE_DOCUMENT_CONTROLS");
  });
  it("has factual usage receipts and never invents an invoice", async () => {
    const p = await proposed();
    const rows = (await service.read(user, p.conversation, p.id)).usage;
    expect(rows.map(r => r.stage).sort()).toEqual(["classification", "extraction"]);
    expect(rows.every(r => r.model === "gpt-6-sol" && r.cost_micro > 0)).toBe(true);
    expect((await service.read(user, p.conversation, p.id)).document.result).toBeNull();
  });
  it("forget hides immediately, purge is delayed, pin cannot defeat explicit forget", async () => {
    const p = await proposed(); await save(p);
    await service.control(user, p.conversation, p.id, "pin");
    await service.control(user, p.conversation, p.id, "forget");
    await expect(service.read(user, p.conversation, p.id)).rejects.toThrow("NOT_FOUND");
    expect((await repo.messages(user, p.conversation)).messages.find(m => m.id === p.message.id)?.memoryAction).toBeUndefined();
    await service.cleanup(user); expect(deleteObject).not.toHaveBeenCalled();
    await pool.query("UPDATE user_documents SET purge_at=now()-interval '1 second' WHERE user_id=$1 AND id=$2", [user, p.id]);
    await service.cleanup(user); expect(deleteObject).toHaveBeenCalled();
    expect((await pool.query("SELECT saved_result,file_deleted_at FROM user_documents WHERE id=$1", [p.id])).rows[0].saved_result).toBeTruthy();
    await expect(service.control(user, p.conversation, p.id, "restore")).rejects.toThrow("DOCUMENT_RESTORE_UNAVAILABLE");
    await service.cleanup(user); expect(deleteObject).toHaveBeenCalledTimes(1);
  });
  it("close keeps pinned originals and expires nonpinned ones; restoration before purge is allowed", async () => {
    const p = await proposed(); await save(p);
    await service.control(user, p.conversation, p.id, "close");
    await service.control(user, p.conversation, p.id, "pin");
    await pool.query("UPDATE user_documents SET closed_at=now()-interval '2 years' WHERE id=$1", [p.id]);
    await service.cleanup(user); expect(deleteObject).not.toHaveBeenCalled();
    await service.control(user, p.conversation, p.id, "unpin");
    await service.cleanup(user); expect(deleteObject).toHaveBeenCalled();
    const q = await proposed(); await save(q);
    await service.control(user, q.conversation, q.id, "forget");
    await service.control(user, q.conversation, q.id, "restore");
    expect((await service.read(user, q.conversation, q.id)).document.result).toBeTruthy();
  });
  it("rollback creates another button-confirmed card, without vision or changing saved data first", async () => {
    const p = await proposed(); await save(p);
    const detail = await service.read(user, p.conversation, p.id);
    const before = JSON.stringify(detail.document.result);
    classify.mockClear(); extract.mockClear();
    await service.rollback(user, p.conversation, p.id, detail.versions[0].id);
    expect(classify).not.toHaveBeenCalled(); expect(extract).not.toHaveBeenCalled();
    expect(JSON.stringify((await service.read(user, p.conversation, p.id)).document.result)).toBe(before);
    const cards = (await repo.messages(user, p.conversation)).messages.filter(m => m.memoryAction?.status === "proposed");
    expect(cards).toHaveLength(1);
    await new UserMemory(pool).decide(user, p.conversation, cards[0].id, cards[0].memoryAction!.memoryHash, "save");
  });
  it("renews an expired/cancelled card with the saved extraction, no vision; old card becomes stale", async () => {
    const p = await proposed();
    classify.mockClear(); extract.mockClear();
    await service.renewProposal(user, p.conversation, p.id);
    const messages = (await repo.messages(user, p.conversation)).messages;
    expect(messages.find(m => m.id === p.message.id)?.memoryAction?.status).toBe("stale");
    const cards = messages.filter(m => m.memoryAction?.status === "proposed");
    expect(cards).toHaveLength(1);
    expect(classify).not.toHaveBeenCalled(); expect(extract).not.toHaveBeenCalled();
    await new UserMemory(pool).decide(user, p.conversation, cards[0].id, cards[0].memoryAction!.memoryHash, "save");
  });
  it("an unknown storage deletion result never permits a false pin/restore; next sweep is idempotent", async () => {
    const p = await proposed(); await save(p);
    await service.control(user, p.conversation, p.id, "forget");
    await pool.query("UPDATE user_documents SET purge_at=now()-interval '1 day' WHERE id=$1", [p.id]);
    deleteObject.mockRejectedValueOnce(Error("synthetic storage timeout"));
    await service.cleanup(user);
    const row = (await pool.query("SELECT file_deletion_started_at,file_deleted_at FROM user_documents WHERE id=$1", [p.id])).rows[0];
    expect(row.file_deletion_started_at).toBeTruthy(); expect(row.file_deleted_at).toBeNull();
    await expect(service.control(user, p.conversation, p.id, "restore")).rejects.toThrow("DOCUMENT_RESTORE_UNAVAILABLE");
    await service.cleanup(user);
    expect((await pool.query("SELECT file_deleted_at FROM user_documents WHERE id=$1", [p.id])).rows[0].file_deleted_at).toBeTruthy();
  });
});
