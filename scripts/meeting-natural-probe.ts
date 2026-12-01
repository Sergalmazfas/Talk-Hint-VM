/**
 * Explicit second owner authorization, same $20 aggregate. Prior ledger is
 * immutable and counted in full, including unknown silence reserve. No DB.
 * No audio files: one TTS buffer per fixture, reused across all three models.
 */
import {readFileSync,writeFileSync,openSync,closeSync,fsyncSync,renameSync} from "node:fs";
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {pathToFileURL} from "node:url";
import {openaiRealtimeTranslationProvider,buildInterpreterInstructions} from "../server/translation/openaiRealtimeTranslator";
import {DevLiveClient} from "../server/secretaryLab/devLiveClient";
import {hasVoiceEnergy} from "../server/meeting/safety";
import {occupied} from "./meeting-synthetic-probe";
import {probeOccupied,assertProbeRoom} from "../server/meeting/probeAccounting";

const root="generated-artifacts/meeting-synthetic",path=`${root}/natural-ledger.json`;
const hash=(s:string|Buffer)=>createHash("sha256").update(s).digest("hex");
const baseline=readFileSync(`${root}/ledger.json`,"utf8");
const baselineHash="8452893d53d5d46cb082043d71120f83afd74b635de8198c9906c3c35e0bc343";
export const fixtures=[
  ["ru-legal","ru","Пожалуйста, проверьте мой адрес, иммиграционный статус и дату подписи документа."],
  ["en-legal","en","Please confirm your address, immigration status, document signature and filing date."],
  ["ru-numbers","ru","Меня зовут Анна Петрова. Мой адрес: улица Мэйн, дом двести пятнадцать, квартира двенадцать."],
  ["en-numbers","en","My name is Sarah Johnson. Your appointment is on March fifteenth at ten thirty. The fee is two hundred fifty dollars."],
  ["ru-date","ru","Срок подачи документа — двадцать первое ноября две тысячи двадцать шестого года. Подпись нужна на второй странице."],
  ["en-status","en","Your immigration status has not changed. Do not sign the document until you confirm the date."],
  ["mixed","ru","Мой адрес two fifteen Main Street, а документ я подпишу завтра."],
  ["en-original","en","Please send the signed document to my new address."],
  ["en-auto-off","en","I need to confirm the date and sign the immigration document."],
  ["short-unknown","en","Sarah."],
];
const models=["gpt-realtime","gpt-realtime-2.1","gpt-live-1.1"];
const base=occupied(JSON.parse(baseline));
const ledger:any={capMicro:20_000_000,baselineHash,baselineOccupiedMicro:base,entries:{},results:[],
  tts:{model:"tts-1-hd",voice:"onyx",usdPerMillionCharacters:30},
  prices:{realtime:{audioIn:32,audioOut:64,textIn:4,textOut:16,context:32000},
    realtime21:{audioIn:32,audioOut:64,textIn:4,textOut:24,context:128000},
    liveUsdPerMinute:.05},audioStored:false};
