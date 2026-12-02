/** One owner-approved Dev campaign, $2 subcap WITHIN the historical $20.
 * No audio files; actual protected Dev page, real Hint endpoint, synthetic PCM.
 * A crash retains the FULL $2 envelope; rerunning is deliberately refused. */
import {readFileSync,writeFileSync,openSync,closeSync,fsyncSync,renameSync} from "node:fs";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {Pool} from "pg";
import {MeetingEngine} from "../server/meeting/engine";
import {PgMeetingStore} from "../server/meeting/store";
import {openaiRealtimeTranslationProvider} from "../server/translation/openaiRealtimeTranslator";
import {probeOccupied} from "../server/meeting/probeAccounting";
import {occupied} from "./meeting-synthetic-probe";
import {smokeBrowser} from "./meeting-smoke-browser";

const root="generated-artifacts/meeting-synthetic";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
async function main(){
  if(process.env.NODE_ENV!=="development"||process.env.REPLIT_DEPLOYMENT==="1"||
    !process.env.DATABASE_URL?.includes("helium")&& !process.env.DATABASE_URL?.includes("lithium")||
    !process.argv.includes("--owner-approved-stage-c-2"))throw Error("DEV_APPROVAL_REQUIRED");
  // Verify the immutable accounting chain before any new reservation.
  const names=["ledger","natural-ledger","timing-ledger","approval-timing-ledger"];
  const texts=names.map(n=>readFileSync(`${root}/${n}.json`,"utf8")),prior=texts.map(t=>JSON.parse(t));
  let base=occupied(prior[0]);
  if(prior[1].baselineHash!==hash(texts[0]))throw Error("BASELINE_CHANGED");
  for(let i=1;i<4;i++){
    const p=prior[i];
    if(!p.finished||(p.baselineOccupiedMicro??p.priorOccupiedMicro)!==base||
      Object.values(p.entries).some((e:any)=>e.bound===null))throw Error("PRIOR_NOT_FINAL");
    base=probeOccupied(base,p.entries);
  }
  if(prior[2].priorHash!==hash(texts[1])||prior[3].priorTimingHash!==hash(texts[2]))throw Error("CHAIN_CHANGED");
  if(base+2_000_000>20_000_000)throw Error("CAMPAIGN_BUDGET_EXHAUSTED");
  const lock=openSync(`${root}/hint.lock`,"wx",0o600);closeSync(lock);
  const ledger:any={capMicro:20_000_000,subcapMicro:2_000_000,priorOccupiedMicro:base,
    priorHashes:texts.map(hash),entries:{},results:[],audioStored:false,finished:false};
  const save=()=>{
    const file=`${root}/hint-ledger.json`,fd=openSync(file+".next","w",0o600);
    try{writeFileSync(fd,JSON.stringify(ledger,null,2));fsyncSync(fd);}finally{closeSync(fd);}
    renameSync(file+".next",file);
  };
  save();
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:2,ssl:false});
  const store=new PgMeetingStore(pool),token=randomBytes(32).toString("hex");
  let user:string|undefined,meetingId:string|undefined,browser:Awaited<ReturnType<typeof smokeBrowser>>|undefined;
  let spent=0,held=0,firstPaid=false;
  const HINT_ENVELOPE=200_000;
  const reserve=(n:number)=>{
    if(!Number.isSafeInteger(n)||n<=0||spent+held+n+HINT_ENVELOPE>2_000_000)throw Error("SMOKE_CAP");
    held+=n;
  };
  const settle=(reserve:number,bound:number|null)=>{
    if(bound===null||!Number.isSafeInteger(bound)||bound<0||bound>reserve)throw Error("UNKNOWN_STOP");
    held-=reserve;spent+=bound;
    ledger.knownSyntheticUpperMicro=spent;ledger.pendingSyntheticMicro=held;save();
  };
  try{
    const emails=(process.env.BENCHMARK_ADMIN_EMAILS??"").split(",").map(s=>s.trim()).filter(Boolean);
    if(emails.length!==1)throw Error("SOLE_OWNER_REQUIRED");
    const result=await pool.query("SELECT id FROM users WHERE lower(email)=lower($1)",[emails[0]]);
    if(result.rows.length!==1)throw Error("OWNER_NOT_FOUND");
    user=result.rows[0].id;
    await pool.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '15 minutes')",[token,user]);
    const origin=`https://${process.env.REPLIT_DEV_DOMAIN}`;
    if(!origin.endsWith(".replit.dev"))throw Error("DEV_ORIGIN_REQUIRED");
    const status=await fetch(origin+"/api/admin/meeting/status",{headers:{Authorization:`Bearer ${token}`}});
    const readiness=await status.json();
    if(!status.ok||!readiness.hintStageEnabled||!readiness.hintTariffReady||
      readiness.hintModel!=="gpt-5.6-terra"||!readiness.databaseReady)throw Error("SERVER_NOT_READY");
    const m=await store.create(user!,{mode:"meeting",auto:true,hints:true,guestVoice:false,goal:"",
      syntheticStageC:true},{checked:true,textOnly:true,noAudioRetention:true,ownerApprovedSubcapMicro:2_000_000});
    meetingId=m.id;
    ledger.meetingId=m.id;save();
    await pool.query("UPDATE meeting_sessions SET budget_limit_micro_usd=$2 WHERE id=$1 AND owner_id=$3",
      [m.id,HINT_ENVELOPE,user]);
    browser=await smokeBrowser(origin,token,readFileSync("server/meeting/public/meeting.js","utf8"));
    await browser.evaluate(`window.meetingSmoke.setSession(${JSON.stringify(m)});
      document.getElementById('modeTitle').textContent='Синтетический Dev-прогон · реальные ответы Hint';
      document.getElementById('modeDescription').textContent='Без Zoom и микрофона; аудио не сохраняется. Общий подлимит $2 внутри серии $20.';true`);
    ledger.entries.smoke={reserve:2_000_000,bound:null};save();
    const journal:any[]=[];
    let reserveByKey=new Map<string,number>();
    const syntheticStore:any={
      get:(o:string,id:string)=>store.get(o,id),
      reserve:async(_o:string,_id:string,key:string,_model:string,n:number)=>{
        if(reserveByKey.has(key))throw Error("REPLAY");reserve(n);reserveByKey.set(key,n);
      },
      settle:async(_o:string,_id:string,key:string,n:number|null)=>settle(reserveByKey.get(key)!,n),
      event:async(o:string,id:string,event:any)=>{journal.push(event);await store.event(o,id,event);},
    };
    const engine=new MeetingEngine(syntheticStore,openaiRealtimeTranslationProvider);
    for(const text of [
      "Please confirm your current address and immigration status.",
      "Do you understand the document, or would you like me to explain the deadline?",
    ]){
      const ttsBound=Buffer.byteLength(text)*30;reserve(ttsBound);firstPaid=true;
      const audio=await fetch("https://api.openai.com/v1/audio/speech",{
        method:"POST",headers:{"Content-Type":"application/json",Authorization:`Bearer ${process.env.OPENAI_API_KEY}`},
        body:JSON.stringify({model:"tts-1-hd",voice:"onyx",input:text,response_format:"pcm"}),
        signal:AbortSignal.timeout(30_000)});
      if(!audio.ok)throw Error("TTS_FAILED");
      const pcm=Buffer.from(await audio.arrayBuffer());
      if(!pcm.length||pcm.length%2||pcm.length>15*48000)throw Error("TTS_LENGTH");
      settle(ttsBound,ttsBound);
      const turnId=randomUUID();
      const end=await browser.evaluate(`window.meetingSmoke.hideHint();
        document.getElementById('hintTray').removeAttribute('data-latency-ms');performance.now()`);
      let ui:Promise<any>|undefined,stt="";
      const events:any[]=[];
      await engine.turn(user!,m.id,{turnId,speaker:"guest",audio:pcm.toString("base64")},event=>{
        events.push(event);
        if(event.type==="source"){
          stt=event.text;
          ui=browser!.evaluate(`window.meetingSmoke.source(${JSON.stringify(turnId)},${JSON.stringify(event.text)},${end})`);
        }
      },AbortSignal.timeout(40_000));
      await ui;
      for(let i=0;i<100;i++){
        if(await browser.evaluate("!!document.getElementById('hintTray').dataset.latencyMs"))break;
        await new Promise(r=>setTimeout(r,50));
      }
      const screen=await browser.evaluate(`({
        latencyMs:Number(document.getElementById('hintTray').dataset.latencyMs)||null,
        visible:!document.getElementById('hintTray').hidden,
        cards:[...document.querySelectorAll('.hint-card')].map(c=>({en:c.querySelector('p').textContent,ru:c.querySelector('small').textContent}))
      })`);
      ledger.results.push({input:text,stt,translation:events.find(e=>e.type==="translation")?.text,...screen,
        timingMethod:"synthetic_buffer_end_to_browser_paint_plus_500ms_vad_estimate",
        withVadEstimateMs:screen.latencyMs===null?null:screen.latencyMs+500});
      save();
      if(!screen.visible||screen.latencyMs===null||!screen.cards.length)throw Error("HINT_NOT_DISPLAYED");
    }
    await browser.screenshot("docs/meeting-stage-c.png");
    const report=await store.report(user!,m.id) as any;
    if(report.budget.some((e:any)=>e.state!=="bounded"))throw Error("HINT_USAGE_UNKNOWN");
    const hintUpper=Number(report.meeting.settled_micro_usd);
    if(held!==0||hintUpper>HINT_ENVELOPE)throw Error("UNSETTLED");
    ledger.entries.smoke.bound=spent+hintUpper;ledger.hintUpperMicro=hintUpper;
    ledger.finished=true;ledger.occupiedMicro=base+spent+hintUpper;save();
    console.log(JSON.stringify({finished:true,priorMicro:base,costUpperMicro:spent+hintUpper,
      remainingMicro:20_000_000-ledger.occupiedMicro,results:ledger.results}));
  }finally{
    if(!firstPaid&&ledger.entries.smoke){ledger.entries.smoke.bound=0;save();}
    if(meetingId&&user)await store.end(user,meetingId).catch(()=>{});
    await browser?.close();
    await pool.query("UPDATE sessions SET expires_at=now() WHERE id=$1 AND user_id=$2",[token,user]).catch(()=>{});
    await pool.end();
  }
}
main().catch(()=>{console.error("MEETING_HINT_SMOKE_STOPPED_NO_RETRY");process.exitCode=1;});
