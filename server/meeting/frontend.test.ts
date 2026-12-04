// @vitest-environment jsdom
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {randomUUID} from "node:crypto";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const html=readFileSync("server/meeting/public/index.html","utf8");
const script=readFileSync("server/meeting/public/meeting.js","utf8").replace(/^import .+;\n/,"");
const id="10000000-0000-4000-8000-000000000001",turnId="10000000-0000-4000-8000-000000000002";
const $=(id:string)=>document.getElementById(id) as HTMLInputElement;
const listeners:Array<[string,EventListenerOrEventListenerObject,any]>=[];
const response=(obj:any)=>new Response(JSON.stringify(obj),{headers:{"Content-Type":"application/json"}});
const ndjson=(events:any[])=>new Response(events.map(e=>JSON.stringify(e)).join("\n")+"\n");
const ready={paidReady:false,paidApproved:false,hintTariffReady:false,hintModel:"unpriced-fixture",
  translationReserveMicro:1275072,languageReserveMicro:3077,
  tariffs:{realtime:{source:"https://example.invalid",model:"fixture"},transcription:{source:"https://example.invalid",model:"fixture"},
    language:{source:"https://example.invalid",model:"fixture"}}};
const meeting={id,config:{guestVoice:false,auto:true},created_at:new Date().toISOString()};
async function flush(){for(let i=0;i<60;i++)await Promise.resolve();}
function fixture(admitted=false){
  const buffers:any[]=[],worklets:any[]=[];
  const node=(ctx:any)=>({ctx,connect:vi.fn(function(this:any){return this;}),disconnect:vi.fn(),
    gain:{value:1,setValueAtTime:vi.fn()},start:vi.fn(),stop:vi.fn(),buffer:null,onended:null});
  function context(sink:string){
    const c:any={sinkId:sink,state:"running",currentTime:1,sampleRate:48000,destination:{sink},
      audioWorklet:{addModule:vi.fn(async()=>{})},
      createGain:()=>node(c),
      createBuffer:(_ch:number,length:number,rate:number)=>({length,sampleRate:rate,data:new Float32Array(length),
        getChannelData(){return this.data;}}),
      createBufferSource:()=>{const n=node(c);buffers.push(n);return n;}};
    return c;
  }
  const buses:any={zoom:context("bh2"),headphones:context("ears"),ownerSource:node(null),guestStereo:node(null)};
  const net=vi.fn(async(path:string,options?:any)=>{
    if(path.endsWith("/status"))return response({...ready,paidReady:admitted});
    if(path.endsWith("/sessions")&&options?.method==="POST")return response(meeting);
    if(path.endsWith("/sessions"))return response({sessions:[]});
    if(path.includes("/receipt")||path.endsWith("/end"))return response({saved:true});
    if(path.endsWith("/turn"))return ndjson([{type:"done"}]);
    return response({...meeting,status:"active",budget_limit_micro_usd:15000000,reserved_micro_usd:0,settled_micro_usd:0});
  });
  const browser:any={location:{assign:vi.fn()},addEventListener:vi.fn()};
  const confirm=vi.fn(()=>true);
  const scope={document,window:browser,Option,fetch:net,confirm,AudioWorkletNode:class{
    port={onmessage:null};connect=vi.fn();disconnect=vi.fn();
    constructor(){worklets.push(this);}
  },audioBuses:()=>buses,crypto:{randomUUID},Float32Array,Int16Array,Uint8Array,
  TextDecoder,AbortController,performance:{now:()=>1000},atob,btoa,setTimeout,clearTimeout};
  const api=vm.runInNewContext(script+`\n;({play,turn,poll,capture,stopPlayers,startMeeting,endMeeting,hideHint,requestHint,
    setMeeting(value){meeting=value;processingFailure=null;connectionHealthy=true;},setLatest(v){latestGuest=v;},
    healthy(){return connectionHealthy;}})`,scope);
  return {api,scope,buses,buffers,worklets,net,confirm,browser};
}
beforeEach(()=>{document.documentElement.innerHTML=html.replace(/<!doctype html>/i,"");});
beforeEach(()=>{
  const add=document.addEventListener.bind(document);
  vi.spyOn(document,"addEventListener").mockImplementation(((type:string,listener:any,options:any)=>{
    if(type.startsWith("meeting-")||type==="keydown")listeners.push([type,listener,options]);
    add(type,listener,options);
  }) as any);
});
afterEach(()=>{
  for(const [type,listener,options] of listeners.splice(0))document.removeEventListener(type,listener,options);
  vi.useRealTimers();vi.restoreAllMocks();
});
describe("actual meeting UI script, offline only",()=>{
  it.each([false,true])("new speech suppresses late automatic output but retains an explicit approval card: %s",async(sensitive)=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    let resolve:(r:Response)=>void=()=>{};
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?new Promise<Response>(r=>{resolve=r;}):response({saved:true}));
    const pending=f.api.turn("owner",new Float32Array([.1]),500);
    await flush();f.api.capture(f.buses.ownerSource,f.buses.zoom,"owner");
    f.worklets[0].port.onmessage({data:new Float32Array(2048).fill(.1)});
    resolve(ndjson([{type:"source",text:sensitive?"Меня зовут Анна.":"Спасибо."},
      {type:"translation",decision:"translation",text:sensitive?"My name is Anna.":"Thank you.",
        audio:btoa(String.fromCharCode(100,10,100,10)),requiresApproval:sensitive},{type:"done"}]));
    await pending;await new Promise(r=>setTimeout(r,5));
    expect(f.buffers).toHaveLength(0);
    if(sensitive){
      expect($("transcript").textContent).toContain("Enter — озвучить");
      document.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",cancelable:true}));
      await new Promise(r=>setTimeout(r,5));expect(f.buffers).toHaveLength(1);
    }else expect($("transcript").textContent).toContain("Вывод отменён");
    f.api.stopPlayers();
  });
  it.each(["owner","guest"])("serializes %s audio before paint and until prior playback/receipt completes",async(speaker)=>{
    const f=fixture();await flush();f.api.setMeeting({...meeting,config:{...meeting.config,guestVoice:true}});
    const frames:Array<()=>void>=[];
    f.browser.requestAnimationFrame=(cb:()=>void)=>frames.push(cb);
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([
      {type:"source",text:speaker==="owner"?"Спасибо.":"Thank you."},
      {type:"translation",decision:"translation",text:speaker==="owner"?"Thank you.":"Спасибо.",
        audio:btoa(String.fromCharCode(100,10,100,10)),requiresApproval:false},{type:"done"},
    ]):response({saved:true}));
    await f.api.turn(speaker,new Float32Array([.1]),500);
    await f.api.turn(speaker,new Float32Array([.2]),700);
    expect(frames).toHaveLength(1);expect(f.buffers).toHaveLength(0);
    frames.shift()!();frames.shift()!();
    expect(f.buffers).toHaveLength(1);
    expect(frames).toHaveLength(0);
    f.buffers[0].onended();await flush();
    expect(frames).toHaveLength(1);
    frames.shift()!();frames.shift()!();
    expect(f.buffers).toHaveLength(2);f.api.stopPlayers();
  });
  it("Stop cancels deferred and queued audio before either has started",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    const frames:Array<()=>void>=[];
    f.browser.requestAnimationFrame=(cb:()=>void)=>frames.push(cb);
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([
      {type:"source",text:"Спасибо."},{type:"translation",decision:"translation",text:"Thank you.",
        audio:btoa(String.fromCharCode(100,10,100,10)),requiresApproval:false},{type:"done"},
    ]):response({saved:true}));
    await f.api.turn("owner",new Float32Array([.1]),500);
    await f.api.turn("owner",new Float32Array([.2]),700);
    f.api.stopPlayers();while(frames.length)frames.shift()!();
    expect(f.buffers).toHaveLength(0);
  });
  it("latches a failed playback receipt across a successful active-status poll",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    f.net.mockImplementation(async(path:string)=>{
      if(path.includes("/receipt"))throw Error("receipt lost");
      if(path.endsWith("/turn"))return ndjson([{type:"source",text:"Спасибо."},
        {type:"translation",decision:"translation",text:"Thank you.",audio:btoa(String.fromCharCode(100,10,100,10)),requiresApproval:false},{type:"done"}]);
      return response({...meeting,status:"active",budget_limit_micro_usd:40000000,reserved_micro_usd:0,settled_micro_usd:0});
    });
    await f.api.turn("owner",new Float32Array([.1]),500);
    await new Promise(r=>setTimeout(r,5));await flush();
    expect(f.api.healthy()).toBe(false);
    await f.api.poll();expect(f.api.healthy()).toBe(false);
    const calls=f.net.mock.calls.filter(([p])=>p.endsWith("/turn")).length;
    await f.api.turn("owner",new Float32Array([.2]),700);
    expect(f.net.mock.calls.filter(([p])=>p.endsWith("/turn"))).toHaveLength(calls);
    expect($("meetingNotice").textContent).toContain("квитанцию");
  });
  it("optionally holds even neutral speech for review without changing the default",async()=>{
    const f=fixture();await flush();f.api.setMeeting({...meeting,config:{...meeting.config,reviewAll:true}});
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([
      {type:"source",text:"Спасибо."},{type:"translation",decision:"translation",text:"Thank you.",
        audio:btoa(String.fromCharCode(100,10,100,10)),requiresApproval:false},{type:"done"},
    ]):response({saved:true}));
    await f.api.turn("owner",new Float32Array([.1]),500);
    expect(f.buffers).toHaveLength(0);
    expect($("transcript").textContent).toContain("Проверка каждой фразы включена");
    f.api.stopPlayers();
  });
  it("retains both sensitive fragments and one Enter confirms only the first",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    let n=0;
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([
      {type:"source",text:++n===1?"Меня зовут Анна.":"Адвоката зовут Сара."},
      {type:"translation",decision:"translation",text:n===1?"My name is Anna.":"My lawyer is Sarah.",
        audio:btoa(String.fromCharCode(100,10,100,10)),requiresApproval:true},
      {type:"done"},
    ]):response({saved:true}));
    await f.api.turn("owner",new Float32Array([.1]),500);
    await f.api.turn("owner",new Float32Array([.2]),700);
    expect([...$("transcript").querySelectorAll("button")].filter(b=>b.textContent==="Enter — озвучить")).toHaveLength(2);
    expect(f.buffers).toHaveLength(0);
    document.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",cancelable:true}));
    await new Promise(r=>setTimeout(r,5));
    expect(f.buffers).toHaveLength(1);
    expect([...$("transcript").querySelectorAll("button")].filter(b=>b.textContent==="Enter — озвучить")).toHaveLength(1);
    f.api.stopPlayers();
  });
  it("queues the second captured fragment instead of dropping it while the provider is busy",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    let resolveFirst:(r:Response)=>void=()=>{};
    let calls=0;
    f.net.mockImplementation(async(path:string)=>{
      if(path.endsWith("/turn")){
        if(++calls===1)return new Promise<Response>(r=>{resolveFirst=r;});
        return ndjson([{type:"source",text:"Second sentence."},{type:"done"}]);
      }
      return response({saved:true});
    });
    const first=f.api.turn("guest",new Float32Array([.1]),500);
    await flush();
    await f.api.turn("guest",new Float32Array([.2]),700);
    expect(calls).toBe(1);
    resolveFirst(ndjson([{type:"source",text:"First sentence."},{type:"done"}]));
    await first;await flush();
    expect(calls).toBe(2);
    expect($("transcript").textContent).toContain("First sentence.");
    expect($("transcript").textContent).toContain("Second sentence.");
  });
  it("does not drain queued owner speech after Pause",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    let resolveFirst:(r:Response)=>void=()=>{};
    let calls=0;
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")
      ? (++calls,new Promise<Response>(r=>{resolveFirst=r;})):response({saved:true}));
    const first=f.api.turn("owner",new Float32Array([.1]),500);
    await flush();await f.api.turn("owner",new Float32Array([.2]),700);
    document.dispatchEvent(new CustomEvent("meeting-pause",{detail:true}));
    resolveFirst(ndjson([{type:"done"}]));
    await first;await flush();expect(calls).toBe(1);
  });
  it("requests Hint on source before the RU translation stream is allowed to finish",async()=>{
    const f=fixture();await flush();f.api.setMeeting({...meeting,config:{hints:true,guestVoice:false}});
    let finish=()=>{};
    f.net.mockImplementation(async(path:string,options:any)=>{
      if(path.endsWith("/hint")){
        const {turnId:t}=JSON.parse(options.body);
        return response({events:[{type:"hint",turnId:t,cards:[{en:"Could you clarify?",ru:"Уточните?"}]}]});
      }
      if(path.endsWith("/turn"))return new Response(new ReadableStream({
        start(controller){
          const encode=(e:any)=>new TextEncoder().encode(JSON.stringify(e)+"\n");
          controller.enqueue(encode({type:"source",text:"Please confirm the document."}));
          finish=()=>{
            controller.enqueue(encode({type:"translation",decision:"translation",text:"Подтвердите документ.",audio:""}));
            controller.enqueue(encode({type:"done"}));controller.close();
          };
        },
      }));
      return response({saved:true});
    });
    const pending=f.api.turn("guest",new Float32Array([.8]),500);
    await flush();
    expect(f.net.mock.calls.some(c=>c[0].endsWith("/hint"))).toBe(true);
    expect(document.getElementById("guestTranslation")!.textContent).toBe("");
    expect(document.getElementById("hintCards")!.textContent).toContain("Could you clarify?");
    finish();await pending;expect(f.buffers).toHaveLength(0);
  });
  it("renders only the newest bottom card, never speaks it, and dismisses it on owner speech",async()=>{
    const f=fixture();await flush();f.api.setMeeting({...meeting,config:{hints:true,guestVoice:false}});
    let late:(v:any)=>void=()=>{};
    f.net.mockImplementation(async(path:string,options:any)=>{
      if(path.endsWith("/hint")){
        const {turnId:t}=JSON.parse(options.body);
        if(t===turnId)return new Promise(r=>{late=r;});
        return response({events:[{type:"hint",turnId:t,cards:[{en:"Please clarify.",ru:"Уточните."},{en:"Please repeat.",ru:"Повторите."}]}]});
      }
      return response({saved:true});
    });
    f.api.setLatest(turnId);const old=f.api.requestHint(id,turnId,500,0);await flush();
    f.api.hideHint();const fresh=randomUUID();f.api.setLatest(fresh);
    await f.api.requestHint(id,fresh,500,0);
    expect(document.getElementById("hintTray")!.hidden).toBe(false);
    expect(document.querySelectorAll(".hint-card")).toHaveLength(2);
    late(response({events:[{type:"hint",turnId,cards:[{en:"STALE",ru:"Старое"}]}]}));await old;
    expect(document.getElementById("hintCards")!.textContent).not.toContain("STALE");
    expect(f.buffers).toHaveLength(0);
    f.api.hideHint();expect(document.getElementById("hintTray")!.hidden).toBe(true);
  });
  it.each([
    ["Мой адрес 215 Main Street.","My address is 215 Main Street."],
    ["Срок подачи завтра.","The filing deadline is tomorrow."],
    ["Меня зовут Анна Петрова.","My name is Anna Petrova."],
    ["Встреча в марте.","The appointment is in March."],
    ["Она принесёт двенадцать документов.","She will bring twelve documents."],
    ["Она поможет.","Anna will help."],
    ["Номер записан.","The reference is ٢١٥."],
  ])("holds sensitive speech until Enter even if classification says safe: %s",async(source,target)=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([
      {type:"source",text:source},{type:"translation",decision:"translation",text:target,audio:"AAE=",requiresApproval:false},{type:"done"},
    ]):response({saved:true}));
    await f.api.turn("owner",new Float32Array([.8]),500);
    expect(f.buffers).toHaveLength(0);
    expect(document.querySelector(".owner-preview")?.textContent).toBe(target);
    document.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",repeat:true}));
    expect(f.buffers).toHaveLength(0);
    document.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter"}));
    await new Promise(r=>setTimeout(r,5));
    expect(f.buffers).toHaveLength(1);f.api.stopPlayers();
  });
  it.each(["escape","pause","route","stop","end"])("invalidates pending approval on %s, without replay",async(action)=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([
      {type:"source",text:"Мой адрес 215."},
      {type:"translation",decision:"translation",text:"My address is 215.",audio:"AAE=",requiresApproval:true},{type:"done"},
    ]):response({saved:true}));
    await f.api.turn("owner",new Float32Array([.8]),500);
    if(action==="escape")document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}));
    if(action==="pause")document.dispatchEvent(new CustomEvent("meeting-pause",{detail:true}));
    if(action==="route")document.dispatchEvent(new CustomEvent("meeting-audio-recheck"));
    if(action==="stop")$("transcript").querySelector("button")!.click();
    if(action==="end")await f.api.endMeeting();
    document.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter"}));
    await new Promise(r=>setTimeout(r,5));
    expect(f.buffers).toHaveLength(0);
    expect([...$("transcript").querySelectorAll("button")].some(b=>b.textContent==="Enter — озвучить")).toBe(false);
  });
  it("speaks classified neutral text without Enter, after painting the EN preview",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([
      {type:"source",text:"Я понимаю, о чём вы говорите."},
      {type:"translation",decision:"translation",text:"I understand what you mean.",audio:"AAE=",requiresApproval:false},{type:"done"},
    ]):response({saved:true}));
    await f.api.turn("owner",new Float32Array([.8]),500);
    expect(document.querySelector(".owner-preview")?.textContent).toBe("I understand what you mean.");
    await new Promise(r=>setTimeout(r,5));expect(f.buffers).toHaveLength(1);f.api.stopPlayers();
  });
  it("never treats Enter in another input as approval",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([
      {type:"source",text:"Меня зовут Анна."},
      {type:"translation",decision:"translation",text:"My name is Anna.",audio:"AAE=",requiresApproval:true},{type:"done"},
    ]):response({saved:true}));
    await f.api.turn("owner",new Float32Array([.8]),500);
    $("meetingGoal").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
    await new Promise(r=>setTimeout(r,5));expect(f.buffers).toHaveLength(0);f.api.stopPlayers();
  });
  it("locks Hint for stage B independently of whether its tariff is known",async()=>{
    const f=fixture(true);await flush();
    $("hintEnabled").checked=true;$("meetingConsent").checked=true;
    expect($("hintEnabled").disabled).toBe(true);
    await f.api.startMeeting();
    const create=f.net.mock.calls.find(([p,o])=>p.endsWith("/sessions")&&o?.method==="POST")!;
    expect(JSON.parse(create[1].body).hints).toBe(false);
    await f.api.endMeeting();
  });
  it("closes both translated outputs during route verification, without replay after success",async()=>{
    const f=fixture();await flush();f.api.setMeeting({...meeting,config:{...meeting.config,guestVoice:true}});
    let release:any;
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?new Promise(r=>{release=r;}):response({saved:true}));
    const pending=f.api.turn("guest",new Float32Array([.1]),500);await flush();
    f.buses.checkingDevices=true;
    document.dispatchEvent(new CustomEvent("meeting-audio-recheck"));
    await f.api.turn("owner",new Float32Array([.1]),500);
    expect(f.net.mock.calls.filter(([p])=>p.endsWith("/turn"))).toHaveLength(1);
    f.buses.checkingDevices=false;
    release(ndjson([{type:"translation",decision:"translation",text:"Перевод",audio:"AAE="},{type:"done"}]));
    await pending;
    expect(f.buffers).toHaveLength(0);
    expect(f.buses.guestStereo.disconnect).not.toHaveBeenCalled();
  });
  it("only reads readiness/history on load and cannot enable paid Start through a checkbox",async()=>{
    const f=fixture();await flush();
    $("meetingConsent").click();expect($("meetingStart").disabled).toBe(true);
    expect(f.net.mock.calls.every(([,o])=>o?.method!=="POST")).toBe(true);
    expect(f.worklets).toHaveLength(0);expect(f.confirm).not.toHaveBeenCalled();
  });
  it("freezes consent/config before delayed audio preparation",async()=>{
    const f=fixture(true);await flush();$("meetingConsent").checked=true;
    let resolve:any;const wait=new Promise(r=>{resolve=r;});
    f.buses.zoom.audioWorklet.addModule.mockReturnValue(wait);
    f.buses.headphones.audioWorklet.addModule.mockReturnValue(wait);
    const start=f.api.startMeeting();await flush();
    $("autoLanguage").checked=false;$("guestVoice").checked=true;
    resolve(undefined);await start;await flush();
    const create=f.net.mock.calls.find(([p,o])=>p.endsWith("/sessions")&&o?.method==="POST")!;
    expect(JSON.parse(create[1].body)).toMatchObject({auto:true,guestVoice:false,consent:true});
    expect(f.worklets).toHaveLength(2);
    await f.api.endMeeting();
  });
  it("Stop during asynchronous audio prep prevents a later paid start",async()=>{
    const f=fixture(true);await flush();$("meetingConsent").checked=true;
    let resolve:any;const wait=new Promise(r=>{resolve=r;});
    f.buses.zoom.audioWorklet.addModule.mockReturnValue(wait);
    const start=f.api.startMeeting();await flush();await f.api.endMeeting();
    resolve(undefined);await start;
    expect(f.net.mock.calls.some(([p,o])=>p.endsWith("/sessions")&&o?.method==="POST")).toBe(false);
    expect(f.worklets).toHaveLength(0);
  });
  it("never starts while the preflight output is paused",async()=>{
    const f=fixture(true);await flush();f.buses.paused=true;$("meetingConsent").checked=true;
    await f.api.startMeeting();
    expect(f.confirm).not.toHaveBeenCalled();expect($("meetingNotice").textContent).toContain("снимите паузу");
  });
  it("routes guest TTS only to headphones and owner output only to BlackHole",async()=>{
    const f=fixture();await flush();
    const ui={delivery:document.createElement("small"),stop:document.createElement("button")};
    f.api.play(new Float32Array([.1,.2]),f.buses.headphones,"guest",ui,turnId,500,id);
    f.api.play(new Float32Array([.1,.2]),f.buses.zoom,"owner",ui,turnId,500,id);
    expect(f.buffers.map(b=>b.ctx.sinkId)).toEqual(["ears","bh2"]);
    f.api.stopPlayers("owner");
    expect(f.buffers[1].stop).toHaveBeenCalled();
    expect(f.buffers[0].stop).not.toHaveBeenCalled();
    f.api.stopPlayers();
  });
  it("does not claim audio from silence was played or use missing latency as zero",async()=>{
    const f=fixture();await flush();
    expect(()=>f.api.play(new Float32Array(20),f.buses.zoom,"owner",{},turnId,500,id)).toThrow("тишина");
    expect(f.net.mock.calls.some(([p])=>p.endsWith("/receipt"))).toBe(false);
  });
  it("keeps owner phrases out of the center and plays only approved buffered EN",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    $("guestText").textContent="Previous guest sentence";
    f.net.mockImplementation(async(path:string,options?:any)=>{
      if(path.endsWith("/turn"))return ndjson([
        {type:"source",text:"This is my own sentence."},
        {type:"translation",decision:"original",text:"ignored generated speech",audio:"AAE="},
        {type:"done"},
      ]);
      return response({saved:true});
    });
    const original=new Float32Array([.125,.25]);
    await f.api.turn("owner",original,500);
    expect($("guestText").textContent).toBe("Previous guest sentence");
    expect(f.buffers).toHaveLength(0);
    document.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter"}));
    await new Promise(r=>setTimeout(r,5));
    expect(f.buffers[0].buffer.data).toEqual(original);
    expect(f.buffers[0].ctx.sinkId).toBe("bh2");f.api.stopPlayers();
  });
  it("unknown language never makes an output source",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([
      {type:"translation",decision:"repeat",text:"",audio:"AAE=",message:"Повторите"},
      {type:"done"},
    ]):response({saved:true}));
    await f.api.turn("owner",new Float32Array([.1]),500);
    expect(f.buffers).toHaveLength(0);expect($("transcript").textContent).toContain("Повторите");
  });
  it("pause discards late output without replaying speech or cutting guest original",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    let release:any;
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?new Promise(r=>{release=r;}):response({saved:true}));
    const pending=f.api.turn("owner",new Float32Array([.1]),500);await flush();
    document.dispatchEvent(new CustomEvent("meeting-pause",{detail:true}));
    release(ndjson([{type:"translation",decision:"original",text:"English",audio:"AAE="},{type:"done"}]));
    await pending;
    expect(f.buffers).toHaveLength(0);
    document.dispatchEvent(new CustomEvent("meeting-pause",{detail:false}));
    expect(f.buffers).toHaveLength(0);
    expect(f.buses.guestStereo.disconnect).not.toHaveBeenCalled();
  });
  it("Stop on a pending phrase discards late translated audio without exposing raw Russian",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    let release:any;
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?new Promise(r=>{release=r;}):response({saved:true}));
    const pending=f.api.turn("owner",new Float32Array([.9,.8]),500);await flush();
    const stop=[...$("transcript").querySelectorAll("button")].find(b=>b.textContent==="Стоп")!;
    stop.click();
    release(ndjson([{type:"translation",decision:"translation",text:"My name is Anna.",audio:"AAE="},{type:"done"}]));
    await pending;
    expect(f.buffers).toHaveLength(0);
    expect(f.buses.guestStereo.disconnect).not.toHaveBeenCalled();
  });
  it("Pause silences an active owner source and never replays it on resume",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    const ui={delivery:document.createElement("small"),stop:document.createElement("button")};
    f.api.play(new Float32Array([.1,.2]),f.buses.zoom,"owner",ui,turnId,500,id);
    document.dispatchEvent(new CustomEvent("meeting-pause",{detail:true}));
    expect(f.buffers[0].stop).toHaveBeenCalledOnce();
    expect(f.buffers[0].ctx.sinkId).toBe("bh2");
    document.dispatchEvent(new CustomEvent("meeting-pause",{detail:false}));
    expect(f.buffers).toHaveLength(1);
    expect(f.buses.guestStereo.disconnect).not.toHaveBeenCalled();
  });
  it("translates only the provider's English audio, never the retained Russian capture",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    const english=new Int16Array([1200,-1300,1400]),bytes=new Uint8Array(english.buffer);
    const audio=btoa(String.fromCharCode(...bytes));
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([
      {type:"source",text:"Пожалуйста, проверьте мой адрес."},
      {type:"translation",decision:"translation",text:"Please check my address.",audio},{type:"done"},
    ]):response({saved:true}));
    await f.api.turn("owner",new Float32Array([.9,.8,.7]),500);
    expect(f.buffers).toHaveLength(0);
    [...$("transcript").querySelectorAll("button")].find(b=>b.textContent==="Enter — озвучить")!.click();
    await new Promise(r=>setTimeout(r,5));
    expect(f.buffers).toHaveLength(1);expect(f.buffers[0].ctx.sinkId).toBe("bh2");
    expect(Array.from(f.buffers[0].buffer.data)).toEqual(Array.from(english,x=>Math.fround(x/32768)));
    f.api.stopPlayers();
  });
  it.each([0,.01])("never uploads steady silence / quiet noise amplitude %s from capture",async(amplitude)=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    let clock=0;f.scope.performance.now=()=>clock;
    f.api.capture(f.buses.ownerSource,f.buses.zoom,"owner");
    let seed=713;
    for(let frame=0;frame<150;frame++){
      const data=new Float32Array(2048);
      for(let i=0;i<data.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;data[i]=((seed/4294967296)*2-1)*amplitude;}
      clock+=2048/48;f.worklets[0].port.onmessage({data});
    }
    await flush();
    expect(f.net.mock.calls.filter(([p])=>p.endsWith("/turn"))).toHaveLength(0);
    expect(f.buffers).toHaveLength(0);
  });
  it("missing final stream receipt is not silently reported as success",async()=>{
    const f=fixture();await flush();f.api.setMeeting(meeting);
    f.net.mockImplementation(async(path:string)=>path.endsWith("/turn")?ndjson([{type:"source",text:"fixture"}]):response({}));
    await f.api.turn("owner",new Float32Array([.1]),500);
    expect(f.api.healthy()).toBe(false);
    expect($("meetingNotice").textContent).toContain("до квитанции");
    f.net.mockImplementation(async()=>response({...meeting,status:"active",budget_limit_micro_usd:40000000,reserved_micro_usd:0,settled_micro_usd:0}));
    await f.api.poll();expect(f.api.healthy()).toBe(false);
    expect($("meetingNotice").textContent).toContain("до квитанции");
  });
  it("attempts only three read-only recoveries, never replays paid audio",async()=>{
    vi.useFakeTimers();
    const f=fixture();await flush();f.api.setMeeting(meeting);
    f.net.mockImplementation(async()=>{throw Error("connection lost");});
    await f.api.poll();await vi.advanceTimersByTimeAsync(8000);
    expect(f.net.mock.calls.filter(([p])=>p.endsWith("/sessions/"+id))).toHaveLength(4);
    expect(f.net.mock.calls.filter(([,o])=>o?.method==="POST")).toHaveLength(0);
    expect($("meetingNotice").textContent).toContain("за три попытки");
    await f.api.endMeeting();
  });
});
