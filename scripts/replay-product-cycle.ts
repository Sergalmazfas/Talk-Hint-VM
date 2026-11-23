/**
 * Explicit one-shot Dev replay. No database, Retell, Gmail, company mutation or
 * server bootstrap imports. --paid is permitted only after the free JSON report.
 */
import { readFile, writeFile, mkdir, open, rename } from "node:fs/promises";
import { createHash } from "node:crypto";
import { initialState, type CrewState } from "../server/aiCrew/domain";
import { configureDeploymentCycle } from "../server/aiCrew/deploymentCycle";
import { ProductCycle } from "../server/aiCrew/productCycle";
import { registerProductPlan, type PlanInput } from "../server/aiCrew/productPlan";
import { productSnapshot, productQuestionInput, productAnswerSchema, productAnswerFailures, eveningLetter } from "../server/aiCrew/productSnapshot";
import { exportProductBootstrap } from "../server/aiCrew/productBootstrap";
import { readProductSources } from "../server/aiCrew/productSources";
import { compactInput, compactIntakeInput, compactIntakeValidator, attachSpeechAudit, compactFailures, compactSchema, nativeShape } from "../server/aiCrew/secretaryCompact";
import { SECRETARY_AGENTS, secretaryCharacters, secretaryHash } from "../server/aiCrew/secretaryReview";
import { compactMailLines } from "../shared/secretaryCompactReview";
import { intakeJsonSchema, normalizeIntakeWire } from "../shared/teamReview";
import { deploymentStandard } from "../server/aiCrew/deployPacket";
import { productHash as digest } from "../server/aiCrew/productHash";
import { AnthropicCrewProvider, CrewProviderError, CREW_SYSTEM, type CrewProvider } from "../server/aiCrew/anthropic";
import { journalDocumentId } from "../server/productCrew/knowledgeAppend";
import { productBookDocumentId, readProductBook } from "../shared/productBook";

const root="generated-artifacts/secretary-682-v2",out=`${root}/paid`;
const json=async(name:string,value:unknown)=>{await mkdir(out,{recursive:true});await writeFile(`${out}/${name}`,JSON.stringify(value,null,2));};
const input=JSON.parse(await readFile("generated-artifacts/secretary-team-audit/source-evidence.json","utf8"));
const oldLedgerBytes=await readFile("generated-artifacts/secretary-682/ledger.json");
const oldLedgerHash=createHash("sha256").update(oldLedgerBytes).digest("hex");
const sanitize=(v:any):any=>{
  if(typeof v==="string")return v.replace(/Quinson\s+Davis/gi,"[CONTACT_1]").replace(/Sergey\s+Korobeynikov/gi,"Sergey")
    .replace(/\+1\d{10}\b/g,"[PHONE_1]").replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g,"[EMAIL_1]");
  if(Array.isArray(v))return v.map(sanitize);
  if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,sanitize(x)]));
  return v;
};
const at=new Date().toISOString();
const freeAuditEvidence=sanitize(structuredClone(input.crewTask.secretaryReview.evidence));
freeAuditEvidence.retrospective=true;
attachSpeechAudit(freeAuditEvidence,["Sergey","Katya","Катя","[CONTACT_1]"]);
if(freeAuditEvidence.speechAudit.longest?.words!==33)throw Error("HISTORICAL_CODE_AUDIT_CHANGED_BEFORE_PAID");
const plan:PlanInput={planId:"682",version:1,
  ownerGoal:{text:"Универсальный продукт для иммигрантов",ref:"owner:approved-product-course-and-task-682",at},
  change:structuredClone(deploymentStandard),departments:["secretary"],criteria:[
    {id:"approved-opening",text:"Первая фраза утверждена владельцем и произнесена дословно",department:"secretary",maxWords:null},
    {id:"speech-length",text:"Каждая реплика до 8 учитываемых слов, одна мысль",department:"secretary",maxWords:8},
    {id:"visit-date",text:"При времени визита указан день или дата",department:"secretary",maxWords:null},
    {id:"owner-boundary",text:"Согласована рамка либо report_only; рамка не читается вслух без вопроса",department:"secretary",maxWords:null},
  ]};
