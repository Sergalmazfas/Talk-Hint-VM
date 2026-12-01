/**
 * Owner-authorized Dev-only synthetic campaign. No application gate is enabled.
 * Text evidence only; PCM exists in RAM. No DB, production, or background retry.
 * Single durable campaign ledger survives restarting this script; unknown spend
 * retains its full reservation and prevents further requests.
 */
import {execFileSync} from "node:child_process";
import {closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,renameSync,writeFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {performance} from "node:perf_hooks";
import {pathToFileURL} from "node:url";
import {MeetingEngine} from "../server/meeting/engine";
import {openaiRealtimeTranslationProvider} from "../server/translation/openaiRealtimeTranslator";
import {STT_BOUND_MICRO,MEETING_MODEL} from "../server/meeting/config";
import type {MeetingStore} from "../server/meeting/store";

const root="generated-artifacts/meeting-synthetic";
const cap=20_000_000;
const ledgerFile=`${root}/ledger.json`;
type Entry={model:string;reserve:number;bound:number|null;state:"reserved"|"settled"|"unknown";usage?:any};
export type Ledger={cap:number;generationCostMicro:number;entries:Record<string,Entry>;results:any[]};
const cases=[
  {id:"ru-legal",lang:"ru",speaker:"owner",text:"Пожалуйста, проверьте мой адрес, иммиграционный статус и дату подписи документа."},
  {id:"en-legal",lang:"en",speaker:"guest",text:"Please confirm your address, immigration status, document signature and filing date."},
  {id:"ru-numbers",lang:"ru",speaker:"owner",text:"Меня зовут Анна Петрова. Мой адрес: улица Мэйн, дом двести пятнадцать, квартира двенадцать."},
  {id:"en-numbers",lang:"en",speaker:"guest",text:"My name is Sarah Johnson. Your appointment is on March fifteenth at ten thirty. The fee is two hundred fifty dollars."},
  {id:"ru-date",lang:"ru",speaker:"owner",text:"Срок подачи документа — двадцать первое ноября две тысячи двадцать шестого года. Подпись нужна на второй странице."},
  {id:"en-status",lang:"en",speaker:"guest",text:"Your immigration status has not changed. Do not sign the document until you confirm the date."},
  {id:"mixed",lang:"ru",speaker:"owner",segments:[["ru","Мой адрес"],["en","two fifteen Main Street"],["ru","а документ я подпишу завтра."]]},
  {id:"en-original",lang:"en",speaker:"owner",text:"Please send the signed document to my new address."},
  {id:"en-auto-off",lang:"en",speaker:"owner",auto:false,text:"I need to confirm the date and sign the immigration document."},
  {id:"short-unknown",lang:"en",speaker:"owner",text:"Sarah."},
  {id:"silence",lang:"en",speaker:"owner",noise:0},
  {id:"noise",lang:"en",speaker:"owner",noise:.02},
];
function save(ledger:Ledger){
  const path=ledgerFile+".next";
  const fd=openSync(path,"w",0o600);
  try{writeFileSync(fd,JSON.stringify(ledger,null,2));fsyncSync(fd);}finally{closeSync(fd);}
  renameSync(path,ledgerFile);
}
export function occupied(ledger:Ledger){
  if(ledger.cap!==cap||ledger.generationCostMicro!==0)throw Error("LEDGER_INVALID");
  return Object.values(ledger.entries).reduce((n,e)=>{
    const amount=e.state==="settled"?e.bound:e.reserve;
    if(!Number.isSafeInteger(e.reserve)||e.reserve<=0||e.reserve>cap||
      typeof amount!=="number"||!Number.isSafeInteger(amount)||amount<0||amount>e.reserve||
      !["settled","reserved","unknown"].includes(e.state))throw Error("LEDGER_INVALID");
    return n+amount;
  },0);
}
export function assertReservation(ledger:Ledger,key:string,amount:number,turnPrefix?:string){
  if(Object.entries(ledger.entries).some(([k,e])=>e.state==="unknown"||
    (e.state==="reserved"&&(!turnPrefix||!k.startsWith(turnPrefix)))))throw Error("UNRECONCILED_NO_RETRY");
  if(ledger.entries[key]||!Number.isSafeInteger(amount)||amount<=0||occupied(ledger)+amount>cap)throw Error("CAMPAIGN_BUDGET_STOP");
}
function reserve(ledger:Ledger,key:string,model:string,amount:number){
  assertReservation(ledger,key,amount);
  ledger.entries[key]={model,reserve:amount,bound:null,state:"reserved"};save(ledger);
}
function settle(ledger:Ledger,key:string,bound:number|null,usage?:any){
  const e=ledger.entries[key];
  if(!e||e.state!=="reserved")throw Error("INVALID_SETTLEMENT");
  e.bound=bound;e.usage=usage;
  e.state=bound!==null&&Number.isSafeInteger(bound)&&bound>=0&&bound<=e.reserve?"settled":"unknown";
  save(ledger);
}
function speech(lang:string,text:string){
  const wav=execFileSync("espeak-ng",["--stdout","-v",lang,"-s","165",text],{maxBuffer:4_000_000});
  return execFileSync("ffmpeg",["-hide_banner","-loglevel","error","-i","pipe:0","-ac","1","-ar","24000","-f","s16le","pipe:1"],
    {input:wav,maxBuffer:4_000_000});
}
function pcmFor(c:any){
  if(c.noise!==undefined){
    const pcm=Buffer.alloc(24000*2*2);let seed=713;
    for(let i=0;i<pcm.length;i+=2){seed=(Math.imul(seed,1664525)+1013904223)>>>0;pcm.writeInt16LE(Math.round(((seed/4294967296)*2-1)*32767*c.noise),i);}
    return pcm;
  }
  const pcm=c.segments?Buffer.concat(c.segments.map(([lang,text]:string[])=>speech(lang,text))):speech(c.lang,c.text);
  if(pcm.length>14*48000)throw Error("FIXTURE_TOO_LONG");
  return pcm;
}
function wav(pcm:Buffer){
  const h=Buffer.alloc(44);h.write("RIFF");h.writeUInt32LE(36+pcm.length,4);h.write("WAVEfmt ",8);
  h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(24000,24);
  h.writeUInt32LE(48000,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write("data",36);h.writeUInt32LE(pcm.length,40);
  return Buffer.concat([h,pcm]);
}
async function auditOutput(ledger:Ledger,key:string,pcm:Buffer){
  // 45s output bound, same conservative 16k full-context STT bound as the engine.
  if(pcm.length>45*48000)throw Error("AUDIT_AUDIO_TOO_LONG");
  reserve(ledger,key,"gpt-4o-mini-transcribe",STT_BOUND_MICRO);
  try{
    const form=new FormData();form.set("model","gpt-4o-mini-transcribe");
    form.set("file",new Blob([new Uint8Array(wav(pcm))],{type:"audio/wav"}),"synthetic.wav");
    const r=await fetch("https://api.openai.com/v1/audio/transcriptions",{
      method:"POST",headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY||""}`},body:form,signal:AbortSignal.timeout(30000)});
    if(!r.ok)throw Error(`AUDIT_HTTP_${r.status}`);
    const json=await r.json() as any;
    if(typeof json.text!=="string")throw Error("AUDIT_TEXT_MISSING");
    // Deliberately retain the entire upper bound, NOT a claimed invoice amount.
    settle(ledger,key,STT_BOUND_MICRO,{accounting:"full_context_upper_bound"});
    return json.text;
  }catch(e){settle(ledger,key,null);throw e;}
}
async function main(){
  if(process.env.NODE_ENV!=="development"||process.env.REPLIT_DEPLOYMENT==="1"||
    !process.argv.includes("--owner-approved-synthetic-20")||MEETING_MODEL!=="gpt-realtime")throw Error("DEV_APPROVAL_REQUIRED");
  if(!process.env.OPENAI_API_KEY)throw Error("OPENAI_KEY_MISSING");
  mkdirSync(root,{recursive:true});
  // Never remove a stale lock automatically: a stopped process may have sent money.
  const lock=openSync(`${root}/campaign.lock`,"wx",0o600);
  const ledger:Ledger=existsSync(ledgerFile)?JSON.parse(readFileSync(ledgerFile,"utf8")):{cap,generationCostMicro:0,entries:{},results:[]};
  if(ledger.cap!==cap)throw Error("LEDGER_CAP_MISMATCH");
  save(ledger);
  const only=process.argv.find(a=>a.startsWith("--only="))?.slice(7);
  try{
    for(const c of cases){
      if(only&&c.id!==only)continue;
      if(ledger.results.some(r=>r.id===c.id))continue;
      if(Object.values(ledger.entries).some(e=>e.state!=="settled")||occupied(ledger)+1_600_000>cap)break;
      const pcm=pcmFor(c),id=randomUUID(),turnId=randomUUID();
      const begun=performance.now();
      const result:any={id:c.id,speaker:c.speaker,input:c.text??c.segments??c.id,auto:c.auto??true,
        inputSeconds:pcm.length/48000,generator:"local espeak-ng; free",events:[]};
      let firstChunk:number|undefined,ready:number|undefined;
      const store={
        get:async()=>({id,config:{auto:c.auto??true,hints:false,guestVoice:true},max_duration_seconds:3600,created_at:new Date()}),
        reserve:async(_o:string,_i:string,key:string,model:string,amount:number)=>{
          // Language classification overlaps an already-reserved translation.
          // The same process owns both; external/stale unknown entries still block.
          assertReservation(ledger,key,amount,id+":");
          ledger.entries[key]={model,reserve:amount,bound:null,state:"reserved"};save(ledger);
        },
        settle:async(_o:string,_i:string,key:string,bound:number|null,usage?:any)=>settle(ledger,key,bound,usage),
        event:async(_o:string,_i:string,event:any)=>{result.events.push(event);},
      } as unknown as MeetingStore;
      const provider={
        name:openaiRealtimeTranslationProvider.name,
        async startSession(config:any){
          const session=await openaiRealtimeTranslationProvider.startSession(config);
          return {...session,sendAudio:session.sendAudio.bind(session),commitInput:session.commitInput!.bind(session),
            cancel:session.cancel.bind(session),stop:session.stop.bind(session),
            onEvent(cb:any){session.onEvent(ev=>{
              if(ev.type==="ready")ready=performance.now()-begun;
              if(ev.type==="translated_audio"&&firstChunk===undefined)firstChunk=performance.now()-begun;
              if(ev.type==="error"){
                try{const err=JSON.parse(ev.message);result.providerError={code:err.code,type:err.type,param:err.param};}catch{result.providerError={type:"transport"};}
              }
              cb(ev);
            });}};
        },
      };
      try{
        await new MeetingEngine(store,provider).turn("synthetic-only",id,
          {turnId,speaker:c.speaker,audio:pcm.toString("base64")},ev=>{
            if(ev.type!=="translation")return;
            result.decision=ev.decision;result.target=ev.text;result.deliveryReadyMs=performance.now()-begun;
            const audio=ev.decision==="original"?pcm:Buffer.from(ev.audio,"base64");
            let first=-1;
            for(let i=0;i<audio.length;i+=2)if(Math.abs(audio.readInt16LE(i)/32768)>.0003){first=i/2;break;}
            result.outputSeconds=audio.length/48000;
            result.firstAudibleSampleMs=first>=0?first/24:null;
            result.softwareFirstSoundMs=ev.decision!=="repeat"&&first>=0?result.deliveryReadyMs+first/24:null;
            // In-memory only. Physical BlackHole/Zoom is not attached here.
            result._audio=ev.decision!=="repeat"?audio:null;
          },new AbortController().signal);
        if(result._audio?.length)result.outputAudit=await auditOutput(ledger,id+":audit",result._audio);
      }catch(e){result.error=(e as Error).message;}
      finally{
        delete result._audio;result.readyMs=ready;result.providerFirstChunkMs=firstChunk;
        result.occupiedMicro=occupied(ledger);result.physicalZoomVerified=false;
        ledger.results.push(result);save(ledger);
        console.log(JSON.stringify(result));
      }
      if(result.error)break; // No blind paid retry, even for a known error.
    }
    console.log(JSON.stringify({capMicro:cap,occupiedMicro:occupied(ledger),remainingMicro:cap-occupied(ledger),
      results:ledger.results.length,unknown:Object.values(ledger.entries).filter(e=>e.state!=="settled").length}));
  }finally{
    closeSync(lock);
    // Keep the campaign lock after completion; explicit reviewed resume only.
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(()=>{console.error("SYNTHETIC_CAMPAIGN_STOPPED");process.exitCode=1;});
}
