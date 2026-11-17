import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { quoteModelRound,meteredUsageMicro,validRoundQuote,type ChatRoundMeter } from "../roundMeter";
const api=vi.hoisted(()=>({create:vi.fn(),order:[] as string[]}));
vi.mock("openai",()=>({default:class{responses={create:api.create};}}));
import { ResponsesChatProvider } from "../provider";

const receipt={input_tokens:100,output_tokens:10,total_tokens:110};
function meter():ChatRoundMeter {
  return {reserve:vi.fn(async()=>{api.order.push("reserve");return "request-reservation";}),
    settle:vi.fn(async()=>{api.order.push("settle");})};
}
function stream(events:any[]){
  api.create.mockImplementationOnce(()=>{api.order.push("api");return{withResponse:async()=>({request_id:"req_mock",
    data:(async function*(){yield* events;})()})};});
}
async function consume(m:ChatRoundMeter|undefined,places:any={available:()=>false}){
  const output=[];
  for await(const e of new ResponsesChatProvider(places).generate([],[],new AbortController().signal,
    undefined,undefined,true,undefined,m))output.push(e);
  return output;
}
beforeEach(()=>{vi.stubEnv("OPENAI_API_KEY","mock-not-a-real-key");api.create.mockReset();api.order.length=0;});
afterEach(()=>vi.unstubAllEnvs());
describe("Agata model round admission, no paid calls",()=>{
  it("rejects unknown tariffs, large input, media and forged cheap quotes before admission",()=>{
    const body={model:"gpt-6-sol",max_output_tokens:6000,input:[]};
    const q=quoteModelRound(body);
    expect(validRoundQuote(q)).toBe(true);expect(q.reserveMicro).toBeGreaterThan(60000);
    expect(validRoundQuote({...q,reserveMicro:1})).toBe(false);
    expect(()=>quoteModelRound({...body,model:"unpriced"})).toThrow("AGATA_UNPRICED_MODEL");
    expect(()=>quoteModelRound({...body,input:[{content:"Ж".repeat(70000)}]})).toThrow("AGATA_MODEL_CONTEXT_TOO_LARGE");
    expect(()=>quoteModelRound({...body,input:[{content:[{type:"input_image"}]}]})).toThrow("AGATA_METER_MEDIA_UNSUPPORTED");
    expect(meteredUsageMicro(undefined)).toBeNull();expect(meteredUsageMicro({input_tokens:-1,output_tokens:0})).toBeNull();
    expect(meteredUsageMicro(receipt)).toBe(350);
  });
  it("does not contact the API when the common budget refuses a request",async()=>{
    const m=meter();vi.mocked(m.reserve).mockRejectedValue(new Error("AGATA_DAILY_BUDGET_REACHED"));
    await expect(consume(m)).rejects.toThrow("AGATA_DAILY_BUDGET_REACHED");
    expect(api.create).not.toHaveBeenCalled();expect(m.settle).not.toHaveBeenCalled();
  });
  it("reserves before API and persists completion even when the consumer immediately closes",async()=>{
    const m=meter();stream([{type:"response.output_text.delta",delta:"Hi"},
      {type:"response.completed",response:{usage:receipt}}]);
    for await(const event of new ResponsesChatProvider({available:()=>false} as any).generate([],[],
      new AbortController().signal,undefined,undefined,true,undefined,m))if(event.complete)break;
    expect(api.order).toEqual(["reserve","api","settle"]);
    expect(api.create.mock.calls[0][0]).toMatchObject({model:"gpt-6-sol",service_tier:"default"});
    expect(m.settle).toHaveBeenCalledWith("request-reservation",{usage:receipt,requestId:"req_mock",responseState:"response.completed"});
  });
  it("retains the reservation if the stream is interrupted before any usage",async()=>{
    const m=meter();stream([]);
    // Close on request ID, before the response stream has delivered its first event.
    for await(const event of new ResponsesChatProvider({available:()=>false} as any).generate([],[],
      new AbortController().signal,undefined,undefined,true,undefined,m))if(event.requestId)break;
    expect(m.settle).toHaveBeenCalledWith("request-reservation",{requestId:"req_mock"});
  });
  it("accounts for an incomplete response with available usage, without retrying",async()=>{
    const m=meter();stream([{type:"response.incomplete",response:{usage:receipt}}]);
    await expect(consume(m)).rejects.toThrow("MODEL_RESPONSE_INCOMPLETE");
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(m.settle).toHaveBeenCalledWith("request-reservation",{usage:receipt,requestId:"req_mock",
      responseState:"response.incomplete",failure:{kind:"response.incomplete"}});
  });
  it("each search/tool round requires another admission and receipt",async()=>{
    const m=meter(),search=vi.fn(async()=>({places:[]}));
    stream([{type:"response.output_item.done",item:{type:"function_call",name:"search_places",call_id:"tool_mock",
      arguments:JSON.stringify({query:"tire shop",city:"Dallas"})}},
      {type:"response.completed",response:{usage:receipt,output:[]}}]);
    stream([{type:"response.output_text.delta",delta:"No verified options."},
      {type:"response.completed",response:{usage:receipt}}]);
    await consume(m,{available:()=>true,search});
    expect(api.order).toEqual(["reserve","api","settle","reserve","api","settle"]);
    expect(m.reserve).toHaveBeenCalledTimes(2);expect(m.settle).toHaveBeenCalledTimes(2);
  });
  it("a denied second round makes no second API request",async()=>{
    const m=meter();vi.mocked(m.reserve).mockResolvedValueOnce("first").mockRejectedValueOnce(new Error("AGATA_DAILY_BUDGET_REACHED"));
    stream([{type:"response.output_item.done",item:{type:"function_call",name:"search_places",call_id:"tool_mock",
      arguments:'{"query":"tire shop","city":"Dallas"}'}},
      {type:"response.completed",response:{usage:receipt,output:[]}}]);
    await expect(consume(m,{available:()=>true,search:async()=>({places:[]})})).rejects.toThrow("AGATA_DAILY_BUDGET_REACHED");
    expect(api.create).toHaveBeenCalledTimes(1);expect(m.settle).toHaveBeenCalledTimes(1);
  });
  it("network failure after admission keeps an unknown receipt and never retries",async()=>{
    const m=meter();api.create.mockImplementation(()=>({withResponse:async()=>{throw Error("network failure");}}));
    await expect(consume(m)).rejects.toMatchObject({code:"MODEL_REQUEST_FAILED",failure:{kind:"request_error"}});
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(m.settle).toHaveBeenCalledWith("request-reservation",{responseState:"request_error",failure:{kind:"request_error"}});
  });
  it("normal text/legacy consumers do not receive the new meter or budget gate",async()=>{
    stream([{type:"response.output_text.delta",delta:"Text works"},{type:"response.completed",response:{usage:receipt}}]);
    expect((await consume(undefined)).some(e=>e.text==="Text works")).toBe(true);
    expect(api.order).toEqual(["api"]);
    expect(api.create.mock.calls[0][0]).not.toHaveProperty("service_tier");
  });
});
