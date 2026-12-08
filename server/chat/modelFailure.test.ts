import { afterEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class {
  responses = { create: api.create };
} }));
import { ResponsesChatProvider } from "./provider";
import { ChatModelResponseError, modelFailure, safeModelFailure, voiceFailureNotice } from "./modelFailure";
import { AgataStore } from "./agata/store";

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
const history: any = [{ role: "user", text: "Hello", status: "complete" }];
async function run(events: any[], meter?: any) {
  vi.stubEnv("OPENAI_API_KEY", "unit-fixture");
  api.create.mockReturnValue({ withResponse: async () => ({
    request_id: "req_fixture",
    data: (async function* () { for (const e of events) yield e; })(),
  }) });
  for await (const _ of new ResponsesChatProvider({ available: () => false } as any)
    .generate(history, [], new AbortController().signal, undefined, undefined, true, undefined, meter)) {}
}
describe("safe model failure evidence without network or retry", () => {
  it.each([
    [{type:"response.incomplete",response:{incomplete_details:{reason:"max_output_tokens"}}},
      {kind:"response.incomplete",reason:"max_output_tokens"}],
    [{type:"response.failed",response:{error:{code:"server_error",message:"PRIVATE_BODY"}}},
      {kind:"response.failed",providerCode:"server_error"}],
    [{type:"error",code:"rate_limit_exceeded",message:"PRIVATE_BODY"},
      {kind:"error",providerCode:"rate_limit_exceeded"}],
  ])("retains terminal state/reason even WITHOUT usage: %j", async (event, failure) => {
    const meter = {reserve:vi.fn(async()=>"reservation"),settle:vi.fn(async()=>{})};
    await expect(run([event],meter)).rejects.toMatchObject({code:"MODEL_RESPONSE_INCOMPLETE",failure});
    expect(meter.settle).toHaveBeenCalledWith("reservation",expect.objectContaining({
      requestId:"req_fixture",responseState:event.type,failure,
    }));
    expect(meter.settle.mock.calls[0][1].usage).toBeUndefined();
    expect(JSON.stringify(meter.settle.mock.calls)).not.toContain("PRIVATE_BODY");
    expect(api.create).toHaveBeenCalledTimes(1);
  });
  it("distinguishes EOF without a terminal event from empty completed output", async () => {
    await expect(run([])).rejects.toMatchObject({failure:{kind:"stream_eof"}});
    await expect(run([{type:"response.completed",response:{}}]))
      .rejects.toMatchObject({failure:{kind:"completed_without_text"}});
  });
  it("treats whitespace-only completion as missing output, not a successful answer", async () => {
    await expect(run([{type:"response.output_text.delta",delta:"  \n"},
      {type:"response.completed",response:{}}])).rejects.toMatchObject({failure:{kind:"completed_without_text"}});
  });
  it("retains HTTP status/code but not body, messages, arbitrary labels or headers", async () => {
    vi.stubEnv("OPENAI_API_KEY", "unit-fixture");
    api.create.mockReturnValue({withResponse:async()=>{throw Object.assign(Error("PRIVATE_TEXT"),{
      status:429,code:"rate_limit_exceeded",request_id:"req_fixture",headers:{"PRIVATE_KEY":"PRIVATE_SECRET"},
      error:{message:"PRIVATE_AUDIO"},
    });}});
    const meter = {reserve:vi.fn(async()=>"reservation"),settle:vi.fn(async()=>{})};
    const consume = async () => {
      for await (const _ of new ResponsesChatProvider({available:()=>false} as any)
        .generate(history,[],new AbortController().signal,undefined,undefined,true,undefined,meter)) {}
    };
    await expect(consume()).rejects.toMatchObject({code:"MODEL_REQUEST_FAILED",
      request_id:"req_fixture",failure:{kind:"request_error",providerCode:"rate_limit_exceeded",httpStatus:429}});
    expect(JSON.stringify(meter.settle.mock.calls)).not.toContain("PRIVATE");
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(modelFailure("error",{code:"PRIVATE_TEXT",response:{incomplete_details:{reason:"PRIVATE_TEXT"}}}))
      .toEqual({kind:"error",providerCode:"other",reason:"other"});
  });
  it("does not replace deliberate interruption with a provider error or request again", async () => {
    vi.stubEnv("OPENAI_API_KEY", "unit-fixture");
    const controller = new AbortController(), cancelled = Error("cancelled");
    api.create.mockReturnValue({withResponse:async()=>{controller.abort();throw cancelled;}});
    const consume = async () => {
      for await (const _ of new ResponsesChatProvider({available:()=>false} as any)
        .generate(history,[],controller.signal)) {}
    };
    await expect(consume()).rejects.toBe(cancelled);
    expect(api.create).toHaveBeenCalledTimes(1);
  });
  it("preserves legacy error codes and localized service-notice semantics", () => {
    expect(new ChatModelResponseError({kind:"stream_eof"}).code).toBe("MODEL_RESPONSE_INCOMPLETE");
    for (const language of ["en","ru","es"])
      expect(voiceFailureNotice(language)).not.toMatch(/plan accepted|поручение принято|hello|привет/i);
  });
  it("filters extra fields and unsafe labels again at the persistence boundary", () => {
    const raw={kind:"error",providerCode:"PRIVATE_CODE",reason:"PRIVATE_REASON",httpStatus:429,
      message:"PRIVATE_TEXT",headers:{"Authorization":"PRIVATE_KEY"}};
    expect(safeModelFailure(raw)).toEqual({kind:"error",providerCode:"other",reason:"other",httpStatus:429});
    expect(safeModelFailure({...raw,kind:"PRIVATE_TEXT"})).toBeUndefined();
    expect(JSON.stringify(new ChatModelResponseError(raw as any).failure)).not.toContain("PRIVATE");
    expect(new ChatModelResponseError({kind:"error"},"PRIVATE_TEXT\nPRIVATE_TOKEN").request_id).toBeUndefined();
  });
  it("persists safe failure metadata with an explicit estimate for unreported usage", async () => {
    const row={id:"session",conversation_id:"chat",reserve_micro_usd:40000,evidence:{
      retellReserveMicroUsd:10000,modelRounds:{reservation:{state:"held",committedMicro:30000,reserveMicro:30000}},
    }};
    let saved:any;
    const db={query:vi.fn(async(sql:string,args:any[])=>{
      if(sql.startsWith("SELECT *"))return {rows:[row]};
      if(sql.startsWith("UPDATE chat_agata_sessions"))saved={reserve:args[1],evidence:JSON.parse(args[2])};
      return {rows:[]};
    })};
    const store=new AgataStore({} as any);
    const transaction=vi.spyOn(store as any,"transaction").mockImplementation(async(fn:any)=>fn(db));
    try {
      await store.modelMeter("owner","chat","session").settle("reservation",{
        requestId:"req_fixture",responseState:"response.failed",
        failure:{kind:"response.failed",providerCode:"server_error",message:"PRIVATE_BODY"} as any,
      });
      expect(saved.reserve).toBe(15120);
      expect(saved.evidence.modelRounds.reservation).toMatchObject({
        state:"usage_unavailable",committedMicro:5120,responseState:"response.failed",
        requestId:"req_fixture",failure:{kind:"response.failed",providerCode:"server_error"},
      });
      expect(JSON.stringify(saved)).not.toContain("PRIVATE_BODY");
    } finally { transaction.mockRestore(); }
  });
  it("preserves safe OpenAI 400 code and snake_case param without leaking arbitrary text", () => {
    const err = Object.assign(new Error("Missing required parameter: 'input'"), {
      status: 400, code: "missing_required_parameter", param: "input", request_id: "req_400_test",
    });
    expect(modelFailure("request_error", err)).toMatchObject({
      kind: "request_error", httpStatus: 400, providerCode: "missing_required_parameter", param: "input",
    });
    const unsafe = Object.assign(new Error("bad"), {
      status: 400, code: "missing_required_parameter", param: "PRIVATE_SECRET_VALUE",
    });
    expect(modelFailure("request_error", unsafe).param).toBeUndefined();
  });
});
