import { describe,expect,it,vi } from "vitest";
// Future Hint path only, with fake providers. The real stage flag stays OFF.
vi.mock("./config",async(original)=>({...await original<any>(),HINT_MODEL:"gpt-4o-mini",MEETING_HINT_ENABLED:true}));
import { MeetingEngine,realtimeUpper,textUpper } from "./engine";
import { decodeAudio,englishDecision,TRANSLATION_RESERVE_MICRO,LANGUAGE_RESERVE_CEIL } from "./config";

it("charges the complete frozen Hint bound on barge-in instead of blocking translation as unknown",async()=>{
  const controller=new AbortController();
  const store:any={reserve:vi.fn(async()=>{}),settle:vi.fn(async()=>{})};
  const chat=vi.fn(async()=>{controller.abort();throw Error("ABORTED");});
  const engine:any=new MeetingEngine(store,{} as any,chat);
  await expect(engine.textCall("owner","meeting","meeting:turn:hint","gpt-4o-mini",
    "fixture","fixture",512,controller.signal,10000)).rejects.toThrow("ABORTED");
  expect(store.settle).toHaveBeenCalledWith("owner","meeting","meeting:turn:hint",10000,
    {cancelledHint:true,usageMissing:true,fullReserveCharged:true});
});

const owner="fixture-owner",id="10000000-0000-4000-8000-000000000001";
const turnId="10000000-0000-4000-8000-000000000002";
const usage={input_token_details:{audio_tokens:100,text_tokens:200},output_token_details:{audio_tokens:20,text_tokens:0}};
function setup(opts:{source?:string;target?:string;auto?:boolean;hints?:boolean;classification?:any;mode?:string;status?:string;usage?:any;failReserve?:boolean}={}){
  const events:any[]=[],sequence:string[]=[];
  const store:any={
    get:vi.fn(async()=>({id,config:{auto:opts.auto??true,hints:opts.hints??false,goal:"",guestVoice:false},
      max_duration_seconds:3600,created_at:new Date()})),
    reserve:vi.fn(async()=>{sequence.push("reserve");if(opts.failReserve)throw Error("MEETING_BUDGET_EXHAUSTED");}),
    settle:vi.fn(async()=>{sequence.push("settle");}),event:vi.fn(async()=>{}),
  };
  let callback:any;
  const session={sendAudio:vi.fn(),commitInput:vi.fn(()=>{
    sequence.push("commit");
    callback({type:"input_committed",itemId:"item"});
    callback({type:"response_created",responseId:"response",sourceItemId:"item"});
    if(opts.mode==="unattributed")callback({type:"translated_audio",base64:"AAE=",responseId:"other"});
    callback({type:"source_transcript",text:opts.source||"This is what I mean.",itemId:"item"});
    callback({type:"translated_audio",base64:"AAE=",responseId:"response"});
    callback({type:"translated_transcript_done",text:opts.target??"I would like to change the appointment.",responseId:"response"});
    callback({type:"turn_completed",metrics:{responseId:"response",sourceItemId:"item",
      responseStatus:opts.status||"completed",usage:opts.usage===undefined?usage:opts.usage}});
  }),cancel:vi.fn(),stop:vi.fn(),onEvent:vi.fn((cb:any)=>{callback=cb;cb({type:"ready",model:"gpt-realtime"});})};
  const provider:any={startSession:vi.fn(async()=>{sequence.push("provider");return session;})};
  const chat=vi.fn(async(body:any)=>{
    sequence.push("chat");
    return {model:body.model,choices:[{finish_reason:"stop",message:{content:JSON.stringify(
      body.max_tokens===128?opts.classification??{language:"en",confidence:.999}:
        {suggestion:{en:"Could you clarify that?",translation:"Можете уточнить?"}})}}],
      usage:{prompt_tokens:100,completion_tokens:40}};
  });
  const engine=new MeetingEngine(store,provider,chat);
  const run=(speaker="owner",signal=new AbortController().signal)=>engine.turn(owner,id,
    {turnId,speaker,audio:Buffer.alloc(4800,4).toString("base64")},e=>events.push(e),signal);
  return {store,provider,session,chat,engine,events,sequence,run};
}
describe("meeting language and cost policy",()=>{
  it.each([true,false])("passes entity approval requirement even with Auto %s",async(auto)=>{
    const f=setup({auto,classification:{language:"ru",confidence:1,sensitive:true}});
    await f.run();
    expect(f.events.find(e=>e.type==="translation").requiresApproval).toBe(true);
    expect(f.chat.mock.calls[0][0].messages[0].content).toContain("sensitive");
  });
  it("allows classified neutral speech and treats missing entity status conservatively",async()=>{
    const neutral=setup({classification:{language:"ru",confidence:1,sensitive:false}});
    await neutral.run();expect(neutral.events.find(e=>e.type==="translation").requiresApproval).toBe(false);
    const missing=setup();await missing.run();
    expect(missing.events.find(e=>e.type==="translation").requiresApproval).toBe(true);
  });
  it.each(["owner","guest"])("keeps the approved Spike model and omits prompt overrides for %s",async(speaker)=>{
    const f=setup({auto:false});await f.run(speaker);
    const config=f.provider.startSession.mock.calls[0][0];
    expect(config.model).toBe("gpt-realtime");
    expect(config.outputLanguage).toBe(speaker==="guest"?"ru":"en");
    expect(config.sourceLangHint).toBe(speaker==="guest"?"en":"auto");
    expect(config).not.toHaveProperty("instructionsOverride");
    expect(config.manualTurn).toBe(true);
  });
  it.each([
    ["This is what I mean.",{language:"en",confidence:.999},true,"original"],
    ["Да, this is my address.",{language:"en",confidence:1},true,"repeat"],
    ["Yes",{language:"en",confidence:1},true,"repeat"],
    ["No idea",{language:"en",confidence:1},true,"repeat"],
    ["Давайте завтра",{language:"ru",confidence:1},true,"translation"],
    ["Hello, давайте tomorrow",{language:"mixed",confidence:1},true,"translation"],
    ["This is what I mean.",{language:"en",confidence:.8},true,"repeat"],
    ["This is what I mean.",{language:"en",confidence:NaN},true,"repeat"],
    ["This is what I mean.",null,false,"translation"],
    ["",null,false,"repeat"],
  ])("gates %s without ever defaulting to raw bypass",(text,c,auto,result)=>{
    expect(englishDecision(String(text),c,Boolean(auto))).toBe(result);
  });
  it("accounts missing usage as unknown, never zero",()=>{
    expect(realtimeUpper(undefined)).toBeNull();expect(realtimeUpper({})).toBeNull();
    expect(realtimeUpper({...usage,output_token_details:{audio_tokens:99999,text_tokens:0}})).toBeNull();
    expect(realtimeUpper(usage)).toBe(100*32+200*4+20*64+120000);
    expect(textUpper(undefined,.15,.6)).toBeNull();
    expect(textUpper({prompt_tokens:100,completion_tokens:20},.15,.6)).toBe(27);
  });
  it("bounds audio by actual PCM and rejects malformed payloads",()=>{
    expect(()=>decodeAudio("not audio")).toThrow();
    expect(()=>decodeAudio(Buffer.alloc(800000).toString("base64"))).toThrow();
    expect(()=>decodeAudio(Buffer.alloc(2401).toString("base64"))).toThrow();
    expect(decodeAudio(Buffer.alloc(4800).toString("base64")).length).toBe(4800);
  });
});
describe("bounded meeting engine, no real providers",()=>{
  it("blocks the observed 215 → 205 address corruption without changing the model or prompt",async()=>{
    const f=setup({source:"Меня зовут Анна Петрова. Мой адрес: улица Мэйн, дом 215, квартира 12.",
      target:"My name is Anna Petrova, my address is Main Street, building 205, apartment 12.",auto:false});
    await f.run();
    expect(f.events.find(e=>e.type==="translation").decision).toBe("repeat");
    expect(f.store.settle).toHaveBeenCalled();
  });
  it.each([0,.02])("rejects silence / low white noise amplitude %s before any paid reserve",async(amplitude)=>{
    const f=setup();const pcm=Buffer.alloc(96000);let seed=713;
    for(let i=0;i<pcm.length;i+=2){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      pcm.writeInt16LE(Math.round(((seed/4294967296)*2-1)*32767*amplitude),i);
    }
    await f.engine.turn(owner,id,{turnId,speaker:"owner",audio:pcm.toString("base64")},e=>f.events.push(e),new AbortController().signal);
    expect(f.store.reserve).not.toHaveBeenCalled();expect(f.provider.startSession).not.toHaveBeenCalled();
    expect(f.events).toMatchObject([{type:"translation",decision:"repeat",audio:""}]);
  });
  it("reserves before either provider; only releases original after complete source + language decision",async()=>{
    const f=setup();await f.run();
    expect(f.sequence.indexOf("reserve")).toBeLessThan(f.sequence.indexOf("provider"));
    expect(f.store.reserve.mock.calls[0].at(-1)).toBe(TRANSLATION_RESERVE_MICRO);
    expect(f.store.reserve.mock.calls[1].at(-1)).toBe(LANGUAGE_RESERVE_CEIL);
    expect(f.events.find(e=>e.type==="translation").decision).toBe("original");
    expect(f.store.settle.mock.calls.every(c=>c[3]!==null)).toBe(true);
    expect(f.provider.startSession.mock.calls[0][0]).toMatchObject({manualTurn:true,maxOutputTokens:2048,outputLanguage:"en"});
  });
  it("auto OFF never bypasses clear English; entity safety still requires classification",async()=>{
    const f=setup({auto:false});await f.run();
    expect(f.chat).toHaveBeenCalledOnce();
    expect(f.events.find(e=>e.type==="translation").decision).toBe("translation");
  });
  it("unknown language emits repeat, not a playback authorization",async()=>{
    const f=setup({classification:{language:"unknown",confidence:1}});await f.run();
    expect(f.events.find(e=>e.type==="translation").decision).toBe("repeat");
  });
  it("does not open any provider when budget reserve fails",async()=>{
    const f=setup({failReserve:true});await expect(f.run()).rejects.toThrow("BUDGET");
    expect(f.provider.startSession).not.toHaveBeenCalled();expect(f.chat).not.toHaveBeenCalled();
  });
  it.each(["cancelled","incomplete"])("never authorizes output of a %s response",async(status)=>{
    const f=setup({status,auto:false});await expect(f.run()).rejects.toThrow("CORRELATION");
    expect(f.events.some(e=>e.type==="translation")).toBe(false);
    expect(f.store.settle.mock.calls.find(c=>c[2].endsWith(":translation"))?.[3]).toBeNull();
    expect(f.session.cancel).toHaveBeenCalled();
  });
  it("missing provider usage retains reserve and blocks output",async()=>{
    const f=setup({usage:null,auto:false});await expect(f.run()).rejects.toThrow("USAGE_UNKNOWN");
    expect(f.events.some(e=>e.type==="translation")).toBe(false);
    expect(f.store.settle.mock.calls.find(c=>c[2].endsWith(":translation"))?.[3]).toBeNull();
  });
  it("rejects foreign response audio",async()=>{
    const f=setup({mode:"unattributed",auto:false});await expect(f.run()).rejects.toThrow("AUDIO_UNATTRIBUTED");
    expect(f.events.some(e=>e.type==="translation")).toBe(false);
  });
  it("reuses actual shared Brain and produces only a real returned card",async()=>{
    const f=setup({hints:true});await f.run("guest");
    expect(f.chat).not.toHaveBeenCalled();
    f.store.report=vi.fn(async()=>({meeting:{status:"active",config:{hints:true,goal:""}},
      events:[{speaker:"guest",kind:"self",turn_id:turnId,source_text:"Could you confirm the filing date?"}]}));
    await f.engine.suggest(owner,id,turnId,e=>f.events.push(e),new AbortController().signal);
    expect(f.events.find(e=>e.type==="hint").cards).toEqual([{en:"Could you clarify that?",ru:"Можете уточнить?"}]);
    const body=f.chat.mock.calls[0][0];
    expect(body.messages[0].content).toContain("never guess unknown facts");
    expect(f.provider.startSession.mock.calls[0][0].outputMode).toBe("text");
    expect(f.events.find(e=>e.type==="translation").speaker).toBe("guest");
  });
  it("rejects stale or foreign source before reserving money",async()=>{
    const f=setup();
    f.store.report=vi.fn(async()=>({meeting:{status:"active",config:{hints:true}},
      events:[{speaker:"guest",kind:"self",turn_id:"another",source_text:"new turn"}]}));
    await expect(f.engine.suggest(owner,id,turnId,()=>{},new AbortController().signal)).rejects.toThrow("STALE");
    expect(f.store.reserve).not.toHaveBeenCalled();expect(f.chat).not.toHaveBeenCalled();
  });
  it("already aborted request cannot leak a ready provider session",async()=>{
    const f=setup();const controller=new AbortController();controller.abort();
    await expect(f.run("owner",controller.signal)).rejects.toThrow("INTERRUPTED");
    expect(f.provider.startSession).not.toHaveBeenCalled();
  });
});
