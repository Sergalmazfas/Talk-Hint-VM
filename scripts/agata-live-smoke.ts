/** Opt-in paid audio smoke. Fixture owner only; no plan confirmation, mail, or telephone APIs.
 * Uses installed Chromium over CDP, not a new app or browser SDK. Never prints call credentials.
 */
import { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import WebSocket from "ws";
import { ChatRepository } from "../server/chat/repository";
import { ChatService } from "../server/chat/service";
import { ResponsesChatProvider } from "../server/chat/provider";
import { AgataProvider } from "../server/chat/agata/provider";
import { AgataRuntime } from "../server/chat/agata/runtime";
import { sendMessage } from "../server/chat/contracts";
import { smokeCost } from "./agata-smoke-cost";

const directory = "generated-artifacts/agata";
// Historical $1 tests have unreported interrupted requests. Re-enabling paid
// diagnostics requires owner review/reconciliation, not deleting the local log.
const paidDiagnosticsSuspended = true;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
async function main() {
  if(process.argv.includes("--reprice-only")){
    if(process.env.NODE_ENV!=="development")throw Error("DEV_ONLY");
    const results=JSON.parse(await readFile(`${directory}/live-results.json`,"utf8"));
    const pricingPool=new Pool({connectionString:process.env.DATABASE_URL});
    try{
      for(const result of results)if(result.messages){
        const owner=(await pricingPool.query("SELECT user_id FROM chat_conversations WHERE id=$1",[result.conversationId])).rows[0]?.user_id;
        if(!owner?.startsWith("__agata_paid_smoke_"))throw Error("NOT_A_FIXTURE_OWNER");
        const stored=(await pricingPool.query("SELECT sequence,role,text FROM chat_messages WHERE user_id=$1 AND conversation_id=$2 ORDER BY sequence",
          [owner,result.conversationId])).rows;
        if(!result.messages.every((m:any,i:number)=>stored[i]?.role===m.role&&stored[i]?.text===m.text))throw Error("FIXTURE_HISTORY_CHANGED");
        result.messages.forEach((m:any,i:number)=>m.sequence=stored[i].sequence);
        Object.assign(result,smokeCost(result));
      }
    }finally{await pricingPool.end();}
    await writeFile(`${directory}/live-results.json`,JSON.stringify(results,null,2));
    console.log(JSON.stringify({cases:results.filter((r:any)=>r.messages).map((r:any)=>({language:r.language,
      followUp:r.followUp,costUpperUsd:r.costUpperUsd,providerReportedUsd:r.providerReportedUsd,
      held:r.unreportedRequests})),totalUpperUsd:results.reduce((n:number,r:any)=>n+(r.costUpperUsd??0),0)}));
    return;
  }
  if(paidDiagnosticsSuspended)throw Error("PAID_TEST_BUDGET_UNRECONCILED");
  const language = process.argv[2];
  if (process.env.NODE_ENV !== "development" || !process.argv.includes("--paid-authorized") ||
      !["ru","es","en"].includes(language) || !process.env.REPLIT_DEV_DOMAIN) throw Error("EXPLICIT_DEV_PAID_OPT_IN_REQUIRED");
  await mkdir(directory, {recursive:true});
  let previous: any[]=[];
  try { previous=JSON.parse(await readFile(`${directory}/live-results.json`,"utf8")); } catch {}
  const followUp=language==="en"&&process.argv.includes("--follow-up");
  // Reserve voice <=60s at $0.10/min + $0.65 for one bounded existing chat generation.
  const spent=previous.reduce((n,r)=>n+(r.costUpperUsd??0.725),0);
  const reservation=0.75;
  if (previous.some(r=>r.unreportedRequests?.some((p:any)=>p.reason)) ||
    spent+reservation>1 || previous.some(r=>r.language===language && !r.error && (r.followUp===true||!followUp) &&
    r.audio?.energy>0.00001 && r.transcript?.some((t:any)=>t.role==="agent"))) throw Error("SMOKE_BUDGET_OR_DUPLICATE_STOP");
  let fixtureUser=`__agata_paid_smoke_${randomUUID()}`;
  const pool=new Pool({connectionString:process.env.DATABASE_URL});
  const repo=new ChatRepository(pool), chat=new ChatService(repo,new ResponsesChatProvider(),{} as any);
  const provider=new AgataProvider();
  const create=provider.create.bind(provider);
  provider.create=(agent,session)=>create(agent,{...session,seconds:60});
  const runtime=new AgataRuntime(pool,chat,provider);
  let session: any, browser: ReturnType<typeof spawn>|undefined, cdp: WebSocket|undefined;
  let signalId:string|undefined;
  const result: any={language,followUp,startedAt:new Date().toISOString(),paidLimitTotalUsd:1,reservationUpperUsd:reservation};
  const server=createServer(async(req,res)=>{
    if(req.url!=="/signal"){res.writeHead(200,{"Content-Type":"text/html"});res.end("<title>Agata protocol test</title>");return;}
    try{
      let body="";for await(const chunk of req)body+=chunk;
      const answer=await fetch(`https://api.retellai.com/webrtc-proxy/${session.callId}/v1/webrtc/sessions`,{
        method:"POST",headers:{Authorization:`Bearer ${session.accessToken}`,"Content-Type":"application/json"},body});
      const data=await answer.json(); if(answer.status===201)signalId=data.session_id;
      res.writeHead(answer.status,{"Content-Type":"application/json"});res.end(JSON.stringify(data));
    }catch{res.writeHead(502);res.end("{}");}
  });
  try{
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    let conversation:any;
    if(followUp){
      const earlier=previous.find(r=>r.language==="en"&&r.seededContext&&r.state==="ended");
      if(!earlier)throw Error("NO_OWNED_FIXTURE");
      const owned=(await pool.query("SELECT id,user_id FROM chat_conversations WHERE id=$1",[earlier.conversationId])).rows[0];
      if(!owned?.user_id?.startsWith("__agata_paid_smoke_"))throw Error("NOT_A_FIXTURE_OWNER");
      fixtureUser=owned.user_id;conversation=owned;
      result.beforeSequence=(await pool.query("SELECT coalesce(max(sequence),0) AS n FROM chat_messages WHERE user_id=$1",[fixtureUser])).rows[0].n;
    }else conversation=await repo.create(fixtureUser,randomUUID());
    const known:Record<string,string>={
      ru:"Это данные Dev-проверки, не разрешение запускать звонок. Подготовить Кате звонок в 1818 Park, город Hollywood, Florida, США (город и адресата я подтверждаю): узнать наличие студии 700 с 1 декабря 2026 на 12 месяцев, бюджет до $2000 в месяц, один взрослый, без питомцев, одна машина. Ожидаемый итог: наличие, общая месячная цена и возможность просмотра. Номер +14055550123 тестовый, я подтверждаю номер как источник. Звонок на английском, сейчас, только узнать. Ничего не бронировать, не платить, личные и платёжные данные не сообщать. Автоответчик пропустить. Если условия неизвестны — спросить меня; других требований нет. Все эти условия подтверждаю; карточку подготовить можно, запуск пока запрещён.",
      en:"Confirmed Dev fixture facts, not permission to dial: prepare a Hint plan for MY own call, not Secretary. Ask a fictional tire shop for one NEW 295/75R22.5 drive-axle tire on a semi truck, installed today, all-in price no more than $400 including labor/tax/disposal, arrival in one hour, no brand preference. Expected result: confirm stock and all-in price before I decide whether to visit. English call, test phone +14055550123 is owner-confirmed. Only ask, no order/reservation/payment, no personal/payment disclosures. Skip voicemail. All requirements confirmed; prepare the card but do not save or launch automatically.",
    };
    if(known[language]&&!followUp){
      const seeded=await repo.accept(fixtureUser,conversation.id,sendMessage.parse({clientRequestId:randomUUID(),text:known[language]}),true);
      await repo.save(fixtureUser,seeded.reply.id,"","interrupted");
      await pool.query(`UPDATE chat_messages SET usage='{"visibility":"admin","fixtureSeed":true}'::jsonb
        WHERE user_id=$1 AND id=$2`,[fixtureUser,seeded.reply.id]);
      result.seededContext=true;
    }
    session=await runtime.create(fixtureUser,conversation.id,`https://${process.env.REPLIT_DEV_DOMAIN}`,
      {clientRequestId:randomUUID(),language});
    result.sessionId=session.sessionId;result.callId=session.callId;result.conversationId=conversation.id;
    browser=spawn("chromium",["--headless","--no-sandbox","--disable-dev-shm-usage","--remote-debugging-port=0",
      "--autoplay-policy=no-user-gesture-required","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${process.cwd()}/${directory}/${language}.wav%noloop`,
      `--user-data-dir=/tmp/agata-smoke-${randomUUID()}`,"about:blank"],{stdio:["ignore","ignore","pipe"]});
    const debugging=await new Promise<string>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error("CHROMIUM_START_TIMEOUT")),10000);
      browser!.stderr!.on("data",chunk=>{const m=/DevTools listening on (ws:\/\/\S+)/.exec(String(chunk));if(m){clearTimeout(timer);resolve(m[1]);}});
    });
    cdp=new WebSocket(debugging);await new Promise<void>((resolve,reject)=>{cdp!.once("open",resolve);cdp!.once("error",reject);});
    let sequence=0;const requests=new Map<number,{resolve:(v:any)=>void,reject:(e:any)=>void}>();
    cdp.on("message",bytes=>{const event=JSON.parse(String(bytes)),pending=requests.get(event.id);if(pending){requests.delete(event.id);
      event.error?pending.reject(Error("CDP_COMMAND_FAILED")):pending.resolve(event.result);}});
    const command=(method:string,params:any={},sessionId?:string)=>new Promise<any>((resolve,reject)=>{
      const id=++sequence;requests.set(id,{resolve,reject});cdp!.send(JSON.stringify({id,method,params,sessionId}));});
    const port=(server.address() as any).port;
    const target=await command("Target.createTarget",{url:`http://127.0.0.1:${port}`});
    const attached=await command("Target.attachToTarget",{targetId:target.targetId,flatten:true});
    await wait(300);
    await runtime.joined(fixtureUser,session.sessionId);
    const connected=await command("Runtime.evaluate",{awaitPromise:true,returnByValue:true,expression:`(async()=>{
      const config=${JSON.stringify({iceServers:session.iceServers})};
      const pc=window.pc=new RTCPeerConnection(config);
      const mic=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
      mic.getTracks().forEach(t=>pc.addTrack(t,mic));window.audioMetrics={connected:false,energy:0,bytes:0};
      const control=window.control=pc.createDataChannel('control');
      control.onmessage=e=>{const m=JSON.parse(e.data);if(m.state==='connected')window.audioMetrics.connected=true;};
      pc.ontrack=e=>{const audio=new Audio();audio.srcObject=e.streams[0]||new MediaStream([e.track]);audio.play().catch(()=>{});};
      await pc.setLocalDescription(await pc.createOffer());await new Promise(r=>setTimeout(r,1000));
      const response=await fetch('/signal',{method:'POST',body:JSON.stringify({identity:'client',sdp:pc.localDescription.sdp})});
      if(response.status!==201)return {signalingStatus:response.status};
      const answer=await response.json();await pc.setRemoteDescription({type:'answer',sdp:answer.sdp});
      return {signalingStatus:201};
    })()`},attached.sessionId);
    result.signaling=connected.result?.value??{error:"BROWSER_EVALUATION_FAILED"};
    if(result.signaling.signalingStatus!==201)throw Error("WEBRTC_SIGNALING_FAILED");
    for(let i=0;i<48;i++){
      await wait(1000);
      const metrics=await command("Runtime.evaluate",{awaitPromise:true,returnByValue:true,expression:`(async()=>{
        const stats=await window.pc.getStats();for(const s of stats.values())if(s.type==='inbound-rtp'&&s.kind==='audio'){
          window.audioMetrics.bytes=Math.max(window.audioMetrics.bytes,s.bytesReceived||0);
          window.audioMetrics.energy=Math.max(window.audioMetrics.energy,s.totalAudioEnergy||0);
        }return window.audioMetrics;})()`},attached.sessionId);
      result.audio=metrics.result?.value;
      const stored=(await pool.query("SELECT evidence FROM chat_agata_sessions WHERE id=$1",[session.sessionId])).rows[0]?.evidence;
      if(stored?.providerTranscript?.some((t:any)=>t.role==="agent") && result.audio?.energy>0.00001 &&
        (!followUp||stored.card))break;
    }
    if(!result.audio?.energy || result.audio.energy<=0.00001)result.error="NO_AUDIBLE_AGENT_REPLY";
  }catch(e){result.error=e instanceof Error?e.message:"SMOKE_FAILED";}
  finally{
    if(cdp?.readyState===1)cdp.close();browser?.kill("SIGTERM");server.close();
    if(session){
      if(signalId)await fetch(`https://api.retellai.com/webrtc-proxy/${session.callId}/v1/webrtc/sessions/${signalId}`,
        {method:"DELETE",headers:{Authorization:`Bearer ${session.accessToken}`}}).catch(()=>{});
      await runtime.stop(fixtureUser,session.sessionId);
      for(let i=0;i<12;i++){await wait(500);const status=await runtime.reconcile(fixtureUser,session.sessionId).catch(()=>null);if(status?.state==="ended")break;}
      const row=await runtime.store.own(fixtureUser,session.sessionId);
      const messages=(await pool.query("SELECT sequence,role,text,status,usage,action FROM chat_messages WHERE user_id=$1 ORDER BY sequence",[fixtureUser])).rows;
      result.transcript=row.evidence?.providerTranscript??null;result.messages=messages;
      result.providerCost=row.provider_cost;result.billedMilliseconds=row.billed_milliseconds;result.state=row.state;
      // Freeze a conservative voice reserve, plus uncached text/cache-write upper tariff.
      Object.assign(result,smokeCost(result));
    }else {
      const admission=(await pool.query("SELECT id,state,end_reason FROM chat_agata_sessions WHERE user_id=$1",[fixtureUser])).rows[0];
      result.admission=admission??null;
      result.costUpperUsd=admission?.state==="unknown"?0.725:0;
    }
    previous.push(result);await writeFile(`${directory}/live-results.json`,JSON.stringify(previous,null,2));
    await pool.end();
  }
  console.log(JSON.stringify({language,callId:result.callId,state:result.state,audio:result.audio,error:result.error,
    userTurns:result.transcript?.filter((t:any)=>t.role==="user").length??0,
    agentTurns:result.transcript?.filter((t:any)=>t.role==="agent").length??0,
    hasCard:result.messages?.some((m:any)=>m.action),billedMilliseconds:result.billedMilliseconds,costUpperUsd:result.costUpperUsd}));
}
main().catch(()=>{console.error("AGATA_SMOKE_STOPPED");process.exitCode=1;});