const stages=[
  {role:"maria-plan",model:"claude-opus-5-5",maxTokens:900,maxWireBytes:48000,rate:4},
  {role:"seva-ack",model:"claude-sonnet-5-5",maxTokens:800,maxWireBytes:60000,rate:2},
  {role:"gleb",model:"claude-sonnet-5-5",maxTokens:2600,maxWireBytes:50000,rate:2},
  {role:"leva",model:SECRETARY_AGENTS[0].modelId,maxTokens:2800,maxWireBytes:75000,rate:2},
  {role:"toma",model:SECRETARY_AGENTS[1].modelId,maxTokens:3600,maxWireBytes:95000,rate:4},
  {role:"seva",model:SECRETARY_AGENTS[2].modelId,maxTokens:2800,maxWireBytes:130000,rate:2},
  {role:"maria-final",model:"claude-opus-5-5",maxTokens:3400,maxWireBytes:95000,rate:4},
].map(s=>({...s,reserve:(s.maxWireBytes+4096)*s.rate+s.maxTokens*s.rate*5}));
const cap=1916026,maximumReserve=stages.reduce((n,s)=>n+s.reserve,0);
if(maximumReserve>cap)throw Error("SERIES_PREFLIGHT_CAP_EXCEEDED");
await mkdir(root,{recursive:true});
await writeFile(`${root}/preflight.json`,JSON.stringify({limitMicroUsd:cap,maximumReserve,stages,
  old:{immutableLedgerSha256:oldLedgerHash,knownMicroUsd:17004,unknownHeldMicroUsd:66970},
  effects:"Dev only; no Publish/new-country/mail/phone/org writes",inputCapsAreEnforcedBeforeEveryRequest:true,
  actualHistoricalMaximumWords:freeAuditEvidence.speechAudit.longest.words},null,2));
if(!process.argv.includes("--paid")){console.log(JSON.stringify({preflightOnly:true,maximumReserve,cap,planHash:digest(plan)}));process.exit(0);}

const free=JSON.parse(await readFile(`${root}/free-tests.json`,"utf8"));
const typecheck=JSON.parse(await readFile(`${root}/typecheck.json`,"utf8"));
if(free.numFailedTests||free.numFailedTestSuites||free.numPassedTests<60||typecheck.exitCode!==0)
  throw Error("FREE_ACCEPTANCE_NOT_GREEN");
if(!["a: actual","b/c:","d: repeated","e: synthetic","f: owner"].every(prefix=>
  free.testResults.some((s:any)=>s.assertionResults.some((t:any)=>t.title.startsWith(prefix)&&t.status==="passed"))))
  throw Error("FREE_ACCEPTANCE_A_TO_F_MISSING");
