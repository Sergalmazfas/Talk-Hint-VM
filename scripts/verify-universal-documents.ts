/** Owner-authorized, Dev-only validation. Exactly one attempt per manifest document, at most 3.
 * Never starts a phone call, sends mail, or writes production. Outputs contain usage, not document text.
 */
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { DocumentService } from "../server/documents/service";
import { ChatRepository } from "../server/chat/repository";
import { sendMessage } from "../server/chat/contracts";

if (process.env.NODE_ENV === "production" || process.env.REPLIT_DEPLOYMENT === "1")
  throw Error("Dev validation only");
if (process.argv[3] !== "--owner-authorized-max-3") throw Error("Explicit authorized validation flag required");
const manifest: { label: string; path: string; mimeType: string; source: string }[] =
  JSON.parse(await readFile(resolve(process.argv[2]), "utf8"));
if (manifest.length < 1 || manifest.length > 3 || new Set(manifest.map(d => d.label)).size !== manifest.length)
  throw Error("At most 3 distinct documents");
const output = resolve("generated-artifacts/document664-validation");
await mkdir(output, { recursive: true });
const lock = resolve(output, "paid-attempts.json");
let exists = false; try { await access(lock); exists = true; } catch {}
if (exists) throw Error("Paid validation already attempted. No automatic retry.");
const report: any = { documents: [], maximumDocuments: 3, pricing: "internal frozen estimate, not provider invoice",
  inputPerMillionUSD: 2.5, outputPerMillionUSD: 10, productionWrites: 0, calls: 0, emails: 0 };
await writeFile(lock, JSON.stringify(report, null, 2)); // durable before the first paid request
const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
const user = randomUUID();
const repo = new ChatRepository(pool);
try {
  await pool.query("INSERT INTO users(id,email) VALUES($1,$2)", [user, `${user}@example.invalid`]);
  for (const input of manifest) {
    const entry: any = { label: input.label, source: input.source, started: true, modelPhaseStarted: false };
    report.documents.push(entry); await writeFile(lock, JSON.stringify(report, null, 2));
    const bytes = await readFile(resolve(input.path));
    const conversation = (await repo.create(user, randomUUID())).id, attachment = randomUUID();
    await pool.query(`INSERT INTO chat_attachments(id,user_id,client_request_id,input_hash,name,mime_type,size,storage_key,status)
      VALUES($1::varchar,$2,$1::varchar,$1::text,'validation',$3,$4,$1::text,'ready')`, [attachment, user, input.mimeType, bytes.length]);
    const pair = await repo.accept(user, conversation, sendMessage.parse({
      clientRequestId: randomUUID(), text: "Распознать документ", attachmentIds: [attachment],
    }), true);
    await repo.claim(user, pair.reply.id);
    const service = new DocumentService(pool, async () => ({
      attachment: { mimeType: input.mimeType, storageKey: attachment }, bytes,
    }));
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 180_000);
    try {
      entry.modelPhaseStarted = true;
      await writeFile(lock, JSON.stringify(report, null, 2));
      const result = (await service.batch(user, conversation, pair.message.id, { attachmentIds: [attachment] }, controller.signal)).results[0];
      entry.status = result.status ?? "error"; entry.error = result.error ?? null;
      if (result.documentId) {
        const row = (await pool.query("SELECT result FROM user_documents WHERE user_id=$1 AND id=$2", [user, result.documentId])).rows[0];
        entry.pages = row?.result?.pageCount ?? null;
        entry.category = row?.result?.definition?.category ?? null;
        entry.fieldsRead = Object.values(row?.result?.fields ?? {}).filter((f: any) => f.value !== null).length;
        entry.fieldsToReview = result.needsReview ?? null;
        entry.memoryCards = Number((await pool.query("SELECT count(*) FROM user_memory_proposals WHERE user_id=$1 AND conversation_id=$2", [user, conversation])).rows[0].count);
      }
      entry.attempts = (await pool.query(`SELECT stage,model,status,request_id,usage,cost_micro,error_code
        FROM document_attempts WHERE user_id=$1 AND document_id=$2 ORDER BY created_at`, [user, result.documentId ?? "none"])).rows;
      entry.costUSD = entry.attempts.length && entry.attempts.every((a: any) => a.cost_micro !== null)
        ? entry.attempts.reduce((n: number, a: any) => n + a.cost_micro, 0) / 1e6 : null;
    } catch (e) { entry.error = e instanceof Error ? e.message.slice(0, 120) : "VALIDATION_FAILED"; }
    finally { clearTimeout(timer); await repo.save(user, pair.reply.id, "Validation completed", "complete"); }
    await writeFile(lock, JSON.stringify(report, null, 2));
  }
  report.totalUSD = report.documents.every((d: any) => d.costUSD !== null && d.costUSD !== undefined)
    ? report.documents.reduce((n: number, d: any) => n + d.costUSD, 0) : null;
  await writeFile(resolve(output, "usage.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  for (const table of ["document_attempts", "document_versions", "document_files", "user_documents",
    "user_memory_versions", "user_memory_proposals", "user_memory_states", "chat_messages", "chat_conversations",
    "chat_attachments", "knowledge_cards", "document_types"]) {
    await pool.query(`DELETE FROM ${table} WHERE user_id=$1`, [user]);
  }
  await pool.query("DELETE FROM users WHERE id=$1", [user]);
  await pool.end();
}
