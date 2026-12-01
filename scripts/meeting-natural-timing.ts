/** Three focused actual-engine checks, under the SAME aggregate campaign cap.
 * Run only after natural comparison finalized with no unknown entries.
 * All prior unknown spend remains reserved in the immutable original baseline.
 */
import {readFileSync,openSync,writeFileSync,closeSync,fsyncSync,renameSync} from "node:fs";
import {createHash,randomUUID} from "node:crypto";
import {performance} from "node:perf_hooks";
import {MeetingEngine,providerChat} from "../server/meeting/engine";
import {openaiRealtimeTranslationProvider} from "../server/translation/openaiRealtimeTranslator";
import {occupied} from "./meeting-synthetic-probe";
import {fixtures} from "./meeting-natural-probe";
import type {MeetingStore} from "../server/meeting/store";
import {probeOccupied,assertProbeRoom} from "../server/meeting/probeAccounting";

const verify=process.argv.includes("--verify-approval");
const root="generated-artifacts/meeting-synthetic",file=`${root}/${verify?"approval-timing":"timing"}-ledger.json`;
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
async function main(){
  if(process.env.NODE_ENV!=="development"||process.env.REPLIT_DEPLOYMENT==="1"||
    !process.argv.includes("--owner-approved-natural-comparison-20"))throw Error("DEV_APPROVAL_REQUIRED");
  const originalText=readFileSync(`${root}/ledger.json`,"utf8"),naturalText=readFileSync(`${root}/natural-ledger.json`,"utf8");
  const original=JSON.parse(originalText),natural=JSON.parse(naturalText);
  if(!natural.finished||natural.baselineHash!==hash(originalText)||natural.capMicro!==20_000_000||
    Object.values(natural.entries).some((e:any)=>!Number.isSafeInteger(e.bound)||e.bound<0||e.bound>e.reserve))
    throw Error("PRIOR_CAMPAIGN_UNFINALIZED");
  let base=occupied(original)+Object.values(natural.entries).reduce((s:number,e:any)=>s+e.bound,0),priorTimingHash:string|undefined;
  if(verify){
    const text=readFileSync(`${root}/timing-ledger.json`,"utf8"),previous=JSON.parse(text);
    if(!previous.finished||previous.priorHash!==hash(naturalText)||previous.priorOccupiedMicro!==base||
      Object.values(previous.entries).some((e:any)=>!Number.isSafeInteger(e.bound)||e.bound<0||e.bound>e.reserve))
      throw Error("TIMING_PREDECESSOR_INVALID");
    base+=Object.values(previous.entries).reduce((s:number,e:any)=>s+e.bound,0);priorTimingHash=hash(text);
  }
  const lock=openSync(`${root}/${verify?"approval-timing":"timing"}.lock`,"wx",0o600);
  const ledger:any={capMicro:20_000_000,priorOccupiedMicro:base,priorHash:hash(naturalText),priorTimingHash,entries:{},results:[]};
  const total=()=>probeOccupied(base,ledger.entries);
  function save(){const fd=openSync(file+".next","w",0o600);try{writeFileSync(fd,JSON.stringify(ledger,null,2));fsyncSync(fd);}finally{closeSync(fd);}renameSync(file+".next",file);}
  function reserve(key:string,amount:number,prefix?:string){
    assertProbeRoom(base,ledger.entries,amount);
    if(ledger.entries[key]||!Number.isSafeInteger(amount)||amount<=0||total()+amount>20_000_000||
      Object.entries(ledger.entries).some(([k,e]:[string,any])=>e.bound===null&&(!prefix||!k.startsWith(prefix))))
      throw Error("BUDGET_OR_UNKNOWN_STOP");
    ledger.entries[key]={reserve:amount,bound:null};save();
  }
  function settle(key:string,bound:number|null){
    const e=ledger.entries[key];
    if(!e||bound===null||!Number.isSafeInteger(bound)||bound<0||bound>e.reserve)throw Error("UNKNOWN_STOP");
    e.bound=bound;save();
  }
  save();
  try{
    for(const [caseId,,text]of fixtures.filter(c=>["ru-legal","ru-numbers","ru-date"].includes(c[0]))){
      reserve("tts:"+caseId,Buffer.byteLength(text)*30);
      const r=await fetch("https://api.openai.com/v1/audio/speech",{method:"POST",
        headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`,"Content-Type":"application/json"},
        body:JSON.stringify({model:"tts-1-hd",voice:"onyx",input:text,response_format:"pcm"}),signal:AbortSignal.timeout(45000)});
      if(!r.ok)throw Error("TTS_FAILED");const pcm=Buffer.from(await r.arrayBuffer());
      if(!pcm.length||pcm.length>15*48000||pcm.length%2)throw Error("TTS_LENGTH");
      settle("tts:"+caseId,Buffer.byteLength(text)*30);
      const id=randomUUID(),turnId=randomUUID(),start=performance.now();
      const result:any={id:caseId,model:"gpt-realtime",input:text,inputSeconds:pcm.length/48000,events:[]};
      const store={
        get:async()=>({id,config:{auto:true,hints:false,guestVoice:false},max_duration_seconds:3600,created_at:new Date()}),
        reserve:async(_o:string,_id:string,key:string,_model:string,n:number)=>reserve(key,n,id+":"),
        settle:async(_o:string,_id:string,key:string,n:number|null)=>settle(key,n),
        event:async(_o:string,_id:string,e:any)=>{result.events.push(e);},
      } as unknown as MeetingStore;
      const provider={
        name:openaiRealtimeTranslationProvider.name,
        async startSession(config:any){
          const session=await openaiRealtimeTranslationProvider.startSession(config);
          return {...session,sendAudio:session.sendAudio.bind(session),cancel:session.cancel.bind(session),
            stop:session.stop.bind(session),commitInput:()=>{result.submittedMs=performance.now()-start;session.commitInput!();},
            onEvent(cb:any){session.onEvent(e=>{
              const now=performance.now()-start;
              if(e.type==="ready")result.readyMs=now;
              if(e.type==="source_transcript"){result.stt=e.text;result.sttReadyMs=now;}
              if(e.type==="translated_transcript_done"){result.translation=e.text;result.translationReadyMs=now;}
              if(e.type==="translated_audio"){
                if(result.firstChunkMs===undefined)result.firstChunkMs=now;
                const b=Buffer.from(e.base64,"base64");
                for(let i=0;i<b.length;i+=2)if(Math.abs(b.readInt16LE(i)/32768)>.0003){
                  if(result.firstNonzeroChunkMs===undefined)result.firstNonzeroChunkMs=now+i/48;break;
                }
              }
              cb(e);
            });}};
        },
      };
      try{
        await new MeetingEngine(store,provider,async(body,signal)=>{
          result.classifierStartMs=performance.now()-start;
          try{
            const response=await providerChat(body,signal);
            result.classification=response.choices?.[0]?.message?.content;
            return response;
          }finally{result.classifierEndMs=performance.now()-start;}
        }).turn("synthetic-only",id,{turnId,speaker:"owner",audio:pcm.toString("base64")},e=>{
          if(e.type!=="translation")return;
          result.bufferReadyMs=performance.now()-start;result.decision=e.decision;result.requiresApproval=e.requiresApproval;
          const audio=Buffer.from(e.audio,"base64");
          for(let i=0;i<audio.length;i+=2)if(Math.abs(audio.readInt16LE(i)/32768)>.0003){
            result.firstSampleOffsetMs=i/48;
            result.softwareSoundWithoutHumanWaitMs=result.bufferReadyMs+i/48+20;break;
          }
        },new AbortController().signal);
      }catch(e){result.error=(e as Error).message;}
      ledger.results.push(result);save();console.log(JSON.stringify(result));
      if(result.error)throw Error("TIMING_CAMPAIGN_STOP");
    }
    ledger.finished=true;
  }finally{closeSync(lock);ledger.occupiedMicro=total();save();console.log(JSON.stringify({occupiedMicro:total()}));}
}
main().catch(e=>{console.error((e as Error).message);process.exitCode=1;});