const sourceReads=JSON.parse(await readFile(`${root}/sources/read-results.json`,"utf8"));
if(sourceReads.some((r:any)=>!r.ok||Date.now()-Date.parse(r.at)>10*60000))throw Error("FRESH_CANONICAL_READ_REQUIRED");
// Exclusive durable marker: no second paid run, even following a crash/error.
await mkdir(out,{recursive:true});
const lock=await open(`${out}/../paid-series.lock`,"wx");await lock.writeFile(JSON.stringify({at,cap,oldLedgerHash}));await lock.close();
const ledger:any={version:2,at,status:"running",limitMicroUsd:cap,maximumReserve,oldLedgerHash,entries:[],unstarted:stages.map(s=>s.role)};
const flush=async()=>{await json("ledger.tmp",ledger);await rename(`${out}/ledger.tmp`,`${out}/ledger.json`);};
await flush();
const native=new AnthropicCrewProvider();
const provider:CrewProvider={listModels:async()=>{throw Error("NO_EXTRA_PROVIDER_CALLS");},
  message:async(model,raw,maxTokens,signal,options)=>{
    const stage=stages[ledger.entries.length];
    if(!stage||stage.model!==model||maxTokens!==stage.maxTokens)throw Error("UNEXPECTED_MODEL_OR_REQUEST");
    const wireBytes=Buffer.byteLength(raw+CREW_SYSTEM+JSON.stringify(options?.schema));
    if(wireBytes>stage.maxWireBytes)throw Error("INPUT_EXCEEDS_PREFLIGHT_ENVELOPE");
    if(ledger.entries.some((e:any)=>e.status!=="done"))throw Error("STOPPED_NO_RETRY");
    const e:any={...stage,at:new Date().toISOString(),status:"running",wireBytes,input:raw,system:CREW_SYSTEM,
      schema:options?.schema,usage:null,http:null,raw:null,costMicroUsd:null};ledger.entries.push(e);ledger.unstarted.shift();await flush();
    try{
      const r=await native.message(model,raw,maxTokens,signal,options);
      Object.assign(e,{raw:r.text,usage:r.usage,http:r.http,actualModel:r.model,stopReason:r.stopReason});
      if(r.model!==model||!Number.isSafeInteger(r.usage.input_tokens)||r.usage.input_tokens<0||
        !Number.isSafeInteger(r.usage.output_tokens)||r.usage.output_tokens<0)throw Error("MODEL_OR_USAGE_UNKNOWN");
      e.costMicroUsd=r.usage.input_tokens*stage.rate+r.usage.output_tokens*stage.rate*5;
      if(e.costMicroUsd>stage.reserve||["max_tokens","refusal"].includes(r.stopReason??""))throw Error("COMPLETION_OR_RESERVE_INVALID");
      e.status="done";await flush();return r;
    }catch(error){
      e.status=e.costMicroUsd===null?"unknown_no_retry_reserve_retained":"invalid_known_charge";
      if(error instanceof CrewProviderError)Object.assign(e,{http:error.http,errorText:error.safeText,failure:error.category});
      else e.failure=error instanceof Error?error.message:"UNKNOWN";
      await flush();throw error;
    }
  }};
const state=initialState();
const store={read:async()=>structuredClone(state),change:async<T>(f:(s:CrewState)=>T)=>{
  const value=f(state);state.revision++;await json("runtime.json",state);return value;}};
state.control.enabled=true;state.control.dailyLimitMicroUsd=cap;
configureDeploymentCycle(state,"isolated-dev-owner",{revision:state.revision,enabled:true,writesApproved:false,
  compactSecretaryEnabled:true,approvalRef:"Owner accepted final plan 682; single Dev series",monthlyLimitMicroUsd:cap});
const card=registerProductPlan(state.deploymentCycle!.product!,plan,at,"owner:accepted-task-682-final-plan");
const docs=await Promise.all(sourceReads.map(async(r:any)=>JSON.parse(await readFile(`${root}/sources/${r.documentId}.json`,"utf8"))));
state.deploymentCycle!.product!.sources=await readProductSources({
  owner:"isolated-dev-owner",at:sourceReads.at(-1).at,reports:[],
  repo:{readDocumentSnapshot:async(_owner:string,_hypothesis:string,id:string)=>{
    const d=docs.find(d=>d.id===id);return d?{revision:d.revision,document:d}:undefined;}} as any});
