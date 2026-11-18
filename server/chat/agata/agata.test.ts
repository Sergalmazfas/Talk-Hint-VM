import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { AgataBridge } from "./bridge";
import { AgataProvider } from "./provider";
import { agataConfiguration, approvalFromTranscript, dailyLimit, digest, readbackSpoken, sameAgent } from "./policy";
import { ChatService } from "../service";
import { proposedPlan } from "../plans";
import { voicePlanReadback } from "../voicePlan";
import { AgataRuntime } from "./runtime";
import { ChatError } from "../contracts";
import { agataRetryNotice as voiceFailureNotice } from "./instructions";

afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
const pause = () => new Promise(resolve => setTimeout(resolve, 5));
const fixture = (language = "ru", goal = "Узнать о студии 700 в 1818 Park") => {
  const action = proposedPlan({ goal, ownerFacts: ["Срок аренды согласован"], sayAsk: ["Узнать наличие"],
    expectedQuestions: [], unknowns: [], language: "en", executor: "secretary", targetPhone: "+14055550123",
    disclosurePolicy: { allowed: [], forbidden: ["Не платить"] } });
  const readback = voicePlanReadback(action, language);
  action.voiceReadback = { offset: 0, length: readback.length };
  const socket = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), close: vi.fn() });
  const row = { id: "session", user_id: "owner", conversation_id: "same-chat", call_id: "call_agata",
    agent_id: "agent_agata", created_at: new Date(), max_seconds: 300,
    evidence: { joined: true, language, cardConfirmationVersion: 1 } };
  const state: any = { ...row.evidence };
  const store: any = { own: vi.fn(async () => ({ ...row, evidence: state })),
    evidence: vi.fn(async (_id, patch) => Object.assign(state, patch)), played: vi.fn(),
    unknown: vi.fn(async () => {}), settle: vi.fn(async () => true),
    modelMeter: vi.fn(()=>({reserve:vi.fn(async()=>"quoted"),settle:vi.fn(async()=>{})})) };
  const chat: any = { send: vi.fn(async () => ({ message:{id:"user-message"},reply: { id: "reply" } })),
    cancelVoice: vi.fn(async () => ({})),
    confirmPlan: vi.fn(), repo: {supersedeAgataTurn:vi.fn(async()=>{}),
      one: vi.fn(async () => ({ id: "reply", text: readback, status: "complete", action })) } };
  const provider: any = { stop: vi.fn(), get: vi.fn(async () => ({})) };
  const bridge = new AgataBridge(socket as any, row, chat, store, provider);
  const events = () => socket.send.mock.calls.map(([x]) => JSON.parse(x));
  return { action, readback, socket, row, store, chat, provider, bridge, state, events };
};
describe("Agata isolated Retell configuration and paid admission", () => {
  it("exposes only the current session reply and preserves the primary close reason for future iOS", async () => {
    const runtime = new AgataRuntime({} as any, {} as any, {} as any);
    const row: any = { id: "session", conversation_id: "own-chat", state: "ended", end_reason: "stop_not_reconciled",
      evidence: { replyId: "current-reply", closeIntent: { reason: "silence_30s" } } };
    const own = vi.spyOn(runtime.store, "own").mockResolvedValue(row);
    vi.spyOn(runtime.store, "budget").mockResolvedValue({} as any);
    expect(await runtime.status("owner", "session")).toMatchObject({
      sessionId: "session", replyId: "current-reply", endReason: "silence_30s" });
    expect(own).toHaveBeenCalledWith("owner", "session");
    row.evidence = {};
    expect((await runtime.status("owner", "session")).replyId).toBeNull();
  });
  it("has a distinct agent and callback, Merritt, RU/ES/EN, no numbers, 30s silence and no Retell memory", () => {
    const c = agataConfiguration("https://example.replit.dev");
    expect(c.agent_name).toContain("Агата");
    expect(c.voice_id).toBe("retell-Merritt");
    expect(c.language).toEqual(["ru-RU","es-ES","en-US"]);
    expect(c.response_engine.llm_websocket_url).toContain("/chat-agata-engine/{{agata_ticket}}");
    expect(c.end_call_after_silence_ms).toBe(30000);
    expect(c.contact_memory_config).toEqual({ enable_read: false, enable_update: false });
    expect(c.post_call_analysis_model).toBeNull();
    expect(c.post_call_analysis_data).toEqual([]);
    expect(sameAgent({ ...c, post_call_analysis_model: "gpt-5.6-terra" }, c)).toBe(false);
    expect(JSON.stringify(c)).not.toMatch(/retell-phone-engine|agent_610e|phone_number/);
  });
  it("rejects insecure callback origins; uses approved $5 default and explicit zero as an off switch", () => {
    expect(() => agataConfiguration("http://example.com")).toThrow();
    expect(dailyLimit({})).toBe(5000000);
    for (const n of ["", "0", "-1", "NaN", "1000"]) expect(dailyLimit({ CHAT_AGATA_DAILY_USD: n })).toBe(0);
    expect(dailyLimit({ CHAT_AGATA_DAILY_USD: "5" })).toBe(5000000);
  });
  it("accepts provider key reordering but rejects additional tools and changed callback", () => {
    const c=agataConfiguration("https://example.com");
    expect(sameAgent({...c,response_engine:{llm_websocket_url:c.response_engine.llm_websocket_url,type:"custom-llm"}},c)).toBe(true);
    expect(sameAgent({...c,pre_session_tools:[{name:"unsafe"}]},c)).toBe(false);
    expect(sameAgent({...c,response_engine:{...c.response_engine,llm_websocket_url:"wss://wrong"}},c)).toBe(false);
    const { post_call_analysis_model, post_call_analysis_data, ...omittedNulls } = c;
    expect(sameAgent(omittedNulls,c)).toBe(true); // Get Agent omits the explicitly cleared settings.
    expect(sameAgent({...c,post_call_analysis_data:[{name:"unexpected"}]},c)).toBe(false);
  });
  it("accepts the previous DB pin only after the live profile confirms disabled analysis", async () => {
    const origin="https://example.com", c=agataConfiguration(origin);
    const {post_call_analysis_model,post_call_analysis_data,...previous}=c;
    const store:any={pool:{query:vi.fn(async()=>({rows:[{agent_id:"agent_agata",
      config_hash:digest(JSON.stringify(previous))}]}))}};
    const api:any={request:vi.fn(async()=>({...c,agent_id:"agent_agata"}))};
    await expect(new AgataProvider(api).configured(store,origin)).resolves.toBe("agent_agata");
    api.request.mockResolvedValue({...c,post_call_analysis_model:"gpt-5.6-terra"});
    await expect(new AgataProvider(api).configured(store,origin)).rejects.toMatchObject({code:"AGATA_AGENT_CONFIG_MISMATCH"});
    expect(store.pool.query).toHaveBeenCalledTimes(2);
  });
  it("creates v3 web calls with private ticket, no phone number or phone registration", async () => {
    const api: any = { request: vi.fn(async () => ({})) };
    await new AgataProvider(api).create("agent_agata", { id: "session", ticket: "private", seconds: 60 });
    expect(api.request).toHaveBeenCalledWith("/v3/create-web-call", expect.objectContaining({
      agent_id: "agent_agata", metadata: { talkhint_agata_session: "session" },
      retell_llm_dynamic_variables: { agata_ticket: "private" },
      agent_override: { agent: { max_call_duration_ms: 60000 } },
    }));
    expect(JSON.stringify(api.request.mock.calls)).not.toMatch(/register-phone|from_number|to_number/);
  });
  it("never updates an existing agent even when it is misconfigured", async () => {
    const config = agataConfiguration("https://example.com");
    const api: any = { listAgents: vi.fn(async () => [{ agent_id: "agent_agata", agent_name: config.agent_name }]),
      request: vi.fn(async () => ({ ...config, voice_id: "wrong", agent_id: "agent_agata" })) };
    await expect(new AgataProvider(api).setup({} as any, "https://example.com")).rejects.toThrow("AGATA_AGENT_CONFIG_MISMATCH");
    expect(api.request.mock.calls.every(([p]) => p.startsWith("/get-agent/"))).toBe(true);
  });
  it("checks conversation ownership before any Retell read or paid create", async () => {
    vi.stubEnv("CHAT_AGATA_DAILY_USD","5");
    const provider: any = { configured: vi.fn(), create: vi.fn() };
    const runtime = new AgataRuntime({} as any, { repo: { messages: vi.fn(async () => { throw Error("NOT_FOUND"); }) } } as any, provider);
    await expect(runtime.create("other","private-chat","https://example.com",
      {clientRequestId:"11111111-1111-4111-8111-111111111111",language:"ru"})).rejects.toThrow("NOT_FOUND");
    expect(provider.configured).not.toHaveBeenCalled(); expect(provider.create).not.toHaveBeenCalled();
  });
});
describe("Agata shares chat, languages, cards and interruption without telephone authority", () => {
  it("drains a pending chat admission before accepting a revised Retell turn, without CHAT_BUSY hangup", async () => {
    const f=fixture();
    let admitted:(value:any)=>void=()=>{};
    let busy=true;
    f.chat.send.mockImplementationOnce(()=>new Promise(resolve=>{admitted=resolve;}))
      .mockImplementationOnce(async()=>{
        if(busy)throw new ChatError("CHAT_BUSY",409);
        return {message:{id:"new-user"},reply:{id:"new-reply"}};
      });
    f.chat.cancelVoice.mockImplementation(async(_user,_conversation,reply)=>{
      if(reply==="pending-reply")busy=false;
      return {};
    });
    f.chat.repo.one.mockResolvedValue({id:"new-reply",text:"Final answer",status:"complete"});
    await f.bridge.event({interaction_type:"response_required",response_id:1,
      transcript:[{role:"user",content:"Hello."}]});
    await pause();
    expect(f.chat.send).toHaveBeenCalledTimes(1);
    const revised=f.bridge.event({interaction_type:"response_required",response_id:2,
      transcript:[{role:"user",content:"Hello. Can you hear me?"}]});
    await pause();
    admitted({message:{id:"pending-user"},reply:{id:"pending-reply"}});
    await revised; await pause();
    expect(f.events().some(e=>e.end_call===true)).toBe(false);
    expect(f.provider.stop).not.toHaveBeenCalled();
    expect(f.chat.cancelVoice).toHaveBeenCalledWith("owner","same-chat","pending-reply",true);
    expect(f.chat.send).toHaveBeenCalledTimes(2);
    expect(f.events()).toContainEqual({response_type:"response",response_id:2,
      content:"Final answer",content_complete:false});
    expect(f.events().some(e=>e.response_id===1&&e.content==="Final answer")).toBe(false);
    await f.bridge.finish("test_end");
  });
  it("cancels a late admission after Stop without forwarding its answer",async()=>{
    const f=fixture();
    let admitted:(value:any)=>void=()=>{};
    f.chat.send.mockImplementationOnce(()=>new Promise(resolve=>{admitted=resolve;}));
    await f.bridge.event({interaction_type:"response_required",response_id:1,
      transcript:[{role:"user",content:"Hello"}]});
    await pause();
    const stopped=f.bridge.finish("user_closed");
    await pause();
    admitted({message:{id:"late-user"},reply:{id:"late-reply"}});
    await stopped; await pause();
    expect(f.chat.cancelVoice).toHaveBeenCalledWith("owner","same-chat","late-reply",true);
    expect(f.events().some(e=>e.content)).toBe(false);
    expect(f.chat.send).toHaveBeenCalledTimes(1);
  });
  it("does not admit an obsolete turn whose ownership read finished after a revision",async()=>{
    const f=fixture();
    let release:(value:any)=>void=()=>{};
    const row={...f.row,evidence:f.state};
    f.store.own.mockResolvedValueOnce(row)
      .mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    f.chat.repo.one.mockResolvedValue({id:"reply",text:"Current answer",status:"complete"});
    await f.bridge.event({interaction_type:"response_required",response_id:1,
      transcript:[{role:"user",content:"Hello"}]});
    await f.bridge.event({interaction_type:"response_required",response_id:2,
      transcript:[{role:"user",content:"Hello again"}]});
    await pause(); release(row); await pause();
    expect(f.chat.send).toHaveBeenCalledTimes(1);
    expect(f.chat.send.mock.calls[0][2].text).toBe("Hello again");
    expect(f.events().some(e=>e.response_id===1&&e.content)).toBe(false);
    expect(f.provider.stop).not.toHaveBeenCalled();
    await f.bridge.finish("test_end");
  });
  it("drops a stale poll result after the user interrupts, without stale audio or card",async()=>{
    const f=fixture();
    let release:(value:any)=>void=()=>{};
    f.chat.repo.one.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    await f.bridge.event({interaction_type:"response_required",response_id:1,
      transcript:[{role:"user",content:"Hello"}]});
    await pause();
    await f.bridge.event({interaction_type:"update_only",turntaking:"user_turn",
      transcript:[{role:"user",content:"Hello. Wait"}]});
    release({id:"reply",text:"Stale card",status:"complete",action:f.action});
    await pause();
    expect(f.events().some(e=>e.content==="Stale card")).toBe(false);
    expect(f.state.card).toBeNull();
    expect(f.provider.stop).not.toHaveBeenCalled();
    await f.bridge.finish("test_end");
  });
  it.each(["ru","es","en"])("speaks a service notice for a failed model reply in %s without redial, retry or false approval", async language => {
    const f=fixture(language);
    f.chat.repo.one.mockResolvedValue({id:"reply",text:"",status:"failed",errorCode:"MODEL_RESPONSE_INCOMPLETE"});
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Hello"}]});
    await pause();
    expect(f.events()).toContainEqual({response_type:"response",response_id:1,
      content:voiceFailureNotice(language),content_complete:true});
    expect(f.state.lastResponseError).toEqual({code:"MODEL_RESPONSE_INCOMPLETE",responseId:1});
    expect(f.chat.send).toHaveBeenCalledTimes(1);
    expect(f.chat.confirmPlan).not.toHaveBeenCalled();
    expect(f.events().some(e=>e.end_call===true)).toBe(false);
    expect(f.provider.stop).not.toHaveBeenCalled();
    await f.bridge.finish("test_end");
  });
  it("allows the next explicit user turn after failure, never replays the failed event automatically", async () => {
    const f=fixture();
    f.chat.repo.one.mockResolvedValue({id:"reply",text:"Partial",status:"interrupted",errorCode:"MODEL_RESPONSE_INCOMPLETE"});
    const first={interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Hello"}]};
    await f.bridge.event(first); await pause();
    expect(f.events().some(e=>e.content==="Partial")).toBe(false);
    await f.bridge.event(first); await pause();
    expect(f.chat.send).toHaveBeenCalledTimes(1);
    f.chat.repo.one.mockResolvedValue({id:"reply",text:"Now complete",status:"complete"});
    await f.bridge.event({interaction_type:"response_required",response_id:2,transcript:[
      {role:"user",content:"Hello"},{role:"agent",content:voiceFailureNotice("ru")},{role:"user",content:"Again"}]});
    await pause();
    expect(f.chat.send).toHaveBeenCalledTimes(2);
    expect(f.state.lastResponseError).toBeNull();
    expect(f.events().some(e=>e.content==="Now complete")).toBe(true);
    await f.bridge.finish("test_end");
  });
  it("reports MODEL_UNAVAILABLE before a reply exists without creating a second request",async()=>{
    const f=fixture();
    f.chat.send.mockRejectedValue(new ChatError("MODEL_UNAVAILABLE",503));
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Hello"}]});
    await pause();
    expect(f.events().some(e=>e.content===voiceFailureNotice("ru"))).toBe(true);
    expect(f.chat.send).toHaveBeenCalledTimes(1);
    await f.bridge.finish("test_end");
  });
  it.each(["CHAT_BUSY","CHAT_RATE_LIMIT"])("does not hang up the entire conversation for recoverable admission %s",async code=>{
    const f=fixture();
    f.chat.send.mockRejectedValue(new ChatError(code,409));
    await f.bridge.event({interaction_type:"response_required",response_id:1,
      transcript:[{role:"user",content:"Hello"}]});
    await pause();
    expect(f.state.lastResponseError).toEqual({code,responseId:1});
    expect(f.events().some(e=>e.content===voiceFailureNotice("ru"))).toBe(true);
    expect(f.events().some(e=>e.end_call===true)).toBe(false);
    expect(f.provider.stop).not.toHaveBeenCalled();
    expect(f.chat.send).toHaveBeenCalledTimes(1);
    await f.bridge.finish("test_end");
  });
  it("does not send a late failure notice after the owner has closed the session",async()=>{
    const f=fixture();
    let release=()=>{};
    f.store.evidence.mockImplementation(async(_id,patch)=>{
      if(patch.lastResponseError)await new Promise<void>(resolve=>{release=resolve;});
      return Object.assign(f.state,patch);
    });
    f.chat.repo.one.mockResolvedValue({id:"reply",text:"",status:"failed",errorCode:"MODEL_RESPONSE_INCOMPLETE"});
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Hello"}]});
    await pause();
    await f.bridge.finish("user_closed");
    release(); await pause();
    expect(f.events().some(e=>e.content===voiceFailureNotice("ru"))).toBe(false);
  });
  it("stops the voice transport on budget denial, clears approval and makes no extra chat request",async()=>{
    const f=fixture();
    f.chat.repo.one.mockResolvedValue({id:"reply",text:"Лимит. Продолжайте текстом.",status:"failed",errorCode:"AGATA_DAILY_BUDGET_REACHED"});
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Продолжим"}]});
    await pause();
    expect(f.store.modelMeter).toHaveBeenCalledWith("owner","same-chat","session");
    expect(f.state.budgetExceeded).toBe(true);expect(f.state.approvalReady).toBe(false);
    expect(f.provider.stop).toHaveBeenCalledTimes(1);
    expect(f.events().some(e=>e.end_call===true)).toBe(true);
    expect(f.events().some(e=>e.content==="Лимит. Продолжайте текстом.")).toBe(false);
    await f.bridge.event({interaction_type:"response_required",response_id:2,transcript:[{role:"user",content:"Алло"}]});
    expect(f.chat.send).toHaveBeenCalledTimes(1);
  });
  it.each(["ru","es","en"])("passes %s turns to the same conversation and existing voice provider, not STT/TTS", async language => {
    const f = fixture(language);
    const text = {ru:"Здравствуйте",es:"Hola",en:"Hello"}[language]!;
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:text}]});
    await pause();
    expect(f.chat.send).toHaveBeenCalledWith("owner","same-chat",
      expect.objectContaining({text,mode:"voice",language,attachmentIds:[]}),false,true,expect.objectContaining({reserve:expect.any(Function),settle:expect.any(Function)}),true);
    expect(f.events().some(e=>e.content===f.readback)).toBe(true);
    expect(f.state.card).toEqual({messageId:"reply",planHash:f.action.planHash});
    expect(f.state.approvalReady).toBe(false);
    expect(f.chat.confirmPlan).not.toHaveBeenCalled();
    await f.bridge.finish("test_end");
  });
  it.each(["Узнать о студии 700 в 1818 Park","Купить шину 295/75R22.5 на ведущую ось"])("delivers the existing %s plan card without changing its goal", async goal => {
    const f=fixture("ru",goal);
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:goal}]});
    await pause(); expect(f.readback).toContain(goal); expect(f.state.card.planHash).toBe(f.action.planHash);
    expect(f.chat.confirmPlan).not.toHaveBeenCalled(); await f.bridge.finish("test_end");
  });
  it("does not treat generated readback as spoken, or yes before playback as approval", () => {
    expect(readbackSpoken([],0,"Катя позвонит")).toBe(false);
    expect(approvalFromTranscript([{role:"user",content:"Да"}],0,"Катя позвонит")).toBe(false);
    expect(approvalFromTranscript([{role:"agent",content:"Катя позвонит."},{role:"user",content:"Да"}],0,"Катя позвонит")).toBe(true);
  });
  it("never stitches two partial readings around a user interruption", () => {
    const turns = [{role:"agent" as const, content:"Full"}, {role:"user" as const, content:"Wait"},
      {role:"agent" as const,content:"card."}, {role:"user" as const,content:"Yes"}];
    expect(readbackSpoken(turns,0,"Full card.")).toBe(false);
    expect(approvalFromTranscript(turns,0,"Full card.")).toBe(false);
    expect(approvalFromTranscript([{role:"agent",content:"Full card."},{role:"user",content:"Change city"},
      {role:"user",content:"Yes"}],0,"Full card.")).toBe(false);
  });
  it("rejects yes overlapping the final audible word even if the whole text is present", () => {
    const turns = [{role:"agent" as const,content:"Full card.",words:[{word:"card",start:1,end:2}]},
      {role:"user" as const,content:"Yes",words:[{word:"Yes",start:1.5,end:2.5}]}];
    expect(readbackSpoken(turns,0,"Full card.")).toBe(false);
    expect(approvalFromTranscript(turns,0,"Full card.")).toBe(false);
    turns[1].words[0].start = 2;
    expect(approvalFromTranscript(turns,0,"Full card.")).toBe(true);
  });
  it("invalidates a fully read card as soon as a correction arrives, before a new model response", async () => {
    const f = fixture();
    const first = {role:"user",content:"Подготовь"};
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[first]});
    await pause();
    const read = [first,{role:"agent",content:f.readback}];
    await f.bridge.event({interaction_type:"update_only",turntaking:"user_turn",transcript:read});
    expect(f.state.readbackComplete).toBe(true);
    await f.bridge.event({interaction_type:"update_only",transcript:[...read,{role:"user",content:"Другой город"}]});
    expect(f.state.readbackComplete).toBe(false);
    expect(f.state.approvalReady).toBe(false);
    await f.bridge.finish("test_end");
  });
  it("arms explicit yes only after complete readback for the opted-in card stage", async () => {
    const f=fixture();
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Подготовь"}]});
    await pause();
    await f.bridge.event({interaction_type:"response_required",response_id:2,
      transcript:[{role:"user",content:"Подготовь"},{role:"agent",content:f.readback},{role:"user",content:"Да"}]});
    expect(f.state.approvalReady).toBe(true); expect(f.state.readbackComplete).toBe(true);
    expect(f.state.approvalText).toBe("Да"); expect(f.chat.send).toHaveBeenCalledTimes(1);
    expect(f.chat.confirmPlan).not.toHaveBeenCalled(); await f.bridge.finish("test_end");
  });
  it("keeps spoken yes neutral for installed minimal-Orb clients, even after full readback", async () => {
    const f = fixture();
    delete (f.row.evidence as any).cardConfirmationVersion;
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Подготовь"}]});
    await pause();
    await f.bridge.event({interaction_type:"response_required",response_id:2,transcript:[
      {role:"user",content:"Подготовь"},{role:"agent",content:f.readback},{role:"user",content:"Да"}]});
    await pause();
    expect(f.state.approvalReady).toBe(false); expect(f.chat.send).toHaveBeenCalledTimes(2);
    expect(f.chat.send.mock.calls[1][2]).toEqual(expect.objectContaining({text:"Да",mode:"voice"}));
    expect(f.chat.send.mock.calls[1][6]).toBe(false);
    expect(f.chat.confirmPlan).not.toHaveBeenCalled();
    await f.bridge.finish("test_end");
  });
  it("an interrupted card cannot be approved even if a later transcript happens to contain its full text", async () => {
    const f=fixture();
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Подготовь"}]});
    await pause();
    await f.bridge.event({interaction_type:"update_only",turntaking:"user_turn",
      transcript:[{role:"user",content:"Подготовь"},{role:"agent",content:"Катя позвонит"}]});
    await f.bridge.event({interaction_type:"response_required",response_id:2,
      transcript:[{role:"user",content:"Подготовь"},{role:"agent",content:f.readback},{role:"user",content:"Да"}]});
    await pause(); expect(f.state.approvalReady).toBe(false);
    expect(f.chat.confirmPlan).not.toHaveBeenCalled(); await f.bridge.finish("test_end");
  });
  it("does not supersede a completed card when Retell keeps the same user-turn count for yes", async () => {
    const f = fixture();
    await f.bridge.event({ interaction_type: "response_required", response_id: 1,
      transcript: [{ role: "user", content: "Подготовь" }] });
    await pause();
    await f.bridge.event({ interaction_type: "response_required", response_id: 2,
      transcript: [{ role: "user", content: "Да" }] });
    await pause();
    expect(f.chat.repo.supersedeAgataTurn).not.toHaveBeenCalled();
    expect(f.chat.send).toHaveBeenCalledTimes(2);
    expect(f.state.approvalReady).toBe(false);
    expect(f.chat.confirmPlan).not.toHaveBeenCalled();
    await f.bridge.finish("test_end");
  });
  it("a repeated event or reconnect transcript never generates twice", async () => {
    const f=fixture(), event={interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Hello"}]};
    await f.bridge.event(event); await pause();
    await f.bridge.event(event); await f.bridge.event({...event,response_id:2}); await pause();
    expect(f.chat.send).toHaveBeenCalledTimes(1); await f.bridge.finish("test_end");
  });
  it("supersedes an early partial user turn instead of leaving duplicate Hola/continued phrase in chat", async()=>{
    const f=fixture("es");
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Hola."}]});
    await pause();
    await f.bridge.event({interaction_type:"update_only",turntaking:"user_turn",transcript:[{role:"user",content:"Hola. ¿Cómo está?"}]});
    await f.bridge.event({interaction_type:"response_required",response_id:2,transcript:[{role:"user",content:"Hola. ¿Cómo está?"}]});
    await pause();
    expect(f.chat.repo.supersedeAgataTurn).toHaveBeenCalledWith("owner","same-chat","user-message","reply");
    expect(f.chat.send).toHaveBeenLastCalledWith("owner","same-chat",
      expect.objectContaining({text:"Hola. ¿Cómo está?"}),false,true,expect.objectContaining({reserve:expect.any(Function)}),true);
    await f.bridge.finish("test_end");
  });
  it("does not supersede a previous real turn after the agent has spoken and a NEW user turn arrives",async()=>{
    const f=fixture("es");
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Hola."}]});
    await pause();
    await f.bridge.event({interaction_type:"response_required",response_id:2,transcript:[
      {role:"user",content:"Hola."},{role:"agent",content:"Hola."},{role:"user",content:"Otro tema"}]});
    await pause();expect(f.chat.repo.supersedeAgataTurn).not.toHaveBeenCalled();await f.bridge.finish("test_end");
  });
  it("ignores silence reminders and keepalives for activity; stops after 30 seconds without paid model calls", async () => {
    vi.useFakeTimers();
    const f=fixture();
    await f.bridge.event({interaction_type:"reminder_required",response_id:1,transcript:[]});
    await f.bridge.event({interaction_type:"ping_pong",timestamp:123});
    await vi.advanceTimersByTimeAsync(30000);
    expect(f.provider.stop).toHaveBeenCalledWith("call_agata"); expect(f.chat.send).not.toHaveBeenCalled();
    expect(f.events().some(e=>e.end_call===true)).toBe(true);
  });
  it("does not generate while web call is registered but native microphone has not joined", async () => {
    const f=fixture(); f.state.joined=false;
    await f.bridge.event({interaction_type:"response_required",response_id:1,transcript:[{role:"user",content:"Hello"}]});
    await pause(); expect(f.chat.send).not.toHaveBeenCalled(); await f.bridge.finish("test_end");
  });
  it("retains reservation on stop/readback failure instead of reporting free usage", async () => {
    const f=fixture(); f.provider.stop.mockRejectedValue(Error("network"));
    await f.bridge.finish("silence_30s");
    expect(f.store.unknown).toHaveBeenCalledWith("session","silence_30s");
    expect(f.store.settle).not.toHaveBeenCalled();
  });
  it("enforces the Retell readback gate BEFORE the existing plan backend", async () => {
    const repo:any={confirmPlan:vi.fn()};
    const service=new ChatService(repo,{} as any,{} as any);
    service.agata={store:{voiceApproval:vi.fn(async()=>{throw Error("AGATA_READBACK_NOT_CONFIRMED");})}} as any;
    await expect(service.confirmPlan("owner","same","reply","hash","да")).rejects.toThrow("AGATA_READBACK_NOT_CONFIRMED");
    expect(repo.confirmPlan).not.toHaveBeenCalled();
  });
});
