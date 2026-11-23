import { describe, it, expect, vi } from "vitest";
import { ProductCycle, denverClock, eveningDue } from "./productCycle";
import { productSnapshot, productAnswerFailures } from "./productSnapshot";
import { bindProductPublication, registerProductPlan, emptyProduct } from "./productPlan";
import { exportProductBootstrap, importProductBootstrap } from "./productBootstrap";
import { configuredProduct, fixtureAt as at, fixtureSources, fixtureAnswer, fixturePlan } from "./productCycle.fixtures";
import { CrewProviderError, AnthropicCrewProvider } from "./anthropic";
import { productHash as digest } from "./productHash";

function transport(accepted = true) {
  return { listModels: vi.fn(async () => []), message: vi.fn(async (model: string, raw: string) => {
    const p = JSON.parse(raw), c = p.card;
    const output = p.snapshot ? fixtureAnswer(p.snapshot) : p.role === "Мария Соболь" ?
      { version: 2, criteriaHash: c.criteriaHash, hypothesis: c.change.hypothesis, assignedDepartments: c.departments, note: "Передаю только затронутым отделам" } :
      { version: 2, criteriaHash: c.criteriaHash, department: "secretary", accepted, reason: accepted ? "Проверки приняты" : "Нет входных фактов" };
    return { model, text: JSON.stringify(output), http: { httpStatus: 200, requestId: `req_fixture${model}` },
      usage: { input_tokens: 10, output_tokens: 20 }, stopReason: "end_turn" };
  }) };
}
async function acceptedFixture() {
  const { m, card } = configuredProduct(), provider = transport();
  const cycle = new ProductCycle({ environment: "production", owner: "owner", store: m, provider, now: () => new Date(at) });
  await cycle.tick(); await cycle.tick(); return { m, card: m.state.deploymentCycle!.product!.cards[card.key], provider, cycle };
}
const buildFor = (c: any) => ({ commit: "a".repeat(40), sourceHash: "b".repeat(64), builtAt: at,
  deployment: { ...c.change, planRef: { planId: c.planId, version: c.version, criteriaHash: c.criteriaHash } } });
