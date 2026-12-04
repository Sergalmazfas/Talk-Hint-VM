import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { MEETING_SECONDS, MEETING_CAP_MICRO, REHEARSAL_CAP_MICRO, effectiveMeeting } from "./config";

export const MEETING_COLUMNS:Record<string,string[]>={
  meeting_sessions:"id owner_id created_at ended_at status mode config consent budget_limit_micro_usd reserved_micro_usd settled_micro_usd max_duration_seconds".split(" "),
  meeting_events:"id meeting_id sequence turn_id source_item_id response_id speaker kind source_lang source_text target_text delivery_status client_timing server_timing latency_ms created_at".split(" "),
  meeting_budget_entries:"id meeting_id operation_key provider model state reserved_micro_usd actual_micro_usd usage created_at settled_at".split(" "),
};
/** Dev readiness must validate columns AND idempotency constraints before spending. */
export async function meetingSchemaReady(pool:Pick<Pool,"query">):Promise<boolean>{
  try {
    const columns=await pool.query(`SELECT table_name,column_name FROM information_schema.columns
      WHERE table_schema='public' AND table_name=ANY($1::text[])`,[Object.keys(MEETING_COLUMNS)]);
    for(const [table,required] of Object.entries(MEETING_COLUMNS)){
      if(!required.every(column=>columns.rows.some(r=>r.table_name===table&&r.column_name===column)))return false;
    }
    const constraints=await pool.query(`SELECT tc.table_name,tc.constraint_type,
      string_agg(kcu.column_name,',' ORDER BY kcu.ordinal_position) AS columns
      FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu
      ON tc.constraint_name=kcu.constraint_name AND tc.constraint_schema=kcu.constraint_schema AND tc.table_name=kcu.table_name
      WHERE tc.table_schema='public' AND tc.table_name=ANY($1::text[]) AND tc.constraint_type IN ('PRIMARY KEY','UNIQUE')
      GROUP BY tc.table_name,tc.constraint_type,tc.constraint_name`,[Object.keys(MEETING_COLUMNS)]);
    const needed=[["meeting_sessions","PRIMARY KEY","id"],["meeting_events","PRIMARY KEY","id"],
      ["meeting_budget_entries","PRIMARY KEY","id"],["meeting_events","UNIQUE","meeting_id,sequence"],
      ["meeting_budget_entries","UNIQUE","operation_key"]];
    return needed.every(([table,type,cols])=>constraints.rows.some(r=>r.table_name===table&&r.constraint_type===type&&r.columns===cols));
  }catch{return false;}
}

export type Meeting = { id: string; owner_id: string; status: string; mode: string;
  config: Record<string, any>; created_at: Date; max_duration_seconds: number;
  budget_limit_micro_usd: string; reserved_micro_usd: string; settled_micro_usd: string };
export type JournalEvent = { turnId?: string; speaker: "owner"|"guest"|"system";
  kind: "self"|"translation"|"hint"|"system"|"error"; source?: string; target?: string;
  delivery: string; responseId?: string; sourceItemId?: string; latencyMs?: number | null;
  clientTiming?: object; serverTiming?: object };
