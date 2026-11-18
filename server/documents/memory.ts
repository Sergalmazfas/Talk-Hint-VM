import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { UserMemory, memoryDigest } from "../chat/memory/store";
import { memoryNotice, memoryWritesEnabled, cardInput, type MemoryAction, type MemoryPatch } from "../chat/memory/contracts";
import { ChatError } from "../chat/contracts";
import type { DocumentDefinition, Extraction } from "./contracts";
import { DocumentCatalog } from "./catalog";

/** Restrict document cards to chat's explicit document reader, not live call context. */
export function documentCardParts(type: DocumentDefinition, result: Extraction) {
  const lines = type.fields.map(f => {
    const r = result.fields[f.id];
    const value = r?.value == null ? "—" : String(r.value);
    const masked = f.sensitivity === "sensitive" && r?.value != null
      ? "••••" + value.slice(-4) : value;
    return `${r?.needsReview ? "⚠ Проверь · " : ""}${f.label}: ${masked}`;
  });
  const bodies: string[] = []; let part = "";
  for (const line of lines) {
    if (part && part.length + line.length + 1 > 600) { bodies.push(part); part = ""; }
    if (line.length > 600) throw new ChatError("DOCUMENT_CARD_TOO_LARGE", 422);
    part += (part ? "\n" : "") + line;
  }
  if (part) bodies.push(part);
  return bodies;
}
/** Called only by the owned document service after validated extraction; not model arguments. */
export async function proposeDocumentMemory(db: PoolClient, memory: UserMemory, user: string, conversation: string,
  row: any, type: DocumentDefinition): Promise<MemoryAction> {
  if (!memoryWritesEnabled()) throw new ChatError("MEMORY_READ_ONLY", 409);
  const old = await db.query(`SELECT id FROM user_memory_proposals WHERE user_id=$1 AND status='proposed'
    AND patches->0->'after'->'state'->'source'->>'documentId'=$2`, [user, row.id]);
  if (old.rowCount) throw new ChatError("DOCUMENT_PROPOSAL_EXISTS", 409);
  const conv = (await db.query("SELECT next_sequence FROM chat_conversations WHERE user_id=$1 AND id=$2 FOR UPDATE", [user, conversation])).rows[0];
  if (!conv) throw new ChatError("NOT_FOUND", 404);
  const message = randomUUID(), id = randomUUID();
  const date = new Date(row.created_at).toISOString();
  const source = { kind: "document", documentId: row.id, revision: row.revision, date,
    quote: `${type.title}; страницы 1–${row.result.pageCount}. Источник — документ, не слова пользователя.`,
    fields: Object.fromEntries(Object.entries(row.result.fields as Extraction["fields"]).map(([k, f]) =>
      [k, { page: f.page, evidence: f.evidence, confidence: f.confidence, needsReview: f.needsReview }])) };
  const patches: MemoryPatch[] = [];
  const existing = (await db.query(`SELECT record_id FROM user_memory_states WHERE user_id=$1
    AND kind='card' AND state->>'documentId'=$2 ORDER BY record_id`, [user, row.id])).rows;
  const bodies = documentCardParts(type, row.result);
  for (let i = 0; i < Math.max(bodies.length, existing.length); i++) {
    const card = existing[i]?.record_id ?? randomUUID();
    const before = await memory.snapshot(db, user, "card", card);
    // Only masked summaries in generic knowledge cards; full fields stay in the document store.
    const content = bodies[i] ? cardInput.parse({ title: `${type.title.slice(0, 100)}${bodies.length > 1 ? ` · ${i + 1}/${bodies.length}` : ""}`,
      body: bodies[i], cardType: "company", profileScope: "work", sortOrder: i }) : before.content;
    patches.push({ kind: "card", id: card, before, after: { content,
      state: { status: bodies[i] ? "inactive" : "deleted", revision: randomUUID(), certainty: "assumed",
        source, documentId: row.id, documentRevision: row.revision,
        documentOnly: true, callDisclosure: false } } });
  }
  const now = new Date(), expires = new Date(now.getTime() + 86400000);
  const action: MemoryAction = { id, memoryHash: memoryDigest(["user-memory-v1", user, conversation, message, patches]),
    status: "proposed", createdAt: now.toISOString(), expiresAt: expires.toISOString(), patches,
    notice: memoryNotice("proposed") };
  await db.query(`INSERT INTO chat_messages(id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,usage)
    VALUES($1::varchar,$2,$3,$4,$1::varchar,$1::text,'assistant',$5,'complete',$6::jsonb)`,
  [message, user, conversation, conv.next_sequence,
    `Документ: ${type.title}. Проверь выделенные поля. Одна кнопка «Сохранить» подтверждает весь документ.
Сведения не передаются звонкам автоматически. Неизвестные поля остаются пустыми.`,
    JSON.stringify({ memoryAction: action, documentId: row.id })]);
  await db.query(`UPDATE chat_conversations SET next_sequence=next_sequence+1,updated_at=now() WHERE user_id=$1 AND id=$2`, [user, conversation]);
  await db.query(`INSERT INTO user_memory_proposals(id,user_id,conversation_id,message_id,memory_hash,patches,expires_at)
    VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)`, [id, user, conversation, message, action.memoryHash, JSON.stringify(patches), expires]);
  return action;
}

/** Run inside the same memory transaction; no partial document/card confirmation. */
export async function documentProposalState(db: PoolClient, user: string, patches: MemoryPatch[], proposal: string | null) {
  const ids = Array.from(new Set(patches.map(p => p.after.state.documentId).filter(Boolean))) as string[];
  for (const id of ids.sort()) {
    const row = (await db.query("SELECT revision,hidden_at,status FROM user_documents WHERE id=$1 AND user_id=$2 FOR UPDATE", [id, user])).rows[0];
    if (!row || row.hidden_at || !["pending", "saved"].includes(row.status) ||
      patches.some(p => p.after.state.documentId === id && p.after.state.documentRevision !== row.revision)) return false;
  }
  if (proposal) for (const id of ids) {
    await db.query(`INSERT INTO document_versions(id,user_id,document_id,proposal_id,"before","after")
      SELECT $3,user_id,id,$4,saved_result,result FROM user_documents WHERE user_id=$1 AND id=$2`,
    [user, id, randomUUID(), proposal]);
    await db.query(`UPDATE user_documents SET status='saved',saved_result=result,updated_at=now()
      WHERE user_id=$1 AND id=$2`, [user, id]);
    const row = (await db.query("SELECT result FROM user_documents WHERE user_id=$1 AND id=$2", [user, id])).rows[0];
    if (row?.result?.definition) await new DocumentCatalog(db as any).learn(user, row.result.definition, db as any);
  }
  return true;
}