describe("682 free acceptance a–f", () => {
  it("a: actual two transport handoffs, same card and criteria across Publish and report", async () => {
    const { m, card, provider } = await acceptedFixture(), p = m.state.deploymentCycle!.product!;
    expect(card.phase).toBe("accepted"); expect(provider.message).toHaveBeenCalledTimes(2);
    expect(JSON.parse(provider.message.mock.calls[0][1]).card.change.checks.pasha).toBeUndefined();
    expect(JSON.parse(provider.message.mock.calls[1][1]).card.change.checks.pasha).toBeUndefined();
    const hash = card.criteriaHash; bindProductPublication(p, buildFor(card), at);
    p.sources = fixtureSources();
    p.sources.reports.push({ id: "r1", cardKey: card.key, department: "secretary", at, releaseId: card.publications[0].id,
      source: "/api/admin/call-lab/reports/r1", qaSource: "/api/admin/call-lab/reports/r1#qa", qaAccepted: true, retrospective: false,
      facts: [{ criterionId: "speech-length", status: "подтверждено", text: "До 8 слов", sourceRefs: ["r1","audit:r1"],
        measuredMaxWords: 8, claimedMaxWords: 8 }] });
    p.sources.books[0].text = JSON.stringify({ proposedLessons: [{ kind: "plan_fact", releaseId: card.publications[0].id,
      sourceRefs: ["r1",`report-hash:${digest(p.sources.reports[0])}`] }] });
    const s = productSnapshot(p, at);
    expect(card.criteriaHash).toBe(hash); expect(s.criteria[0].status).toBe("подтверждено");
    expect(s.cards[0].key).toBe(card.key); expect(s.cards[0].phase).toBe("released");
  });
  it("b/c: accepted=false stops the card, one reason draft, no Pasha or downstream effects", async () => {
    const { m, card } = configuredProduct(), provider = transport(false), persistProduct = vi.fn();
    const c = new ProductCycle({ environment: "production", store: m, provider, persistProduct, now: () => new Date(at) });
    for (let i=0;i<5;i++) await c.tick();
    const p = m.state.deploymentCycle!.product!;
    expect(p.cards[card.key].phase).toBe("rejected"); expect(p.notices).toHaveLength(1);
    expect(p.notices[0].body).toContain("Нет входных фактов"); expect(provider.message).toHaveBeenCalledTimes(2);
    expect(provider.message.mock.calls.some(c => c[0] === "product-manager-specialist")).toBe(false);
    expect(persistProduct).not.toHaveBeenCalled();
  });
  it("d: repeated registration, publication, process restart and evening do not repeat a paid request or mail", async () => {
    const { m, card, provider } = await acceptedFixture(), p = m.state.deploymentCycle!.product!;
    expect(registerProductPlan(p, fixturePlan(), at, "repeat").key).toBe(card.key);
    bindProductPublication(p, buildFor(card), at); bindProductPublication(p, buildFor(card), at);
    expect(card.publications).toHaveLength(1);
    const evening = "2026-11-24T03:00:00.000Z", deliverProduct = vi.fn(async () => "mail-proof");
    const collectSources = async () => ({ ...fixtureSources(), at: evening });
    m.state.deploymentCycle!.product!.permissions.mail = true;
    for (let i=0;i<3;i++) await new ProductCycle({ environment: "production", store: m, provider, deliverProduct,
      collectSources, now: () => new Date(evening) }).tick();
    expect(provider.message).toHaveBeenCalledTimes(3); expect(deliverProduct).toHaveBeenCalledTimes(1);
    expect(m.state.deploymentCycle!.product!.notices).toHaveLength(1);
    expect(m.state.deploymentCycle!.product!.cards[card.key].phase).toBe("released");
  });
  it("d: concurrent processes claim a manager request and mail only once", async () => {
    const { m } = configuredProduct(), provider = transport();
    const o = { environment: "production", store: m, provider, now: () => new Date(at) };
    await Promise.all([new ProductCycle(o).tick(),new ProductCycle(o).tick()]);
    await Promise.all([new ProductCycle(o).tick(),new ProductCycle(o).tick()]);
    expect(provider.message).toHaveBeenCalledTimes(2);
  });
  it("e: synthetic 8/14 stays open with a question to the head, never confirmed", async () => {
    const { m, card } = await acceptedFixture(), p = m.state.deploymentCycle!.product!;
    bindProductPublication(p, buildFor(card), at); p.sources = fixtureSources();
    p.sources.reports = [{ id:"synthetic-r",cardKey:card.key,department:"secretary",at,releaseId:card.publications[0].id,
      source:"/api/admin/call-lab/reports/synthetic-r",qaSource:"qa:synthetic",qaAccepted:true,retrospective:false,
      facts:[{criterionId:"speech-length",status:"подтверждено",text:"Сева: до 8 слов",sourceRefs:["synthetic-r","audit:synthetic-r"],
        claimedMaxWords:8,measuredMaxWords:14,quote:"Synthetic fourteen-word fixture, not the actual McDonald's call"}] }];
    const s = productSnapshot(p, at);
    expect(s.discrepancies[0]).toMatchObject({ claimed:8, measured:14, department:"secretary" });
    expect(s.discrepancies[0].question).toContain("источниками"); expect(s.criteria[0].status).toBe("не проверено");
    expect(productAnswerFailures(fixtureAnswer(s),s)).toEqual([]);
  });
  it("f: owner/Replit/Claude questions receive current substantive answers, not an event list", async () => {
    const { m, provider,card } = await acceptedFixture(),sources=fixtureSources();
    sources.reports=[{id:"synthetic-direct",cardKey:card.key,department:"secretary",at,releaseId:"synthetic-not-published",
      source:"/api/admin/call-lab/reports/synthetic-direct",qaSource:"qa:synthetic",qaAccepted:true,retrospective:false,
      facts:[{criterionId:"speech-length",status:"подтверждено",text:"До 8 слов",sourceRefs:["synthetic-direct"],
        claimedMaxWords:8,measuredMaxWords:14,quote:"Synthetic, not actual McDonald's"}]}];
    const c = new ProductCycle({ environment:"production",store:m,provider, collectSources:async()=>sources,now:()=>new Date(at) });
    const questions = ["Мария, что у нас с продуктом?","Какой стандарт Секретаря сейчас действует?","На чём основан вывод по 8 словам?"];
    for (const [i,caller] of ["owner","replit","claude"].entries()) {
      const r=await c.ask(caller as any,questions[i],`fixture-${i}`); expect(r.status).toBe("done");
      expect(r.output.ownerAnswer).toContain("Завтра"); expect(r.output.standardAnswer).toContain("Гипотеза");
      expect(r.output.evidenceAnswer).toContain("расхождение");expect(r.output.evidenceAnswer).toContain("14");
    }
    await c.ask("owner",questions[0],"fixture-0"); expect(provider.message).toHaveBeenCalledTimes(5);
  });
  it.each(["invented_source","competitor","cost","standard","events","stale"] as const)("f negative: rejects %s", async kind => {
    const { m }=await acceptedFixture(), p=m.state.deploymentCycle!.product!;p.sources=fixtureSources();
    const s=productSnapshot(p,at),o=fixtureAnswer(s);
    if(kind==="invented_source")o.sourceIds.push("never-provided");
    if(kind==="competitor")o.competitors="Мы лучше всех";
    if(kind==="cost")o.costs="$3";
    if(kind==="standard")o.currentSecretaryStandard=o.hypothesis;
    if(kind==="events")o.ownerAnswer="Событие регистрации, событие ответа, событие публикации, событие очередной проверки.".repeat(2);
    if(kind==="stale")o.snapshotHash="old-snapshot";
    expect(productAnswerFailures(o,s).length).toBeGreaterThan(0);
  });
});
describe("money, authorisation, source freshness and bootstrap", () => {
  it("holds unknown spend and never retries, including HTTP status and sanitised error body",async()=>{
    const {m}=configuredProduct(),provider=transport();provider.message.mockRejectedValue(new CrewProviderError("http_rejected",
      {httpStatus:400,requestId:"req_failure"},"invalid native grammar"));
    const c=new ProductCycle({environment:"production",store:m,provider,now:()=>new Date(at)});
    await c.tick();await c.tick();const r=Object.values(m.state.deploymentCycle!.product!.requests)[0];
    expect(r).toMatchObject({status:"unknown",http:{httpStatus:400},errorText:"invalid native grammar"});
    expect(m.state.budget[at.slice(0,10)].reserved).toBeGreaterThan(0);expect(provider.message).toHaveBeenCalledTimes(1);
  });
  it("settles known invalid output once; model mismatch retains hold",async()=>{
    for(const wrongModel of [false,true]){
      const {m}=configuredProduct(),provider=transport();provider.message.mockResolvedValue({model:wrongModel?"other":"claude-opus-5-5",
        text:"{}",usage:{input_tokens:10,output_tokens:20},http:{httpStatus:200,requestId:"req_bad"},stopReason:"end_turn"});
      const c=new ProductCycle({environment:"production",store:m,provider,now:()=>new Date(at)});await c.tick();await c.tick();
      const r=Object.values(m.state.deploymentCycle!.product!.requests)[0];expect(r.status).toBe(wrongModel?"unknown":"invalid");
      expect(m.state.budget[at.slice(0,10)].spent).toBe(wrongModel?0:440);
    }
  });
  it("rejects a long real-shaped plan note without truncation or forwarding",async()=>{
    const {m}=configuredProduct(),provider=transport();
    provider.message.mockImplementation(async(model,raw)=>{
      const c=JSON.parse(raw).card;
      return {model,text:JSON.stringify({version:2,criteriaHash:c.criteriaHash,hypothesis:c.change.hypothesis,
        assignedDepartments:["secretary"],note:"x".repeat(958)}),
        usage:{input_tokens:2129,output_tokens:532},http:{httpStatus:200,requestId:"req_fixture_long"},stopReason:"end_turn"};
    });
    const c=new ProductCycle({environment:"production",store:m,provider,now:()=>new Date(at)});
    await c.tick();await c.tick();
    const request=Object.values(m.state.deploymentCycle!.product!.requests)[0];
    expect(request.status).toBe("invalid");expect(request.failure).toContain("note:too_big");
    expect(JSON.parse(request.raw!).note).toHaveLength(958);expect(provider.message).toHaveBeenCalledTimes(1);
  });
  it("does not call paid models in ordinary Dev, with disabled controls or insufficient reserve",async()=>{
    const {m}=configuredProduct(),provider=transport();
    await new ProductCycle({environment:"development",store:m,provider}).tick();
    m.state.control.enabled=false;await new ProductCycle({environment:"production",store:m,provider}).tick();
    expect(provider.message).not.toHaveBeenCalled();
    m.state.control.enabled=true;m.state.deploymentCycle!.monthlyLimitMicroUsd=1;
    await new ProductCycle({environment:"production",store:m,provider}).tick();
    expect(provider.message).not.toHaveBeenCalled();
  });
  it("requires new acceptance after criteria change, and does not bind an unrelated build",async()=>{
    const {m,card}=await acceptedFixture(),p=m.state.deploymentCycle!.product!;
    expect(bindProductPublication(p,{...buildFor(card),deployment:{...buildFor(card).deployment,hypothesis:"unrelated"}},at)).toBeNull();
    const next=registerProductPlan(p,{...fixturePlan(),version:2},at,"owner:new-version");
    expect(next.phase).toBe("registered");expect(next.heads).toEqual({});expect(next.criteriaHash).not.toBe(card.criteriaHash);
    expect(bindProductPublication(p,buildFor(next),at)).toBeNull();
  });
  it("keeps all eight directions and Copilot frozen",async()=>{
    const {m}=await acceptedFixture();const s=productSnapshot(m.state.deploymentCycle!.product!,at);
    expect(s.directions).toHaveLength(8);expect(s.directions.filter(x=>x.connection.startsWith("не подключено"))).toHaveLength(6);
    expect(s.directions.find(x=>x.id==="copilot")!.productState).toContain("Заморожен");
  });
  it("handles Denver DST and one honest catch-up rather than backdated model work",()=>{
    expect(denverClock("2026-03-09T02:00:00.000Z").hour).toBe(20);
    expect(denverClock("2026-11-24T03:00:00.000Z").hour).toBe(20);
    expect(eveningDue("2026-11-24T16:00:00.000Z",at)).toBe("2026-11-23");
    expect(eveningDue(at,at)).toBeNull();
  });
  it("portable card keeps real raw receipts, no duplicate charging and no external activation",async()=>{
    const {m,card}=await acceptedFixture(),source=m.state.deploymentCycle!.product!;
    const exported=exportProductBootstrap(source,card.key),target=emptyProduct();
    const imported=importProductBootstrap(target,exported,at,"owner:explicit-import");
    expect(imported.criteriaHash).toBe(card.criteriaHash);expect(imported.phase).toBe("accepted");
    expect(target.permissions).toEqual({books:false,mail:false});
    expect(Object.values(target.requests).every(x=>x.origin==="imported-dev")).toBe(true);
    expect(()=>importProductBootstrap(emptyProduct(),{...exported,hash:"bad"},at,"yes")).toThrow();
    const changed=structuredClone(exported);changed.receipts[1].output.accepted=false;changed.hash=digest((({hash,...b})=>b)(changed));
    expect(()=>importProductBootstrap(emptyProduct(),changed,at,"yes")).toThrow();
  });
  it("imports approved long note/reason losslessly with quality notes, without a new request",async()=>{
    const {m,card}=await acceptedFixture(),exported=exportProductBootstrap(m.state.deploymentCycle!.product!,card.key);
    exported.receipts[0].output.note="n".repeat(958);
    exported.receipts[1].output.reason="r".repeat(1026);
    for(const r of exported.receipts)r.raw=JSON.stringify(r.output);
    exported.hash=digest((({hash,...body})=>body)(exported));
    const target=emptyProduct(),imported=importProductBootstrap(target,exported,at,"owner:approved-long-raw");
    expect(imported.maria!.note).toHaveLength(958);
    expect(imported.heads.secretary!.reason).toHaveLength(1026);
    expect(target.requests[`plan:${card.key}`].qualityNotes).toEqual([
      {path:"note",status:"длинно",characters:958,message:"длинно, 958 символов"}]);
    expect(target.requests[`ack:${card.key}:secretary`].qualityNotes![0].characters).toBe(1026);
    expect(target.permissions).toEqual({books:false,mail:false});
  });
  it("imports approved version two into fresh storage without fabricating version one; ordinary registration still rejects gaps",async()=>{
    const {m}=await acceptedFixture(),source=m.state.deploymentCycle!.product!;
    const next=registerProductPlan(source,{...fixturePlan(),version:2},at,"owner:next");
    const first=source.cards["682@1"];
    for(const [from,to] of [[`plan:${first.key}`,`plan:${next.key}`],
      [`ack:${first.key}:secretary`,`ack:${next.key}:secretary`]]){
      const r=structuredClone(source.requests[from]);
      Object.assign(r,{id:to,cardKey:next.key,at,completedAt:at});
      r.output.criteriaHash=next.criteriaHash;r.raw=JSON.stringify(r.output);
      source.requests[to]=r;
    }
    next.phase="accepted";next.maria={...first.maria!};next.heads=structuredClone(first.heads);
    const envelope=exportProductBootstrap(source,next.key),target=emptyProduct();
    expect(importProductBootstrap(target,envelope,at,"owner:approved-v2").key).toBe("682@2");
    expect(Object.keys(target.cards)).toEqual(["682@2"]);
    expect(()=>registerProductPlan(emptyProduct(),{...fixturePlan(),version:2},at,"ordinary")).toThrow("PLAN_VERSION_OR_CAPACITY");
  });
  it.each(["missing-note","wrong-note-type","wrong-department","refused"] as const)(
    "long-import permission never relaxes %s",async kind=>{
      const {m,card}=await acceptedFixture(),envelope=exportProductBootstrap(m.state.deploymentCycle!.product!,card.key);
      if(kind==="missing-note")delete envelope.receipts[0].output.note;
      if(kind==="wrong-note-type")envelope.receipts[0].output.note=958;
      if(kind==="wrong-department")envelope.receipts[0].output.assignedDepartments=["hint"];
      if(kind==="refused")envelope.receipts[1].output.accepted=false;
      for(const r of envelope.receipts)r.raw=JSON.stringify(r.output);
      envelope.hash=digest((({hash,...body})=>body)(envelope));
      const target=emptyProduct();
      expect(()=>importProductBootstrap(target,envelope,at,"owner:long-not-permission")).toThrow();
      expect(target.cards).toEqual({});expect(target.requests).toEqual({});
  });
  it("native provider error evidence redacts credentials without another request",async()=>{
    const fake=vi.fn(async()=>new Response('{"error":"bad sk-fakevalue Bearer other-token"}',{status:400,headers:{"request-id":"req_123"}}));
    const p=new AnthropicCrewProvider(fake as any,()=>"sk-fakevalue");
    try{await p.message("claude-opus-5-5","data",20,AbortSignal.timeout(1000),{schema:{type:"object"}});throw Error("expected");}
    catch(e){expect(e).toBeInstanceOf(CrewProviderError);expect((e as CrewProviderError).safeText).not.toContain("fakevalue");}
    expect(fake).toHaveBeenCalledTimes(1);
  });
  it("preserves hash-lock, bootstrap and build binding across JSONB-style key reordering",async()=>{
    const {m,card}=await acceptedFixture(),p=m.state.deploymentCycle!.product!;
    const reverse=(v:any):any=>Array.isArray(v)?v.map(reverse):v&&typeof v==="object"?
      Object.fromEntries(Object.entries(v).reverse().map(([k,x])=>[k,reverse(x)])):v;
    const reordered=reverse(JSON.parse(JSON.stringify(p)));
    expect(digest(reordered)).toBe(digest(p));
    expect(bindProductPublication(reordered,buildFor(card),at)?.phase).toBe("released");
    const envelope=reverse(exportProductBootstrap(p,card.key));
    expect(importProductBootstrap(emptyProduct(),envelope,at,"owner:hash-preserved").phase).toBe("accepted");
  });
  it("labels an old source snapshot and never accepts a historical report as release proof",async()=>{
    const {m,card}=await acceptedFixture(),p=m.state.deploymentCycle!.product!;
    p.sources=fixtureSources();p.sources.at="2026-11-22T18:00:00.000Z";
    const snapshot=productSnapshot(p,at),answer=fixtureAnswer(snapshot);
    expect(snapshot.stale).toBe(true);expect(productAnswerFailures(answer,snapshot)).toEqual([]);
    answer.ownerAnswer=answer.ownerAnswer.replace("Сводка устарела, нужна новая сверка.","");
    expect(productAnswerFailures(answer,snapshot)).toContain("STALE_NOT_DISCLOSED");
    p.sources.reports=[{id:"old",cardKey:card.key,department:"secretary",at,releaseId:"old",
      source:"old",qaSource:"qa",qaAccepted:true,retrospective:true,
      facts:[{criterionId:"speech-length",status:"подтверждено",text:"8 слов",sourceRefs:["old"],measuredMaxWords:8}]}];
    expect(productSnapshot(p,at).criteria[0].status).toBe("не проверено");
  });
});