export interface MeetingStore {
  create(owner: string, config: Record<string, any>, consent: object): Promise<Meeting>;
  get(owner: string, id: string): Promise<Meeting>;
  list(owner: string): Promise<Meeting[]>;
  reserve(owner: string, id: string, key: string, model: string, amount: number): Promise<void>;
  settle(owner: string, id: string, key: string, bound: number | null, usage?: object): Promise<void>;
  event(owner: string, id: string, event: JournalEvent): Promise<void>;
  end(owner: string, id: string): Promise<void>;
  report(owner: string, id: string): Promise<object>;
}
export class PgMeetingStore implements MeetingStore {
  private readonly bootId = randomUUID();
  constructor(private pool: Pool) {}
  private async tx<T>(owner: string, cb: (c: PoolClient)=>Promise<T>): Promise<T> {
    const c=await this.pool.connect();
    try {
      await c.query("BEGIN");
      // Serialize meeting + rehearsal grants for this owner across server processes.
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,713))",[owner]);
      const result=await cb(c);await c.query("COMMIT");return result;
    } catch(e){await c.query("ROLLBACK");throw e;} finally{c.release();}
  }
  private async row(c:PoolClient, owner:string,id:string):Promise<Meeting>{
    const q=await c.query("SELECT * FROM meeting_sessions WHERE id=$1 AND owner_id=$2 FOR UPDATE",[id,owner]);
    if(!q.rows[0])throw Error("MEETING_NOT_FOUND");
    return q.rows[0];
  }
  private async noUnknown(c:PoolClient,owner:string) {
    const q=await c.query(`SELECT 1 FROM meeting_budget_entries e JOIN meeting_sessions s ON s.id=e.meeting_id
      WHERE s.owner_id=$1 AND e.state IN ('reserved','unknown') LIMIT 1`,[owner]);
    if(q.rowCount)throw Error("MEETING_UNRECONCILED_NO_RETRY");
  }
  async create(owner:string, config:Record<string,any>,consent:object) {
    return this.tx(owner,async c=>{
      await this.noUnknown(c,owner);
      const active=await c.query("SELECT 1 FROM meeting_sessions WHERE owner_id=$1 AND status='active' LIMIT 1",[owner]);
      if(active.rowCount)throw Error("MEETING_ALREADY_ACTIVE");
      const mode=config.mode==="rehearsal"?"rehearsal":"meeting";
      const cap=mode==="rehearsal"?REHEARSAL_CAP_MICRO:MEETING_CAP_MICRO;
      const q=await c.query(`INSERT INTO meeting_sessions(id,owner_id,status,mode,config,consent,budget_limit_micro_usd,max_duration_seconds)
        VALUES($1,$2,'active',$3,$4,$5,$6,$7) RETURNING *`,
      [randomUUID(),owner,mode,JSON.stringify({...config,durationSeconds:MEETING_SECONDS}),JSON.stringify(consent),cap,Math.min(3600,MEETING_SECONDS)]);
      return effectiveMeeting(q.rows[0] as Meeting);
    });
  }
  async get(owner:string,id:string) {
    const q=await this.pool.query("SELECT * FROM meeting_sessions WHERE id=$1 AND owner_id=$2",[id,owner]);
    if(!q.rows[0])throw Error("MEETING_NOT_FOUND");
    return effectiveMeeting(q.rows[0] as Meeting);
  }
  async list(owner:string) {
    const q=await this.pool.query(`SELECT id,status,mode,created_at,ended_at,budget_limit_micro_usd,
      reserved_micro_usd,settled_micro_usd FROM meeting_sessions WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 50`,[owner]);
    return q.rows as Meeting[];
  }
  async reserve(owner:string,id:string,key:string,model:string,amount:number) {
    if(!Number.isSafeInteger(amount)||amount<=0)throw Error("INVALID_RESERVE");
    await this.tx(owner,async c=>{
      const row=effectiveMeeting(await this.row(c,owner,id));
      if(row.status!=="active"||Date.now()-new Date(row.created_at).getTime()>=row.max_duration_seconds*1000)throw Error("MEETING_ENDED");
      // Pending operations for the SAME meeting can coexist (two directions,
      // translation + Hint); ambiguous operations anywhere may not.
      const unknown=await c.query(`SELECT 1 FROM meeting_budget_entries e JOIN meeting_sessions s ON s.id=e.meeting_id
        WHERE s.owner_id=$1 AND (e.state='unknown' OR (e.state='reserved' AND
          (e.meeting_id<>$2 OR COALESCE(e.usage->>'boot','')<>$3))) LIMIT 1`,[owner,id,this.bootId]);
      if(unknown.rowCount)throw Error("MEETING_UNRECONCILED_NO_RETRY");
      if(Number(row.reserved_micro_usd)+Number(row.settled_micro_usd)+amount>Number(row.budget_limit_micro_usd))throw Error("MEETING_BUDGET_EXHAUSTED");
      if(row.mode==="rehearsal") {
        const sum=await c.query(`SELECT COALESCE(SUM(reserved_micro_usd+settled_micro_usd),0)::text AS total
          FROM meeting_sessions WHERE owner_id=$1 AND mode='rehearsal'`,[owner]);
        if(Number(sum.rows[0].total)+amount>REHEARSAL_CAP_MICRO)throw Error("REHEARSAL_BUDGET_EXHAUSTED");
      }
      await c.query(`INSERT INTO meeting_budget_entries(id,meeting_id,operation_key,provider,model,state,reserved_micro_usd,usage)
        VALUES($1,$2,$3,'openai',$4,'reserved',$5,$6)`,[randomUUID(),id,key,model,amount,JSON.stringify({boot:this.bootId})]);
      await c.query("UPDATE meeting_sessions SET reserved_micro_usd=reserved_micro_usd+$2 WHERE id=$1",[id,amount]);
    });
  }
  async settle(owner:string,id:string,key:string,bound:number|null,usage:object={}) {
    await this.tx(owner,async c=>{
      await this.row(c,owner,id);
      const q=await c.query("SELECT * FROM meeting_budget_entries WHERE meeting_id=$1 AND operation_key=$2 FOR UPDATE",[id,key]);
      const e=q.rows[0];if(!e)throw Error("RESERVATION_NOT_FOUND");
      if(e.state!=="reserved")return; // Idempotent, never reverse unknown automatically.
      const reserve=Number(e.reserved_micro_usd);
      if(bound===null||!Number.isSafeInteger(bound)||bound<0||bound>reserve) {
        await c.query("UPDATE meeting_budget_entries SET state='unknown',usage=$2 WHERE id=$1",[e.id,JSON.stringify(usage)]);
        await c.query("UPDATE meeting_sessions SET status='blocked' WHERE id=$1",[id]);
        return;
      }
      await c.query(`UPDATE meeting_budget_entries SET state='bounded',usage=$2,settled_at=now()
        WHERE id=$1`,[e.id,JSON.stringify({...usage,chargedUpperMicro:bound})]);
      // 'actual' remains NULL: these are conservative upper charges, not invoice amounts.
      await c.query(`UPDATE meeting_sessions SET reserved_micro_usd=reserved_micro_usd-$2,
        settled_micro_usd=settled_micro_usd+$3 WHERE id=$1`,[id,reserve,bound]);
    });
  }
  async event(owner:string,id:string,e:JournalEvent) {
    if((e.source?.length||0)>8000||(e.target?.length||0)>8000||JSON.stringify(e).length>24000)throw Error("EVENT_TOO_LARGE");
    await this.tx(owner,async c=>{
      await this.row(c,owner,id);
      await c.query(`INSERT INTO meeting_events(id,meeting_id,sequence,turn_id,speaker,kind,source_text,target_text,
        delivery_status,response_id,source_item_id,latency_ms,client_timing,server_timing)
        SELECT $1,$2,COALESCE(MAX(sequence),0)+1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
        FROM meeting_events WHERE meeting_id=$2 HAVING COUNT(*)<5000`,
      [randomUUID(),id,e.turnId??null,e.speaker,e.kind,e.source??null,e.target??null,e.delivery,e.responseId??null,
        e.sourceItemId??null,e.latencyMs??null,JSON.stringify(e.clientTiming??{}),JSON.stringify(e.serverTiming??{})]).then(result=>{
          if(!result.rowCount)throw Error("EVENT_LIMIT_REACHED");
        });
    });
  }
  async end(owner:string,id:string) {
    await this.tx(owner,async c=>{
      const row=await this.row(c,owner,id);
      // Recovery of this meeting's interrupted Hint only: no refund, no retry,
      // no invoice claim. Preserve the ENTIRE frozen reservation as a charge.
      const hints=await c.query(`SELECT id,reserved_micro_usd FROM meeting_budget_entries
        WHERE meeting_id=$1 AND state='unknown' AND model=$2 AND operation_key LIKE '%:hint' FOR UPDATE`,
        [id,row.config.hintModel]);
      for(const hint of hints.rows){
        await c.query(`UPDATE meeting_budget_entries SET state='bounded',settled_at=now(),
          usage=usage||$2::jsonb WHERE id=$1`,[hint.id,JSON.stringify({cancelledHint:true,usageMissing:true,
            fullReserveCharged:true,chargedUpperMicro:Number(hint.reserved_micro_usd)})]);
        await c.query(`UPDATE meeting_sessions SET reserved_micro_usd=reserved_micro_usd-$2,
          settled_micro_usd=settled_micro_usd+$2 WHERE id=$1`,[id,hint.reserved_micro_usd]);
      }
      const pending=await c.query("SELECT 1 FROM meeting_budget_entries WHERE meeting_id=$1 AND state='unknown' LIMIT 1",[id]);
      if(row.status==="blocked"&&!pending.rowCount)
        await c.query("UPDATE meeting_sessions SET status='ended' WHERE id=$1",[id]);
      await c.query("UPDATE meeting_sessions SET status=CASE WHEN status='blocked' THEN status ELSE 'ended' END,ended_at=now() WHERE id=$1",[id]);
    });
  }
  async report(owner:string,id:string) {
    const meeting=await this.get(owner,id);
    const events=await this.pool.query(`SELECT sequence,turn_id,speaker,kind,source_text,target_text,delivery_status,
      response_id,source_item_id,latency_ms,client_timing,server_timing,created_at FROM meeting_events WHERE meeting_id=$1 ORDER BY sequence LIMIT 10000`,[id]);
    const budget=await this.pool.query(`SELECT operation_key,provider,model,state,reserved_micro_usd,actual_micro_usd,usage,created_at,settled_at
      FROM meeting_budget_entries WHERE meeting_id=$1 ORDER BY created_at LIMIT 10001`,[id]);
    return {meeting,events:events.rows,budget:budget.rows.slice(0,10000),audioStored:false,
      eventsLimit:5000,budgetTruncated:budget.rows.length>10000};
  }
}
