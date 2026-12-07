/** Synthetic-only, existing-schema lab. Serial transactions under one root ROLLBACK.
 * No real object storage, other owners' jobs, DDL, DELETE or phone calls. */
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Tables } from "../server/tables/service";
import { importFile } from "../server/tables/files";
import { XLSX_MIME } from "../server/tables/contracts";

export function tableXlsx(actual: boolean) {
  return execFileSync("python", ["-c", `from openpyxl import Workbook
import sys
w=Workbook();s=w.active;s.title="Data";s.append(["Номер","Сумма USD"])
rows=[("0017",112.25),("0018",87.90)] if sys.argv[1]=="actual" else [("0017",100),("0018",90)]
for r in rows:s.append(r)
for r in s.iter_rows(min_row=2):r[0].number_format="@"
w.save(sys.stdout.buffer)`, actual ? "actual" : "plan"], { timeout: 20000 });
}
/** Lab sequencing only: native Live continues sending silent PCM between replies.
 * This is NOT a provider turn-end or an application cancellation acknowledgement. */
export function hasVoicedPcm(bytes: Buffer) {
  if (!bytes.length || bytes.length % 2) return false;
  let square = 0;
  for (let i = 0; i < bytes.length; i += 2) square += bytes.readInt16LE(i) ** 2;
  return Math.sqrt(square / (bytes.length / 2)) > 128;
}
/** Values-only insert avoids SELECT parameter type inference; serialize with voice history. */
export async function appendLabMessage(pool: Pool, user: string, conversation: string, text: string, ids: string[]) {
  const db = await pool.connect(), id = randomUUID();
  try {
    await db.query("BEGIN");
    const sequence = (await db.query("SELECT next_sequence FROM chat_conversations WHERE id=$1 FOR UPDATE", [conversation])).rows[0].next_sequence;
    await db.query(`INSERT INTO chat_messages(id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,attachment_ids)
      VALUES($1,$2,$3,$4,$5,'synthetic','user',$6,'complete',$7::jsonb)`,
    [id, user, conversation, sequence, randomUUID(), text, JSON.stringify(ids)]);
    await db.query("UPDATE chat_conversations SET next_sequence=next_sequence+1 WHERE id=$1", [conversation]);
    await db.query("COMMIT"); return id;
  } catch (e) { await db.query("ROLLBACK"); throw e; } finally { db.release(); }
}
export async function withTableLab<T>(fn: (lab: {
  pool: Pool; tables: Tables; user: string; other: string; conversation: string; session: string; source: string;
  actual: any; plan: any; attachmentIds: string[]; bytes: Buffer[]; command: string;
  sql: string[]; waitJob(id: string): Promise<any>;
}) => Promise<T>): Promise<T> {
  if (process.env.REPLIT_DEPLOYMENT === "1" || !["test", "development"].includes(process.env.NODE_ENV ?? ""))
    throw Error("DEV_LAB_ONLY");
  const user = randomUUID(), other = randomUUID(), conversation = randomUUID(), session = randomUUID(), source = randomUUID();
  const root = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 }), db = await root.connect();
  const oldAllowlist = process.env.BENCHMARK_ADMIN_EMAILS;
  process.env.BENCHMARK_ADMIN_EMAILS = `${user}@example.invalid`;
  await db.query("BEGIN");
  let gate = Promise.resolve(), sequence = 0;
  const sql: string[] = [];
  const acquire = async () => {
    const old = gate; let release!: () => void;
    gate = new Promise<void>(r => { release = r; }); await old; return release;
  };
  const execute = async (text: string, args?: any[]) => {
    if (/^\s*(?:ALTER|DROP|DELETE|CREATE)\b/i.test(text)) throw Error("LAB_FORBIDDEN_SQL");
    sql.push(text);
    if (text.includes("SELECT id,result->>'storageKey' AS key FROM user_workbook_jobs")) return { rows: [], rowCount: 0 };
    text = text.replace("WHERE status='queued' OR (status='running' AND lease_until<now())",
      `WHERE user_id='${user}' AND (status='queued' OR (status='running' AND lease_until<now()))`);
    text = text.replace("WHERE usage->'assistantCase'", `WHERE user_id='${user}' AND usage->'assistantCase'`);
    return db.query(text, args);
  };
  const facade = {
    query: async (text: string, args?: any[]) => { const release = await acquire();
      try { return await execute(text, args); } finally { release(); } },
    connect: async () => {
      const release = await acquire(), name = `tables_lab_${++sequence}`;
      return { query: (text: string, args?: any[]) => text.startsWith("BEGIN") ? db.query(`SAVEPOINT ${name}`)
        : text === "COMMIT" ? db.query(`RELEASE SAVEPOINT ${name}`)
          : text === "ROLLBACK" ? db.query(`ROLLBACK TO SAVEPOINT ${name}`) : execute(text, args), release };
    },
  } as unknown as Pool;
  const objects = new Map<string, Buffer>();
  const tables = new Tables(facade, {
    list: async () => ({ ok: true }),
    downloadAsBytes: async (key: string) => objects.has(key)
      ? { ok: true, value: [objects.get(key)] } : { ok: false },
    uploadFromBytes: async (key: string, bytes: Buffer) => { objects.set(key, Buffer.from(bytes)); return { ok: true }; },
    delete: async () => { throw Error("NO_OBJECT_DELETE_IN_LAB"); },
  } as any);
  try {
    if (!await tables.available()) throw Error("STOP_EXISTING_TABLE_SCHEMA_UNAVAILABLE");
    const bytes = [tableXlsx(true), tableXlsx(false)], attachmentIds = [randomUUID(), randomUUID()];
    const command = "Сверь сверку с планом и экспортируй сверку в XLSX. Сверка — факт, План — ожидаемое. Суммы в USD.";
    await db.query("INSERT INTO users(id,email) VALUES($1,$2)", [user, `${user}@example.invalid`]);
    await db.query(`INSERT INTO chat_conversations(id,user_id,client_request_id,input_hash,title)
      VALUES($1,$2,$3,'synthetic','Tables synthetic lab')`, [conversation, user, randomUUID()]);
    await db.query(`INSERT INTO chat_messages(id,user_id,conversation_id,sequence,client_request_id,input_hash,role,text,status,attachment_ids)
      VALUES($1,$2,$3,0,$4,'synthetic','user',$5,'complete',$6)`,
    [source, user, conversation, randomUUID(), command, JSON.stringify(attachmentIds)]);
    await db.query("UPDATE chat_conversations SET next_sequence=1 WHERE id=$1", [conversation]);
    await db.query(`INSERT INTO chat_agata_sessions(id,user_id,conversation_id,request_id,ticket_hash,day,state,agent_id,max_seconds,reserve_micro_usd,evidence,ended_at)
      VALUES($1,$2,$3,$4,$5,'2026-12-07','ended','hintfox-live-v1',180,0,$6,now())`,
    [session, user, conversation, randomUUID(), randomUUID(),
      JSON.stringify({ labSeries: "assistants-step3", providerAttempted: true, providerSeconds: 0 })]);
    const made = [];
    for (let i = 0; i < 2; i++) {
      objects.set(`synthetic/${i}`, bytes[i]);
      await db.query(`INSERT INTO chat_attachments(id,user_id,client_request_id,input_hash,name,mime_type,size,storage_key,status)
        VALUES($1,$2,$3,'synthetic',$4,$5,$6,$7,'ready')`,
      [attachmentIds[i], user, randomUUID(), i ? "plan.xlsx" : "statement.xlsx", XLSX_MIME, bytes[i].length, `synthetic/${i}`]);
      const book = await importFile(bytes[i], XLSX_MIME, i ? "План" : "Сверка", { Data: 1 },
        { Data: { A: { type: "text" }, B: { type: "number", numberFormat: "decimal_dot" } } });
      const result = await tables.store.create(user, randomUUID(), book, { conversationId: conversation, messageId: source, mode: "chat" });
      made.push(await tables.store.get(user, result.id));
    }
    const waitJob = async (id: string) => {
      for (let n = 0; n < 600; n++) {
        const job = await tables.job(user, id);
        if (["complete", "failed", "purged"].includes(job.status)) return job;
        if (!(tables as any).working) void tables.work();
        await new Promise(r => setTimeout(r, 100));
      }
      throw Error("TABLE_LAB_JOB_TIMEOUT");
    };
    return await fn({ pool: facade, tables, user, other, conversation, session, source, actual: made[0], plan: made[1],
      attachmentIds, bytes, command, sql, waitJob });
  } finally {
    while ((tables as any).working) await new Promise(r => setTimeout(r, 25));
    await gate;
    await db.query("ROLLBACK"); db.release(); await root.end();
    if (oldAllowlist === undefined) delete process.env.BENCHMARK_ADMIN_EMAILS;
    else process.env.BENCHMARK_ADMIN_EMAILS = oldAllowlist;
  }
}
