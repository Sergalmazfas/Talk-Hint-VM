import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { pool } from "../db";
import { CAP, bounded, fail, hash } from "./contracts";
import { recordChatLabWrite } from "../storage";

type Entity = "cases" | "variants";
type Child = "turns" | "evaluations" | "reviews";
/** Table identifiers are selected by a closed internal allowlist; values are always bound. */
const tables = { cases: "chat_lab_cases", variants: "chat_lab_variants", turns: "chat_lab_turns",
  evaluations: "chat_lab_evaluations", reviews: "chat_lab_reviews" } as const;
export class LabStore {
  constructor(private rawConnection: () => Pool = () => pool ?? fail("LAB_DATABASE_UNAVAILABLE", 503)) {}
  private instrument<T extends Pool | PoolClient>(target: T, pending?: Set<string>): T {
    return new Proxy(target, { get(object, key) {
      if (key === "query") return async (...args: any[]) => {
        const table = typeof args[0] === "string" ? /^\s*(?:INSERT INTO|UPDATE)\s+(chat_lab_[a-z_]+)/i.exec(args[0])?.[1] : undefined;
        try {
          const result = await (object.query as any)(...args);
          if (table) { if (pending) pending.add(table); else recordChatLabWrite(table); }
          return result;
        } catch (error) { if (table) recordChatLabWrite(table, error); throw error; }
      };
      const value = Reflect.get(object, key);
      return typeof value === "function" ? value.bind(object) : value;
    } });
  }
  private connection() { return this.instrument(this.rawConnection()); }
  async transaction<T>(work: (c: PoolClient) => Promise<T>): Promise<T> {
    const pending = new Set<string>(), c = this.instrument(await this.rawConnection().connect(), pending);
    try {
      await c.query("BEGIN"); const result = await work(c); await c.query("COMMIT");
      for (const table of Array.from(pending)) recordChatLabWrite(table);
      return result;
    }
    catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  }
  async put(owner: string, kind: Entity, payload: unknown) {
    bounded(payload); const digest = hash(payload);
    return this.transaction(async c => {
      if (kind === "cases") {
        const p = payload as any;
        await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`lab-case:${owner}:${p.name}:${p.version}`]);
        const existing = (await c.query("SELECT hash FROM chat_lab_cases WHERE owner_id=$1 AND payload->>'name'=$2 AND payload->>'version'=$3",
          [owner, p.name, String(p.version)])).rows[0];
        if (existing && existing.hash !== digest) fail("LAB_CASE_VERSION_EXISTS");
      }
      const r = await c.query(`INSERT INTO ${tables[kind]}(id,owner_id,hash,payload) VALUES($1,$2,$3,$4)
        ON CONFLICT(owner_id,hash) DO NOTHING RETURNING id,hash,payload,created_at`, [randomUUID(), owner, digest, payload]);
      return r.rows[0] ?? (await c.query(`SELECT id,hash,payload,created_at FROM ${tables[kind]} WHERE owner_id=$1 AND hash=$2`, [owner, digest])).rows[0];
    });
  }
  async list(owner: string, kind: Entity) {
    return (await this.connection().query(`SELECT id,hash,payload,created_at FROM ${tables[kind]} WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 200`, [owner])).rows;
  }
  async get(owner: string, kind: Entity, id: string) {
    return (await this.connection().query(`SELECT id,hash,payload,created_at FROM ${tables[kind]} WHERE owner_id=$1 AND id=$2`, [owner, id])).rows[0] ?? fail("LAB_NOT_FOUND", 404);
  }
  async createRun(owner: string, key: string, payload: unknown) {
    bounded(payload, 3_000_000);
    return this.transaction(async c => {
      // One owner can admit only one batch at a time, even across processes/tabs.
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`chat-lab:${owner}`]);
      const existing = (await c.query("SELECT * FROM chat_lab_runs WHERE owner_id=$1 AND hash=$2", [owner, key])).rows[0];
      if (existing) return existing;
      if ((await c.query(`SELECT id FROM chat_lab_runs WHERE owner_id=$1 AND
        (status IN ('queued','running','stopping') OR held_micros>0) LIMIT 1`, [owner])).rows.length)
        fail("LAB_ACTIVE_OR_UNRECONCILED_RUN");
      return (await c.query(`INSERT INTO chat_lab_runs(id,owner_id,hash,payload,status,budget_micros)
        VALUES($1,$2,$3,$4,'queued',$5) RETURNING *`, [randomUUID(), owner, key, payload, CAP])).rows[0];
    });
  }
  async run(owner: string, id: string) {
    return (await this.connection().query("SELECT * FROM chat_lab_runs WHERE owner_id=$1 AND id=$2", [owner, id])).rows[0] ?? fail("LAB_NOT_FOUND", 404);
  }
  async runs(owner: string) {
    return (await this.connection().query(`SELECT id,hash,status,budget_micros,held_micros,spent_micros,created_at,updated_at,
      jsonb_build_object('selection',payload->'selection','progress',payload->'progress','error',payload->'error') AS payload
      FROM chat_lab_runs WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 100`, [owner])).rows;
  }
  async child(owner: string, runId: string, kind: Child, payload: unknown) {
    bounded(payload);
    const r = await this.connection().query(`INSERT INTO ${tables[kind]}(id,owner_id,hash,payload,run_id)
      SELECT $1,$2,$3,$4,$5 WHERE EXISTS(SELECT 1 FROM chat_lab_runs WHERE owner_id=$2 AND id=$5)
      RETURNING id,payload,created_at`, [randomUUID(), owner, hash(payload), payload, runId]);
    return r.rows[0] ?? fail("LAB_NOT_FOUND", 404);
  }
  async details(owner: string, id: string) {
    const run = await this.run(owner, id);
    const out: any = { run };
    for (const kind of ["turns", "evaluations", "reviews"] as Child[])
      out[kind] = (await this.connection().query(`SELECT id,payload,created_at FROM ${tables[kind]} WHERE owner_id=$1 AND run_id=$2 ORDER BY created_at,id`, [owner, id])).rows;
    out.charges = (await this.connection().query("SELECT id,status,amount_micros,payload,created_at FROM chat_lab_charges WHERE owner_id=$1 AND run_id=$2 ORDER BY created_at,id", [owner, id])).rows;
    return out;
  }
  async claim(owner: string, id: string) {
    return (await this.connection().query(`UPDATE chat_lab_runs SET status='running',lease_until=now()+interval '180 seconds',updated_at=now()
      WHERE owner_id=$1 AND id=$2 AND status='queued' RETURNING *`, [owner, id])).rows[0];
  }
  async progress(owner: string, id: string, progress: unknown) {
    await this.connection().query(`UPDATE chat_lab_runs SET payload=payload||jsonb_build_object('progress',$3::jsonb),
      lease_until=now()+interval '180 seconds',updated_at=now() WHERE owner_id=$1 AND id=$2 AND status='running'`, [owner, id, JSON.stringify(progress)]);
  }
  async finish(owner: string, id: string, status: string, error?: string) {
    await this.connection().query(`UPDATE chat_lab_runs SET status=$3,lease_until=NULL,updated_at=now(),
      payload=payload||jsonb_build_object('error',$4::text) WHERE owner_id=$1 AND id=$2 AND status IN ('queued','running','stopping')`, [owner, id, status, error ?? null]);
  }
  async stop(owner: string, id: string) {
    await this.run(owner, id);
    await this.connection().query(`UPDATE chat_lab_runs SET status=CASE WHEN status='queued' THEN 'stopped' ELSE 'stopping' END,
      updated_at=now() WHERE owner_id=$1 AND id=$2 AND status IN ('queued','running')`, [owner, id]);
  }
  /** Reservation + status check share the row lock. Two tabs/workers cannot overspend it. */
  async reserve(owner: string, id: string, amount: number, payload: unknown) {
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > CAP) fail("LAB_BUDGET_EXHAUSTED");
    return this.transaction(async c => {
      const run = (await c.query("SELECT * FROM chat_lab_runs WHERE owner_id=$1 AND id=$2 FOR UPDATE", [owner, id])).rows[0];
      if (!run) fail("LAB_NOT_FOUND", 404);
      if (run.status !== "running") fail("LAB_STOPPED");
      if (run.held_micros + run.spent_micros + amount > run.budget_micros) fail("LAB_BUDGET_EXHAUSTED");
      const charge = randomUUID();
      await c.query("INSERT INTO chat_lab_charges(id,owner_id,hash,payload,run_id,status,amount_micros) VALUES($1,$2,$3,$4,$5,'reserved',$6)",
        [charge, owner, hash(payload), payload, id, amount]);
      await c.query("UPDATE chat_lab_runs SET held_micros=held_micros+$3 WHERE owner_id=$1 AND id=$2", [owner, id, amount]);
      return charge;
    });
  }
  /** Missing/invalid usage retains its complete reservation forever; never silently retry. */
  async settle(owner: string, runId: string, chargeId: string, actual: number | null, receipt: unknown) {
    await this.transaction(async c => {
      await c.query("SELECT id FROM chat_lab_runs WHERE owner_id=$1 AND id=$2 FOR UPDATE", [owner, runId]);
      const charge = (await c.query("SELECT * FROM chat_lab_charges WHERE owner_id=$1 AND run_id=$2 AND id=$3 FOR UPDATE", [owner, runId, chargeId])).rows[0];
      if (!charge) fail("LAB_NOT_FOUND", 404);
      if (charge.status !== "reserved") return;
      if (actual !== null && (!Number.isSafeInteger(actual) || actual < 0)) fail("LAB_INVALID_USAGE");
      await c.query("UPDATE chat_lab_charges SET status=$4,payload=payload||$5::jsonb WHERE owner_id=$1 AND run_id=$2 AND id=$3",
        [owner, runId, chargeId, actual === null ? "unknown" : "settled", JSON.stringify({ receipt, actualMicros: actual })]);
      if (actual !== null) {
        await c.query("UPDATE chat_lab_runs SET held_micros=held_micros-$3,spent_micros=spent_micros+$4 WHERE owner_id=$1 AND id=$2",
          [owner, runId, charge.amount_micros, actual]);
        if (actual > charge.amount_micros)
          await c.query("UPDATE chat_lab_runs SET status='failed',payload=payload||'{\"error\":\"LAB_RESERVATION_EXCEEDED\"}'::jsonb WHERE owner_id=$1 AND id=$2", [owner, runId]);
      }
    });
  }
  /** After a process loss an admitted request is uncertain, not permission to pay again. */
  async recover() {
    await this.transaction(async c => {
      await c.query(`UPDATE chat_lab_runs SET status='interrupted',updated_at=now(),
        payload=payload||'{"error":"PROCESS_INTERRUPTED_NO_AUTOMATIC_RETRY"}'::jsonb
        WHERE (status IN ('running','stopping') AND lease_until < now())
          OR (status='queued' AND created_at < now()-interval '180 seconds')`);
      await c.query(`UPDATE chat_lab_charges SET status='unknown' WHERE status='reserved' AND run_id IN
        (SELECT id FROM chat_lab_runs WHERE status='interrupted')`);
    });
  }
  async queued() {
    return (await this.connection().query("SELECT owner_id,id FROM chat_lab_runs WHERE status='queued' ORDER BY created_at LIMIT 10")).rows;
  }
}
