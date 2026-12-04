/**
 * Explicit owner-approved $30 Dev campaign. Real protected page, real capture
 * worklet/VAD, HTTP APIs, PG ledger and providers. Only hardware buses are
 * synthetic; no physical Mac/BlackHole/Zoom claim. PCM stays in memory.
 * Never deletes data or changes schema. Expire the temporary login on exit.
 */
import {readFileSync,writeFileSync,mkdirSync,openSync,closeSync,fsyncSync,renameSync,existsSync,readdirSync} from "node:fs";
import {randomBytes} from "node:crypto";
import {Pool} from "pg";
import {smokeBrowser} from "./meeting-smoke-browser";

const baseRoot="generated-artifacts/meeting-full-rehearsal";
const run=process.argv.find(a=>a.startsWith("--run="))?.slice(6)||"run1";
if(!/^[a-z0-9-]+$/.test(run))throw Error("INVALID_RUN");
const root=baseRoot+"/"+run;
const allFixtures=[
  {id:"greeting-en",speaker:"guest",text:"Hello. I am your lawyer. Can you hear me clearly?"},
  {id:"greeting-ru",speaker:"owner",text:"Да, я понимаю. Спасибо."},
  {id:"status-en",speaker:"guest",text:"Your immigration status has not changed. Please do not sign until we review the document."},
  {id:"status-ru",speaker:"owner",text:"Мой иммиграционный статус не изменился. Я ещё не подписал документ."},
  {id:"date-en",speaker:"guest",text:"The filing deadline is March fifteenth, twenty twenty seven. We need your signature."},
  {id:"date-ru",speaker:"owner",text:"Срок подачи — пятнадцатое марта две тысячи двадцать седьмого года."},
  {id:"address-ru",speaker:"owner",text:"Мой адрес: двести пятнадцать Мэйн-стрит, квартира двенадцать."},
  {id:"case-en",speaker:"guest",text:"Please confirm your case number, A two one five zero four six seven eight nine."},
  {id:"case-ru",speaker:"owner",text:"Номер моего дела: A два один пять ноль четыре шесть семь восемь девять."},
  {id:"name-ru",speaker:"owner",text:"Меня зовут Анна Петрова. Моего адвоката зовут Сара Джонсон."},
  {id:"documents-en",speaker:"guest",text:"Please bring the original passport and a copy of the signed document."},
  {id:"mixed-ru",speaker:"owner",text:"Я получил notice of hearing. Мне нужно проверить дату и адрес."},
  {id:"english-original",speaker:"owner",text:"Yes, I understand. Please explain the next step."},
  {id:"short-name",speaker:"owner",text:"Сара."},
];
const controlsOnly=process.argv.includes("--controls-only");
const bargeOnly=process.argv.includes("--barge-only");
const reviewOnly=process.argv.includes("--review-only");
const uiOnly=process.argv.includes("--ui-only");
const fixtures=uiOnly?[]:reviewOnly?allFixtures.filter(f=>["greeting-ru","name-ru"].includes(f.id)):
  bargeOnly?allFixtures.filter(f=>f.id==="greeting-ru"):
  controlsOnly?allFixtures.filter(f=>["greeting-ru","case-ru","name-ru","english-original"].includes(f.id)):allFixtures;
const ledger:any={capMicro:30_000_000,ttsUpperMicro:0,transcriptionUpperMicro:0,
  pendingMicro:0,meetingId:null,results:[],checks:{},audioStored:false,finished:false};