await json("plan-before.json",card);
const cycle=new ProductCycle({environment:"development",approvedDevReplay:true,owner:"isolated-dev-owner",store,provider});
const stageFailure=async(name:string,failures:unknown)=>{
  const e=ledger.entries.at(-1);if(e){e.validation=failures;if((failures as any)?.length)e.status="invalid_known_charge";}
  await flush();await json(`${name}-validation.json`,failures);
  if((failures as any)?.length)throw Error(`LOCAL_VALIDATION_FAILED:${name}`);
};
try{
  await cycle.tick();
  const maria=state.deploymentCycle!.product!.requests[`plan:${card.key}`];
  if(maria?.status!=="done"||!card.maria)throw Error("MARIA_HANDOFF_NOT_DONE");
  await cycle.tick();
  const ack=state.deploymentCycle!.product!.requests[`ack:${card.key}:secretary`];
  if(ack?.status!=="done"||!card.heads.secretary?.accepted)throw Error("SEVA_DID_NOT_ACCEPT");
  await json("bootstrap-card.json",exportProductBootstrap(state.deploymentCycle!.product!,card.key));
  const p:any=sanitize(structuredClone(input.crewTask.secretaryReview)),e=p.evidence;
  e.retrospective=true;delete e.expectations;delete e.measurements;delete e.teamIntake;delete e.deploymentAssignment;
  attachSpeechAudit(e,["Sergey","Katya","Катя","[CONTACT_1]"]);
  if(e.speechAudit.longest?.words!==33)throw Error("HISTORICAL_CODE_AUDIT_CHANGED");
  p.outputVersion=3;p.status="author";p.validationFailures={};p.characters=secretaryCharacters({documents:docs} as any);
  delete p.error;delete p.authorId;delete p.reviewId;delete p.summaryId;
  const reviewFrame={cardKey:card.key,criteriaHash:card.criteriaHash,change:card.change,notPublished:true,retrospective:true};
  const withFrame=(raw:string)=>JSON.stringify({...JSON.parse(raw),ownerApprovedReviewFrame:reviewFrame});
  const intakeInput=withFrame(compactIntakeInput(e));
  const ir=await provider.message("claude-sonnet-5-5",intakeInput,2600,AbortSignal.timeout(150000),{schema:intakeJsonSchema});
  const parsed=compactIntakeValidator(e.intakeSource).safeParse(normalizeIntakeWire(JSON.parse(ir.text)));
  await stageFailure("gleb",parsed.success?[]:parsed.error.issues);
  if(!parsed.success)throw Error("GLEB_INVALID");
  e.teamIntake={output:parsed.data,primary:JSON.parse(ir.text),note:"Actual Dev model response, not production execution"};
  await json("evidence.json",e);await json("gleb.json",{input:JSON.parse(intakeInput),raw:ir,output:parsed.data});
  for(const [i,stage] of ["author","review","summary"].entries()){
    p.status=stage;p.evidenceHash=secretaryHash(e);
    const raw=withFrame(compactInput(state,p,"historical-mcdonalds"));
    const r=await provider.message(SECRETARY_AGENTS[i].modelId,raw,stage==="review"?3600:2800,
      AbortSignal.timeout(150000),{schema:nativeShape(compactSchema(stage))});
    const output=JSON.parse(r.text),failures=compactFailures(stage,output,e);
    await json(`${stage}.json`,{input:JSON.parse(raw),raw:r,output,failures});
    await stageFailure(stage,failures);
    const id=`historical-${stage}`;
    state.documents.push({id,taskId:"historical-mcdonalds",runId:stage,agentId:SECRETARY_AGENTS[i].agentId,
      at:new Date().toISOString(),text:JSON.stringify(output),status:"proposed"});
    if(stage==="author"){p.authorId=id;p.authorValid=true;}
    if(stage==="review"){p.reviewId=id;p.verdict=output.checks.every((x:any)=>x.confirmed===true)?"confirmed":"not_confirmed";}
    if(stage==="summary")p.summaryId=id;
  }
  const summary=JSON.parse(state.documents.find(d=>d.id===p.summaryId)!.text);
  const qa=JSON.parse(state.documents.find(d=>d.id===p.reviewId)!.text);
  const reportId="historical-mcdonalds-2026-11-23T0147Z";
  const r=state.deploymentCycle!.product!;
  const historicalRelease=digest([input.prodBuild?.commit,input.prodBuild?.sourceHash,input.prodBuild?.builtAt]);
  r.sources.reports=[{id:reportId,cardKey:card.key,department:"secretary",at:new Date(input.call.ended_at).toISOString(),
    releaseId:historicalRelease,source:"./historical-call-and-qa.json",qaSource:"./review.json",
    qaAccepted:p.verdict==="confirmed",retrospective:true,facts:card.criteria.map(c=>{
      const f=summary.planFact.find((x:any)=>x.expectation===c.text||c.maxWords!=null&&/слов|words/i.test(x.expectation));
      const claimed=f&&/(?:до|не более|максимум|up to)\s+(\d+)\s+(?:слов|words)/i.exec(f.fact);
      return {criterionId:c.id,status:f?.status==="сработало"?"подтверждено":"не проверено",text:f?.fact??"Не сопоставлено",
        sourceRefs:[reportId,...(c.maxWords==null?[]:[`audit:${reportId}`])],
        ...(c.maxWords==null?{}:{measuredMaxWords:e.speechAudit.longest.words,...(claimed?{claimedMaxWords:Number(claimed[1])}:{}),
          quote:e.speechAudit.longest.quote})};})}];
  r.sources.at=new Date().toISOString();
  const known=ledger.entries.reduce((n:number,x:any)=>n+(x.costMicroUsd??0),0);
  r.sources.costs=[{text:`Эта Dev-серия до итогового запроса: $${(known/1e6).toFixed(6)} по usage; не счёт провайдера. Старый неизвестный резерв $0.066970 не освобождён.`,
    ref:"./ledger.json"}];
  await json("historical-call-and-qa.json",{source:"saved production report; no new call",startedAt:input.call.started_at,
    actualBuild:input.prodBuild,codeAudit:e.speechAudit,qa,verdict:p.verdict,retrospective:true,publicationEffectProved:false});
  await writeFile(`${out}/seva-letter.txt`,compactMailLines({letter:summary,confirmed:p.verdict==="confirmed"}).join("\n")+
    "\nDev, ретроспектива; не отправлено. Максимум по коду: 33 слова.\n");
  const snapshot=productSnapshot(r,new Date().toISOString());
  const result=await cycle.execute("final:maria:682","head-product","question",
    productQuestionInput(snapshot,{caller:"owner",text:"Мария, что у нас с продуктом? Какой стандарт Секретаря действует? На чём основан вывод по 8 словам?"}),
    nativeShape(productAnswerSchema),3400,value=>productAnswerFailures(value,snapshot));
  if(result.status!=="done")throw Error(`MARIA_FINAL_${result.status}`);
  await json("maria-final.json",result);
  await writeFile(`${out}/evening-draft.txt`,eveningLetter(result.output)+"\nDev: не отправлено, не приёмка.\n");
  const journal=docs.find(d=>d.id===journalDocumentId),passport=docs.find(d=>d.id===productBookDocumentId);
  await json("canonical-proposals.json",{previewOnly:true,actualWrites:0,
    journal:{before:JSON.parse(journal.text),appendProposed:{cardKey:card.key,hypothesis:card.change.hypothesis,
      maria:result.output.journalDraft,sourceRefs:result.output.sourceIds}},
    passport:{before:readProductBook(passport),workingCard:{key:card.key,status:"принято к проверке, не опубликовано",hypothesis:card.change.hypothesis},
      proposedAppend:result.output.passportProposal,canonicalTextUnchanged:true,ownerAcceptanceRequired:true}});
  await json("plan-after.json",card);
  ledger.status="completed";
}catch(error){
  const last=ledger.entries.at(-1);
  if(last?.status==="done"&&!last.validation){last.status="invalid_known_charge";last.validation=["LOCAL_STAGE_DID_NOT_COMPLETE"];}
  ledger.status="stopped_no_retry";ledger.failure=error instanceof Error?error.message:"UNKNOWN";
  await json("STOP.json",{reason:ledger.failure,complete:false,noRetry:true,missingStages:ledger.unstarted});
}finally{
  ledger.knownMicroUsd=ledger.entries.reduce((n:number,x:any)=>n+(x.costMicroUsd??0),0);
  ledger.unknownHeldMicroUsd=ledger.entries.filter((x:any)=>x.status.startsWith("unknown")||x.status==="running").reduce((n:number,x:any)=>n+x.reserve,0);
  ledger.oldKnownMicroUsd=17004;ledger.oldUnknownHeldMicroUsd=66970;
  ledger.oldLedgerUnchanged=createHash("sha256").update(await readFile("generated-artifacts/secretary-682/ledger.json")).digest("hex")===oldLedgerHash;
  await flush();await json("runtime.json",state);
  console.log(JSON.stringify({status:ledger.status,requests:ledger.entries.length,knownMicroUsd:ledger.knownMicroUsd,
    unknownHeldMicroUsd:ledger.unknownHeldMicroUsd,unstarted:ledger.unstarted,failure:ledger.failure??null}));
}
if(ledger.status!=="completed")process.exitCode=1;
