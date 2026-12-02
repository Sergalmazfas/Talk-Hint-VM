/** Read-only provider/meeting reconciliation: NEVER calls AI or releases the
 * envelope when the old harness failed to persist its translation receipts.
 * Only the probe ledger and screenshot are written, plus a short-lived normal
 * Dev login session (expired in finally). No existing journal is changed. */
import {readFileSync,writeFileSync} from "node:fs";
import {randomBytes} from "node:crypto";
import {Pool} from "pg";
import {smokeBrowser} from "./meeting-smoke-browser";
async function main(){
  if(process.env.NODE_ENV!=="development"||process.env.REPLIT_DEPLOYMENT==="1"||
    !/helium|lithium/.test(process.env.DATABASE_URL??""))throw Error("DEV_ONLY");
  const file="generated-artifacts/meeting-synthetic/hint-ledger.json";
  const ledger=JSON.parse(readFileSync(file,"utf8"));
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1,ssl:false});
  const token=randomBytes(32).toString("hex");
  let browser:Awaited<ReturnType<typeof smokeBrowser>>|undefined;
  try{
    const emails=(process.env.BENCHMARK_ADMIN_EMAILS??"").split(",").filter(Boolean);
    if(emails.length!==1)throw Error("OWNER_ONLY");
    const users=await pool.query("SELECT id FROM users WHERE lower(email)=lower($1)",[emails[0].trim()]);
    if(users.rows.length!==1)throw Error("OWNER_ONLY");
    const user=users.rows[0].id;
    const sessions=await pool.query(`SELECT * FROM meeting_sessions
      WHERE owner_id=$1 AND config->>'syntheticStageC'='true' ORDER BY created_at DESC LIMIT 2`,[user]);
    if(sessions.rows.length!==1)throw Error("AMBIGUOUS_PROBE");
    const m=sessions.rows[0];
    const events=await pool.query("SELECT * FROM meeting_events WHERE meeting_id=$1 ORDER BY sequence",[m.id]);
    const entries=await pool.query("SELECT state,usage,reserved_micro_usd FROM meeting_budget_entries WHERE meeting_id=$1",[m.id]);
    const sources=events.rows.filter(e=>e.kind==="self"&&e.speaker==="guest");
    if(sources.length!==2||sources.some((e,i)=>e.source_text!==ledger.results[i]?.stt)||
      entries.rows.length!==2||entries.rows.some(e=>e.state!=="bounded"))throw Error("EVIDENCE_MISMATCH");
    ledger.meetingId=m.id;
    ledger.hintUpperMicro=Number(m.settled_micro_usd);
    ledger.hintReceipts=entries.rows;
    ledger.displayReceipts=events.rows.filter(e=>e.kind==="hint"&&e.delivery_status==="displayed")
      .map(e=>({turnId:e.turn_id,latencyMs:e.latency_ms,clientTiming:e.client_timing}));
    // Translation+TTS totals existed only in the old process. Do not invent or
    // retrospectively release their unused reserve from a successful UI image.
    ledger.accountingStatus="full_2_dollar_envelope_retained";
    ledger.failure="old_harness_expected_settled_instead_of_bounded";
    ledger.occupiedMicro=ledger.priorOccupiedMicro+2_000_000;
    ledger.remainingMicro=20_000_000-ledger.occupiedMicro;
    ledger.syntheticUiVerified=true;
    writeFileSync(file,JSON.stringify(ledger,null,2));
    await pool.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '5 minutes')",[token,user]);
    const origin=`https://${process.env.REPLIT_DEV_DOMAIN}`;
    browser=await smokeBrowser(origin,token,readFileSync("server/meeting/public/meeting.js","utf8"));
    const cards=ledger.results[1].cards;
    await browser.evaluate(`window.meetingSmoke.setSession(${JSON.stringify(m)});
      document.getElementById('modeTitle').textContent='Синтетический Dev-прогон · снимок сохранённого результата';
      document.getElementById('modeDescription').textContent='Реальные ответы Hint; повторных AI-вызовов нет. Без Zoom и микрофона.';
      document.getElementById('guestText').textContent=${JSON.stringify(ledger.results[1].stt)};
      document.getElementById('guestTranslation').textContent=${JSON.stringify(ledger.results[1].translation)};
      for(const card of ${JSON.stringify(cards)}){
        const article=document.createElement('article');article.className='hint-card';
        const en=document.createElement('p'),ru=document.createElement('small');
        en.textContent=card.en;ru.textContent=card.ru;article.append(en,ru);
        document.getElementById('hintCards').append(article);
      }document.getElementById('hintTray').hidden=false;true`);
    await new Promise(r=>setTimeout(r,350));
    await browser.screenshot("docs/meeting-stage-c.png");
    console.log(JSON.stringify({hintBoundMicro:ledger.hintUpperMicro,retainedMicro:2_000_000,
      campaignRemainingMicro:ledger.remainingMicro,displayReceipts:ledger.displayReceipts}));
  }finally{
    await browser?.close();
    await pool.query("UPDATE sessions SET expires_at=now() WHERE id=$1",[token]).catch(()=>{});
    await pool.end();
  }
}
main().catch(()=>{console.error("READ_ONLY_RECONCILIATION_STOPPED");process.exitCode=1;});
