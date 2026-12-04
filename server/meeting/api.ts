import type { Express, Request, Response } from "express";
import { adminWebAccess, adminActionOrigin } from "../adminWeb";
import { CONFIGURATION_ID, HINT_MODEL, MEETING_HINT_ENABLED, MEETING_CAP_MICRO, MEETING_SECONDS, PAID_LAUNCH_APPROVED,
  REHEARSAL_CAP_MICRO, TARIFFS, TEXT_TARIFFS, TRANSLATION_RESERVE_MICRO, LANGUAGE_RESERVE_CEIL } from "./config";
import type { MeetingEngine } from "./engine";
import type { MeetingStore } from "./store";
import { isChatVoiceOwner } from "../chat/voiceAccess";
type Dependencies={store:MeetingStore;engine:MeetingEngine;paidApproved:boolean;databaseReady:()=>Promise<boolean>};
const uuid=(s:unknown):s is string=>typeof s==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const dev=()=>process.env.NODE_ENV==="development"&&process.env.REPLIT_DEPLOYMENT!=="1";
export function registerMeetingApi(app:Express,resolve:()=>Promise<Dependencies>=devDependencies){
  const base="/api/admin/meeting";
  app.use(base,(_req,res,next)=>dev()?next():res.sendStatus(404),adminWebAccess,adminActionOrigin);
  app.use(base,(req,res,next)=>isChatVoiceOwner(req.user?.email)?next():res.status(403).json({error:"MEETING_OWNER_ONLY"}));
  const wrap=(fn:(req:Request,res:Response,d:Dependencies)=>Promise<unknown>)=>async(req:Request,res:Response)=>{
    try { await fn(req,res,await resolve()); }
    catch(e) {if(!res.headersSent)res.status(503).json({error:publicError(e)});else res.end();}
  };
  const owner=(req:Request)=>{if(!req.user?.id)throw Error("MEETING_AUTH_REQUIRED");return String(req.user.id);};
  const id=(req:Request)=>{if(!uuid(req.params.id))throw Error("MEETING_NOT_FOUND");return req.params.id;};
  app.get(`${base}/status`,wrap(async(_req,res,d)=>{
    const databaseReady=await d.databaseReady();
    res.set("Cache-Control","no-store").json({
      paidApproved:d.paidApproved,databaseReady,paidReady:d.paidApproved&&databaseReady,configurationId:CONFIGURATION_ID,
      tariffs:TARIFFS,hintModel:HINT_MODEL,hintTariffReady:(await import("./engine")).hintTariffReady(),
      hintStageEnabled:MEETING_HINT_ENABLED,
      hintTariff:TEXT_TARIFFS[HINT_MODEL]?{textIn:HINT_MODEL==="gpt-5.6-terra"?2:TEXT_TARIFFS[HINT_MODEL][0],
        inputBound:TEXT_TARIFFS[HINT_MODEL][0],textOut:TEXT_TARIFFS[HINT_MODEL][1],
        source:`https://developers.openai.com/api/docs/models/${HINT_MODEL}`}:null,
      meetingCapMicro:MEETING_CAP_MICRO,rehearsalCapMicro:REHEARSAL_CAP_MICRO,maxSeconds:MEETING_SECONDS,
      translationReserveMicro:TRANSLATION_RESERVE_MICRO,languageReserveMicro:LANGUAGE_RESERVE_CEIL,
      reason:!d.paidApproved?"Нужно отдельное разрешение владельца на платный запуск. Модели помечены провайдером deprecated; замена автоматически не выполняется.":
        !databaseReady?"Журнал и бюджет недоступны. Start запрещён.":null,
    });
  }));
  app.post(`${base}/sessions`,wrap(async(req,res,d)=>{
    if(!d.paidApproved)return res.status(403).json({error:"MEETING_PAID_START_NOT_APPROVED"});
    if(!await d.databaseReady())throw Error("MEETING_DATABASE_UNAVAILABLE");
    const b=req.body;
    if(b?.configurationId!==CONFIGURATION_ID)throw Error("MEETING_CONFIGURATION_CHANGED_REVIEW_AGAIN");
    if(b?.consent!==true||b?.reconnectConsent!==true||!["meeting","rehearsal"].includes(b.mode)||
      typeof b.auto!=="boolean"||typeof b.guestVoice!=="boolean"||typeof b.hints!=="boolean"||
      typeof b.goal!=="string"||b.goal.length>800)throw Error("MEETING_CONSENT_REQUIRED");
    if(b.hints&&!MEETING_HINT_ENABLED)throw Error("HINT_STAGE_NOT_ENABLED");
    if(b.hints&&!(await import("./engine")).hintTariffReady())throw Error("HINT_TARIFF_UNCONFIRMED");
    const config={mode:b.mode,auto:b.auto,guestVoice:b.guestVoice,hints:b.hints,goal:b.goal,
      reviewAll:b.reviewAll===true,
      hintModel:HINT_MODEL,tariffs:TARIFFS,configurationId:CONFIGURATION_ID};
    res.status(201).json(await d.store.create(owner(req),config,{checked:true,
      reconnect:true,textOnly:true,noAudioRetention:true,tariffs:TARIFFS}));
  }));
  app.get(`${base}/sessions`,wrap(async(req,res,d)=>{
    res.set("Cache-Control","no-store").json({sessions:await d.store.list(owner(req))});
  }));
  app.post(`${base}/sessions/:id/hint`,wrap(async(req,res,d)=>{
    if(!isChatVoiceOwner(req.user?.email))return res.status(403).json({error:"HINT_OWNER_ONLY"});
    if(!MEETING_HINT_ENABLED)return res.status(403).json({error:"HINT_STAGE_NOT_ENABLED"});
    if(!uuid(req.body?.turnId))return res.status(400).json({error:"INVALID_TURN"});
    // A synthetic grant is made by the separately capped CLI, not by this
    // endpoint. An existing active session/consent is mandatory.
    const identity=owner(req),meetingId=id(req);
    await d.store.get(identity,meetingId);
    const controller=new AbortController(),close=()=>controller.abort();
    const timer=setTimeout(close,20_000);
    res.on("close",close);
    const events:object[]=[];
    try {
      await d.engine.suggest(identity,meetingId,req.body.turnId,e=>events.push(e),controller.signal);
      if(!res.destroyed)res.set("Cache-Control","no-store").json({events});
    }finally{clearTimeout(timer);res.off("close",close);}
  }));
  app.post(`${base}/sessions/:id/hint-receipt`,wrap(async(req,res,d)=>{
    if(!isChatVoiceOwner(req.user?.email))return res.status(403).json({error:"HINT_OWNER_ONLY"});
    const b=req.body;
    if(!uuid(b?.turnId)||!Number.isFinite(b.latencyMs)||b.latencyMs<0||b.latencyMs>120000)
      return res.status(400).json({error:"INVALID_RECEIPT"});
    await d.store.event(owner(req),id(req),{turnId:b.turnId,speaker:"system",kind:"hint",
      delivery:"displayed",latencyMs:b.latencyMs,clientTiming:{method:"speech_end_to_paint_v1"}});
    res.json({saved:true});
  }));
  app.post(`${base}/sessions/:id/turn`,wrap(async(req,res,d)=>{
    if(!d.paidApproved)return res.status(403).json({error:"MEETING_PAID_START_NOT_APPROVED"});
    const identity=owner(req),meetingId=id(req);
    // Ownership before the streaming response; no provider request before ledger reserve.
    await d.store.get(identity,meetingId);
    res.set({"Cache-Control":"no-store","Content-Type":"application/x-ndjson","X-Accel-Buffering":"no"});
    res.flushHeaders();
    const controller=new AbortController();
    const close=()=>controller.abort();
    res.on("close",close);
    const emit=(e:object)=>{if(!res.destroyed&&!res.writableEnded)res.write(JSON.stringify(e)+"\n");};
    try{
      await d.engine.turn(identity,meetingId,req.body,emit,controller.signal);
      emit({type:"done"});
    }catch(e){emit({type:"error",message:publicError(e)});}
    finally {res.off("close",close);res.end();}
  }));
  app.get(`${base}/sessions/:id`,wrap(async(req,res,d)=>{
    res.set("Cache-Control","no-store").json(await d.store.get(owner(req),id(req)));
  }));
  app.get(`${base}/sessions/:id/export`,wrap(async(req,res,d)=>{
    const result=await d.store.report(owner(req),id(req));
    res.set({"Cache-Control":"no-store","Content-Disposition":'attachment; filename="meeting-text-report.json"'}).json(result);
  }));
  app.post(`${base}/sessions/:id/end`,wrap(async(req,res,d)=>{
    await d.store.end(owner(req),id(req));res.json({ended:true});
  }));
  app.post(`${base}/sessions/:id/receipt`,wrap(async(req,res,d)=>{
    const b=req.body;
    if(!uuid(b?.turnId)||!["owner","guest"].includes(b.speaker)||
      !["playing","partial","completed","cancelled","unknown"].includes(b.delivery)||
      (b.latencyMs!==null&&(!Number.isFinite(b.latencyMs)||b.latencyMs<0||b.latencyMs>120000)))throw Error("INVALID_RECEIPT");
    await d.store.event(owner(req),id(req),{turnId:b.turnId,speaker:b.speaker,kind:"translation",
      delivery:b.delivery,latencyMs:b.latencyMs,clientTiming:{speechEnd:b.speechEnd??null,outputStarted:b.outputStarted??null}});
    res.json({saved:true});
  }));
}
function publicError(e:unknown){
  const message=e instanceof Error?e.message:"";
  return /^(MEETING_|REHEARSAL_|TURN_|SOURCE_|TARGET_|TRANSLATED_|TRANSLATION_|AUDIO_|INVALID_|HINT_)[A-Z_]+$/.test(message)
    ?message:"MEETING_UNAVAILABLE_NO_RETRY";
}
let dependencies:Promise<Dependencies>|undefined;
async function devDependencies():Promise<Dependencies>{
  if(!dev())throw Error("MEETING_DEV_ONLY");
  if(!dependencies)dependencies=(async()=>{
    const {pool,isDevDatabase,dbReady}=await import("../db");
    await dbReady;
    if(!pool||!isDevDatabase)throw Error("MEETING_DATABASE_UNAVAILABLE");
    const {PgMeetingStore,meetingSchemaReady}=await import("./store");
    const {MeetingEngine}=await import("./engine");
    const {openaiRealtimeTranslationProvider}=await import("../translation/openaiRealtimeTranslator");
    const store=new PgMeetingStore(pool);
    return {store,engine:new MeetingEngine(store,openaiRealtimeTranslationProvider),
      paidApproved:PAID_LAUNCH_APPROVED,databaseReady:()=>meetingSchemaReady(pool!)};
  })().catch(e=>{dependencies=undefined;throw e;});
  return dependencies;
}