function save(){
  const fd=openSync(path+".next","w",0o600);
  try{writeFileSync(fd,JSON.stringify(ledger,null,2));fsyncSync(fd);}finally{closeSync(fd);}
  renameSync(path+".next",path);
}
function total(){return probeOccupied(base,ledger.entries);}
function reserve(key:string,amount:number){
  assertProbeRoom(base,ledger.entries,amount);
  if(Object.values(ledger.entries).some((e:any)=>e.bound===null)||ledger.entries[key]||
    !Number.isSafeInteger(amount)||amount<=0||total()+amount>20_000_000)throw Error("BUDGET_OR_UNKNOWN_STOP");
  ledger.entries[key]={reserve:amount,bound:null};save();
}
function settle(key:string,bound:number){
  const e=ledger.entries[key];
  if(!e||!Number.isSafeInteger(bound)||bound<0||bound>e.reserve)throw Error("BOUND_INVALID_STOP");
  e.bound=bound;save();
}
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function tts(key:string,text:string){
  // Charge conservative UTF-8 byte count, never undercount non-ASCII characters.
  const bound=Buffer.byteLength(text)*30;reserve(key,bound);
  const r=await fetch("https://api.openai.com/v1/audio/speech",{method:"POST",
    headers:{Authorization:`Bearer ${process.env.OPENAI_API_KEY}`,"Content-Type":"application/json"},
    body:JSON.stringify({model:"tts-1-hd",voice:"onyx",input:text,response_format:"pcm"}),
    signal:AbortSignal.timeout(45000)});
  if(!r.ok)throw Error(`TTS_HTTP_${r.status}`);
  const pcm=Buffer.from(await r.arrayBuffer());
  if(pcm.length>15*48000||pcm.length%2||!pcm.length)throw Error("TTS_LENGTH_STOP");
  settle(key,bound);return pcm;
}
async function realtime(model:string,pcm:Buffer,lang:string,result:any,key:string){
  const context=model==="gpt-realtime"?32000:128000;
  reserve(key,context*32+2048*64+120000);
  const begin=performance.now();let completed:any,session:any;
  const controller=new AbortController();
  try{
    await new Promise<void>(async(resolve,reject)=>{
      const timer=setTimeout(()=>{controller.abort();reject(Error("PROBE_TIMEOUT"));},32000);
      const finish=(e?:Error)=>{clearTimeout(timer);e?reject(e):resolve();};
      try{
        session=await openaiRealtimeTranslationProvider.startSession({
          signal:controller.signal,model,languages:["ru","en"],sourceLangHint:lang==="en"?"en":"auto",
          outputLanguage:lang==="en"?"ru":"en",outputMode:"audio",manualTurn:true,maxOutputTokens:2048,
          microturnMinAudioMs:0,inputFormat:{encoding:"pcm16",sampleRateHz:24000},outputFormat:{encoding:"pcm16",sampleRateHz:24000}});
        session.onEvent((e:any)=>{
          const now=performance.now()-begin;
          if(e.type==="ready"){
            result.readyMs=now;result.promptHash=hash(e.instructions);
            if(e.model!==model){finish(Error("MODEL_MISMATCH"));return;}
            for(let i=0;i<pcm.length;i+=4800)session.sendAudio(pcm.subarray(i,i+4800));
            result.submittedMs=performance.now()-begin;session.commitInput();
          }
          if(e.type==="source_transcript"){result.stt=e.text;result.sttReadyMs=now;}
          if(e.type==="translated_transcript_done"){result.translation=e.text;result.translationReadyMs=now;}
          if(e.type==="translated_audio"&&result.firstAudioMs===undefined)result.firstAudioMs=now;
          if(e.type==="turn_completed"){completed=e.metrics;result.completeMs=now;}
          if(completed&&result.stt!==undefined)finish();
          if(["error","invariant_violation","suppressed_microturn"].includes(e.type))finish(Error("PROVIDER_"+e.type));
        });
      }catch(e){finish(e as Error);}
    });
    const u=completed?.usage,i=u?.input_token_details,o=u?.output_token_details;
    if(!i||!o||![i.audio_tokens,i.text_tokens,o.audio_tokens,o.text_tokens].every(n=>Number.isSafeInteger(n)&&n>=0))
      throw Error("USAGE_UNKNOWN");
    // Includes the whole conservative STT bound, not the provider invoice.
    settle(key,Math.ceil(i.audio_tokens*32+i.text_tokens*4+o.audio_tokens*64+o.text_tokens*(model==="gpt-realtime"?16:24)+120000));
    result.usage=u;result.responseStatus=completed.responseStatus;
  }finally{session?.cancel();controller.abort();}
}
async function live(pcm:Buffer,lang:string,result:any,key:string){
  // 40s hard wall including startup + up to 5s close. Reserve 2 full minutes.
  reserve(key,100000);
  const begin=performance.now();let lastOutput=0,closedSeconds:number|undefined,error=false;
  const instructions=buildInterpreterInstructions(["ru","en"],{inputLang:lang==="en"?"en":"auto",outputLang:lang==="en"?"ru":"en"});
  result.promptHash=hash(instructions);result.stt="";result.translation="";
  const client=new DevLiveClient({model:"gpt-live-1.1",store:false,instructions,
    audio:{format:{type:"audio/pcm",rate:24000},output:{voice:"marin"}},delegation:{type:"client"},input:[]},e=>{
    const now=performance.now()-begin;
    if(e.type==="session.started")result.readyMs=now;
    if(e.type==="session.input_transcript.delta"){result.stt+=e.delta;result.sttReadyMs=now;}
    if(e.type==="session.output_transcript.delta"){result.translation+=e.delta;result.translationReadyMs=now;lastOutput=performance.now();}
    if(e.type==="session.output_audio.delta"){
      if(result.firstAudioMs===undefined)result.firstAudioMs=now;lastOutput=performance.now();
    }
    if(e.type==="session.closed")closedSeconds=e.usage?.seconds;
    if(["error","transport_error","delegation.requested","session.delegation.requested"].includes(e.type))error=true;
  });
  const deadline=setTimeout(()=>{void client.close();},40000);
  try{
    await client.connect();
    // Native full-duplex protocol has no manual response commit. Pace the same
    // PCM at real time; don't label it a drop-in manual-turn engine comparison.
    for(let i=0;i<pcm.length;i+=4800){
      if(error||performance.now()-begin>30000)throw Error("LIVE_INPUT_STOP");
      client.send({type:"session.input_audio.append",audio:pcm.subarray(i,i+4800).toString("base64")});
      await sleep(100);
    }
    result.inputEndMs=performance.now()-begin;
    while(performance.now()-begin<35000&&!error){
      client.send({type:"session.input_audio.append",audio:Buffer.alloc(4800).toString("base64")});
      await sleep(100);
      if(lastOutput&&performance.now()-lastOutput>1800)break;
      if(!lastOutput&&performance.now()-begin-result.inputEndMs>9000)break;
    }
  }finally{
    const finalized=await client.close();clearTimeout(deadline);
    result.closedMs=performance.now()-begin;result.finalized=finalized;
    if(finalized&&Number.isFinite(closedSeconds)&&closedSeconds!>=0&&closedSeconds!<=120){
      settle(key,Math.ceil(closedSeconds!*50000/60));result.usageSeconds=closedSeconds;
    }
  }
  if(error)throw Error("LIVE_PROVIDER_ERROR");
  if(!result.translation)throw Error("LIVE_EMPTY_TRANSLATION");
}
async function main(){
  if(process.env.NODE_ENV!=="development"||process.env.REPLIT_DEPLOYMENT==="1"||
    !process.argv.includes("--owner-approved-natural-comparison-20")||hash(baseline)!==baselineHash)throw Error("APPROVAL_OR_BASELINE");
  const lock=openSync(`${root}/natural.lock`,"wx",0o600);save();
  try{
    const audio=new Map<string,Buffer>();
    for(const [id,,text]of fixtures)audio.set(id,await tts("tts:"+id,text));
    // Same PCM reused in every model, no voice regeneration between models.
    for(const [id,lang,text]of fixtures){
      const pcm=audio.get(id)!;
      for(const model of models){
        const result:any={id,model,input:text,inputSeconds:pcm.length/48000,pcmHash:hash(pcm),
          localGate:hasVoiceEnergy(pcm),physicalZoomVerified:false};
        try{
          if(model==="gpt-live-1.1")await live(pcm,lang,result,`${id}:${model}`);
          else await realtime(model,pcm,lang,result,`${id}:${model}`);
        }catch(e){result.error=(e as Error).message;}
        ledger.results.push(result);save();console.log(JSON.stringify(result));
        if(result.error||Object.values(ledger.entries).some((e:any)=>e.bound===null))throw Error("CAMPAIGN_STOP_NO_RETRY");
      }
    }
    ledger.localSilenceBlocked=!hasVoiceEnergy(Buffer.alloc(96000));
    ledger.finished=true;save();
  }finally{
    closeSync(lock);ledger.occupiedMicro=total();save();
    console.log(JSON.stringify({occupiedMicro:total(),remainingMicro:20_000_000-total(),results:ledger.results.length}));
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(e=>{console.error((e as Error).message);process.exitCode=1;});
}