function save(){
  const f=root+"/ledger.json",fd=openSync(f+".next","w",0o600);
  try{writeFileSync(fd,JSON.stringify(ledger,null,2));fsyncSync(fd);}finally{closeSync(fd);}
  renameSync(f+".next",f);
}
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
let spent=0;
function reserve(n:number){
  if(ledger.pendingMicro||spent+n>ledger.capMicro)throw Error("TEST_CAP_OR_UNKNOWN_STOP");
  ledger.pendingMicro=n;save();
}
function settle(n:number){if(n>ledger.pendingMicro)throw Error("TEST_RESERVE_EXCEEDED");spent+=n;ledger.pendingMicro=0;ledger.occupiedMicro=spent;save();}
async function main(){
  if(process.env.NODE_ENV!=="development"||process.env.REPLIT_DEPLOYMENT==="1"||
    !process.argv.includes("--owner-approved-30")||!process.env.REPLIT_DEV_DOMAIN?.endsWith(".replit.dev"))
    throw Error("DEV_APPROVAL_REQUIRED");
  mkdirSync(root,{recursive:true});closeSync(openSync(root+"/campaign.lock","wx",0o600));save();
  // Each retry retains the preceding attempt's whole unknown envelope.
  const previous=[baseRoot+"/ledger.json",...readdirSync(baseRoot,{withFileTypes:true})
    .filter(e=>e.isDirectory()&&e.name!==run).map(e=>baseRoot+"/"+e.name+"/ledger.json")].filter(existsSync);
  spent=Math.max(0,...previous.map(p=>{const l=JSON.parse(readFileSync(p,"utf8"));return Number(l.occupiedMicro||0)+Number(l.pendingMicro||0);}));
  ledger.priorOccupiedMicro=spent;ledger.occupiedMicro=spent;save();
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:2,ssl:false});
  const token=randomBytes(32).toString("base64url");
  const origin=`https://${process.env.REPLIT_DEV_DOMAIN}`;
  let browser:Awaited<ReturnType<typeof smokeBrowser>>|undefined,owner:string|undefined;
  const api=async(path:string,body?:any)=>{
    const r=await fetch(origin+"/api/admin/meeting"+path,{method:body===undefined?"GET":"POST",
      headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
      body:body===undefined?undefined:JSON.stringify(body)});
    const data=await r.json();if(!r.ok)throw Error(data.error||"MEETING_HTTP_FAILED");return data;
  };
  const page=async(expression:string)=>browser!.evaluate(expression);
  const screen=async(name:string)=>{await page("window.scrollTo(0,0)");await browser!.screenshot(`${root}/${name}.png`);};
  try{
    const emails=(process.env.BENCHMARK_ADMIN_EMAILS??"").split(",").map(s=>s.trim()).filter(Boolean);
    if(emails.length!==1)throw Error("SOLE_OWNER_REQUIRED");
    const u=await pool.query("SELECT id FROM users WHERE lower(email)=lower($1)",[emails[0]]);
    if(u.rows.length!==1)throw Error("OWNER_NOT_FOUND");owner=u.rows[0].id;
    await pool.query("INSERT INTO sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '90 minutes')",[token,owner]);
    const status=await api("/status");
    if(!status.paidReady||!status.hintStageEnabled||status.meetingCapMicro!==40_000_000||
      status.maxSeconds!==5400||status.tariffs.realtime.model!=="gpt-realtime")throw Error("SERVER_NOT_READY");
    ledger.status=status;save();
    // Instrument only this CDP response, not application files/routes.
    const source=readFileSync("server/meeting/public/meeting.js","utf8")
      .replace('import { audioBuses } from "./preflight.js";',
        'import { audioBuses as physicalBuses } from "./preflight.js"; const audioBuses=()=>window.__meetingBuses||physicalBuses();')
      .replace("players.push(player);source.start(when);",
        'players.push(player);source.start(when); if(window.__outputs)window.__outputs.push({speaker,source:ui.source.textContent,target:ui.target.textContent,pcm:encode(samples),started:performance.now(),turnId});')
      +`\nwindow.meetingRun={startMeeting,endMeeting,hideHint,turn,
        state:()=>({id:meeting?.id,paused,connectionHealthy,inflight:[...inflight],
          queued:queuedTurns.owner.length+queuedTurns.guest.length,approvals:approvals.size,
          paidReady:readiness?.paidReady,notice:document.getElementById("meetingNotice").textContent}),
        auto(v){if(meeting)meeting.config.auto=v;},
        pause(v){document.dispatchEvent(new CustomEvent("meeting-pause",{detail:v}));},
        outputCount:()=>players.length};`;
    browser=await smokeBrowser(origin,token,source);
    for(let i=0;i<100;i++){if((await page("window.meetingRun.state()")).paidReady)break;await sleep(50);}
    await screen("01-preflight");
    await page(`(async()=>{
      const zoom=new AudioContext({sampleRate:24000}),headphones=new AudioContext({sampleRate:24000});
      await zoom.resume();await headphones.resume();
      window.__meetingBuses={zoom,headphones,ownerSource:zoom.createGain(),guestStereo:headphones.createGain(),paused:false};
      // Real microphones keep supplying zeros between phrases. A disconnected
      // synthetic BufferSource does not; preserve that continuous clock for VAD.
      window.__silence=[];
      for(const [ctx,target] of [[zoom,window.__meetingBuses.ownerSource],[headphones,window.__meetingBuses.guestStereo]]){
        const s=ctx.createConstantSource();s.offset.value=0;s.connect(target);s.start();window.__silence.push(s);
      }
      window.__outputs=[];window.confirm=()=>true;
      window.feed=async(speaker,b64)=>{
        const bus=window.__meetingBuses,ctx=speaker==="owner"?bus.zoom:bus.headphones;
        const raw=atob(b64),floats=new Float32Array(raw.length/2);
        for(let i=0;i<floats.length;i++){let v=raw.charCodeAt(2*i)|(raw.charCodeAt(2*i+1)<<8);if(v>=32768)v-=65536;floats[i]=v/32768;}
        const b=ctx.createBuffer(1,floats.length,24000);b.getChannelData(0).set(floats);
        const s=ctx.createBufferSource();s.buffer=b;s.connect(speaker==="owner"?bus.ownerSource:bus.guestStereo);
        window.__feedEnded=null;await new Promise(resolve=>{s.onended=()=>{window.__feedEnded=performance.now();s.disconnect();resolve(true);};s.start();});
        return window.__feedEnded;
      };
      document.getElementById("meetingConsent").checked=true;
      document.getElementById("hintEnabled").checked=true;
      document.getElementById("autoLanguage").checked=${!controlsOnly};
      document.getElementById("reviewAll").checked=${reviewOnly};
      document.getElementById("meetingConsent").dispatchEvent(new Event("change"));
      await window.meetingRun.startMeeting();return window.meetingRun.state();
    })()`);
    const state=await page("window.meetingRun.state()");
    if(!state.id){ledger.startFailure=state;await screen("start-failed");throw Error("UI_START_FAILED");}
    ledger.meetingId=state.id;save();
    // Stronger $30 test subcap in the existing session, never increases the
    // production/user cap; includes TTS and output-STT through local accounting.
    await pool.query("UPDATE meeting_sessions SET budget_limit_micro_usd=$2 WHERE id=$1 AND owner_id=$3",
      [state.id,29_000_000,owner]);
    await screen("02-started");
    const waitTurn=async(before:number)=>{
      for(let i=0;i<1600;i++){
        const s=await page(`({count:document.querySelectorAll(".utterance").length,
          ...window.meetingRun.state(),notice:document.getElementById("meetingNotice").textContent,
          delivery:document.querySelector(".utterance:last-child small:last-of-type")?.textContent,
          hintStatus:document.getElementById("hintStatus").textContent})`);
        if(s.count>before&&!s.inflight.length&&!s.queued&&!s.hintStatus.includes("думает"))return s;
        if(!s.connectionHealthy){await screen("error");throw Error("BROWSER_SESSION_BLOCKED");}
        await sleep(50);
      }
      throw Error("BROWSER_TURN_TIMEOUT");
    };
    let dbPrior=0;
    for(const f of fixtures){
      const ttsBound=Buffer.byteLength(f.text)*30;reserve(ttsBound);
      const r=await fetch("https://api.openai.com/v1/audio/speech",{method:"POST",
        headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`,"Content-Type":"application/json"},
        body:JSON.stringify({model:"tts-1-hd",voice:"onyx",input:f.text,response_format:"pcm"}),
        signal:AbortSignal.timeout(45000)});
      if(!r.ok)throw Error(`TTS_HTTP_${r.status}`);
      const pcm=Buffer.from(await r.arrayBuffer());settle(ttsBound);ledger.ttsUpperMicro+=ttsBound;
      if(!pcm.length||pcm.length>14*48000)throw Error("FIXTURE_TOO_LONG");
      const before=await page("document.querySelectorAll('.utterance').length");
      const outBefore=await page("window.__outputs.length");
      reserve(3_000_000);
      if(controlsOnly&&f.id==="greeting-ru"){
        const prior=await api(`/sessions/${state.id}/export`);
        await page("window.meetingRun.pause(true)");
        await page(`window.feed("owner",${JSON.stringify(pcm.toString("base64"))})`);
        await sleep(800);
        const after=await api(`/sessions/${state.id}/export`);
        ledger.checks.voicedPauseNoProvider=prior.budget.length===after.budget.length;
        await screen("pause-voiced");
        await page("window.meetingRun.pause(false)");
      }
      const end=await page(`window.feed(${JSON.stringify(f.speaker)},${JSON.stringify(pcm.toString("base64"))})`);
      await sleep(1100); // include final VAD silence and every split segment
      const screenState=await waitTurn(before);
      const result=await page(`(()=>{
        const rows=[...document.querySelectorAll(".utterance")].slice(${before}),u=rows.at(-1);
        return {source:rows.map(r=>r.querySelector("p").textContent).join(" "),
          target:rows.map(r=>r.querySelector(".meaning").textContent).join(" "),
          segments:rows.map(r=>r.textContent),
          delivery:u.querySelector("small:last-of-type").textContent,approval:window.meetingRun.state().approvals>0,
          approvalCount:window.meetingRun.state().approvals,
          hintVisible:!document.getElementById("hintTray").hidden,
          hints:[...document.querySelectorAll(".hint-card")].map(c=>c.textContent),
          hintMs:Number(document.getElementById("hintTray").dataset.latencyMs)||null,
          outputBeforeApproval:window.__outputs.length-${outBefore},
          processingFromBufferEndMs:performance.now()-${end}};
      })()`);
      await screen(f.id);
      if(result.approval){
        // First exercise Esc on an actual sensitive turn, otherwise Enter.
        const cancel=f.id==="date-ru";
        for(let a=0;a<result.approvalCount;a++){
          const priorOutputs=await page("window.__outputs.length");
          await page(`document.dispatchEvent(new KeyboardEvent("keydown",{key:${JSON.stringify(cancel?"Escape":"Enter")},bubbles:true}))`);
          if(!cancel){
            for(let i=0;i<100;i++){if(await page(`window.__outputs.length>${priorOutputs}`))break;await sleep(30);}
            for(let i=0;i<1000;i++){if(await page("window.meetingRun.outputCount()===0"))break;await sleep(30);}
          }
        }
        result.action=cancel?"Esc":"Enter";
        result.outputAfterAction=await page(`window.__outputs.length-${outBefore}`);
      }
      if(bargeOnly){
        result.playingBeforeBarge=await page("window.meetingRun.outputCount()>0");
        const oldTurn=await page("window.__outputs.at(-1)?.turnId");
        await page(`window.feed("owner",${JSON.stringify(pcm.toString("base64"))})`);
        await sleep(1100);await waitTurn(before+1);
        const events=(await api(`/sessions/${state.id}/export`)).events;
        result.bargeStoppedOldOutput=events.some((e:any)=>e.turn_id===oldTurn&&e.delivery_status==="partial");
        await screen("barge-in");
      }
      const outputs=await page(`window.__outputs.slice(${outBefore})`);
      if(outputs.length){
        const o=outputs[0];result.firstScheduledSoundMs=o.started-end;
        const outputPcm=Buffer.concat(outputs.map((o:any)=>Buffer.from(o.pcm,"base64")));
        result.outputSeconds=outputPcm.length/48000;
        if(controlsOnly&&f.id==="greeting-ru"){
          result.playingBeforePause=await page("window.meetingRun.outputCount()>0");
          await page("window.meetingRun.pause(true)");
          result.pauseDuringOutput=await page("window.meetingRun.outputCount()===0");
          await screen("pause-during-speech");
          await page("window.meetingRun.pause(false)");
        }
        if(controlsOnly&&f.id==="english-original"){
          result.playingBeforeStop=await page("window.meetingRun.outputCount()>0");
          await page('document.querySelector(".utterance:last-child button").click()');
          result.stopDuringOutput=await page("window.meetingRun.outputCount()===0");
          await screen("stop-during-speech");
        }
        for(let i=0;i<1000;i++){if(await page("window.meetingRun.outputCount()===0"))break;await sleep(30);}
        // Read what was ACTUALLY scheduled, not the EN text used as its label.
        reserveOutputCheck: {
          const report=await api(`/sessions/${state.id}/export`);
          if(report.budget.some((e:any)=>e.state!=="bounded"))throw Error("USAGE_UNKNOWN_STOP");
          const db=Number(report.meeting.settled_micro_usd);
          settle(db-dbPrior);dbPrior=db;
          reserve(120000);
          const bytes=outputPcm,wav=Buffer.alloc(44+bytes.length);
          wav.write("RIFF");wav.writeUInt32LE(36+bytes.length,4);wav.write("WAVEfmt ",8);
          wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
          wav.writeUInt32LE(24000,24);wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
          wav.write("data",36);wav.writeUInt32LE(bytes.length,40);bytes.copy(wav,44);
          const form=new FormData();form.set("file",new Blob([wav],{type:"audio/wav"}),"synthetic-output.wav");
          form.set("model","gpt-4o-mini-transcribe");
          const transcript=await fetch("https://api.openai.com/v1/audio/transcriptions",{method:"POST",
            headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`},body:form,signal:AbortSignal.timeout(30000)});
          if(!transcript.ok)throw Error("OUTPUT_STT_FAILED");
          const t=await transcript.json();result.outputStt=t.text;
          result.russianInScheduledZoomAudio=/\p{Script=Cyrillic}/u.test(t.text??"");
          settle(120000);ledger.transcriptionUpperMicro+=120000;
        }
      }else{
        const report=await api(`/sessions/${state.id}/export`);
        if(report.budget.some((e:any)=>e.state!=="bounded"))throw Error("USAGE_UNKNOWN_STOP");
        const db=Number(report.meeting.settled_micro_usd);settle(db-dbPrior);dbPrior=db;
      }
      ledger.results.push({...f,...result,screenState});save();
      console.log(JSON.stringify({fixture:f.id,...result}));
      if(screenState.notice||!screenState.connectionHealthy)throw Error("UI_ERROR_STOP");
      if(result.russianInScheduledZoomAudio)throw Error("RUSSIAN_OUTPUT_STOP");
    }
    // No provider request for pause, quiet/noise or column swap.
    const requestCount=async()=>(await api(`/sessions/${state.id}/export`)).budget.length;
    const n=await requestCount(),quiet=Buffer.alloc(48000).toString("base64");
    await page("window.meetingRun.pause(true)");
    await page(`window.feed("owner",${JSON.stringify(quiet)})`);
    await screen("pause");
    ledger.checks.pauseNoProvider=(await requestCount())===n;
    await page("window.meetingRun.pause(false)");
    await page(`window.feed("owner",${JSON.stringify(quiet)})`);
    await sleep(800);
    ledger.checks.silenceNoProvider=(await requestCount())===n;
    const noise=Buffer.alloc(48000);
    for(let i=0;i<noise.length;i+=2)noise.writeInt16LE(i%4===0?150:-150,i);
    await page(`window.feed("owner",${JSON.stringify(noise.toString("base64"))})`);
    await sleep(800);ledger.checks.quietNoiseNoProvider=(await requestCount())===n;
    await page('document.getElementById("swap").click()');await screen("columns-swapped");
    ledger.checks.columnsSwapped=await page('document.getElementById("columns").classList.contains("swapped")');
    if(controlsOnly||reviewOnly||uiOnly){
      await browser.offline(true);await sleep(12000);await screen("network-error");
      ledger.checks.networkFailure=await page(`({healthy:window.meetingRun.state().connectionHealthy,
        outputs:window.meetingRun.outputCount(),notice:document.getElementById("meetingNotice").textContent})`);
      await browser.offline(false);
    }
    await page("window.meetingRun.endMeeting()");await screen("ended");
    ledger.checks.ended=(await api(`/sessions/${state.id}`)).status==="ended";
    ledger.finished=true;ledger.dbUpperMicro=dbPrior;ledger.occupiedMicro=spent;save();
  }finally{
    if(ledger.meetingId)await api(`/sessions/${ledger.meetingId}/end`,{}).catch(()=>{});
    await browser?.close();
    await pool.query("UPDATE sessions SET expires_at=now() WHERE id=$1 AND user_id=$2",[token,owner]).catch(()=>{});
    await pool.end();save();
  }
}
main().catch(e=>{ledger.error=e instanceof Error?e.message:"CAMPAIGN_FAILED";save();console.error(ledger.error);process.exitCode=1;});
