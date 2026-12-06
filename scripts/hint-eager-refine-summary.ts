/** Offline report only: never creates an API session or changes any ledger. */
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { chargeFor } from "../server/hintEager/accounting";
const root = "generated-artifacts/hint-eager/refinement";
const pct = (ns: number[], q: number) => {
  const xs = ns.filter(Number.isFinite).sort((a,b) => a-b);
  return xs.length ? xs[Math.ceil(xs.length*q)-1] : null;
};
async function main() {
  const reference = JSON.parse(await readFile(`${root}/before-1.json`, "utf8"));
  const after = JSON.parse(await readFile(`${root}/early-1.json`, "utf8"));
  const controlRun = reference.runId, afterRun = after.runId;
  const rows: any[] = [], statistics: any = {};
  for (const profile of ["before", "short", "early-control", "early", "cold"]) {
    for (let fixture = 1; fixture <= 12; fixture++) {
      const physical = profile === "early-control" ? "early" : profile;
      const expectedRun = profile === "early" ? afterRun : controlRun;
      const r = JSON.parse(await readFile(`${root}/runs/${expectedRun}/${physical}-${fixture}.json`, "utf8"));
      if (r.runId !== expectedRun) throw Error("MIXED_OR_INCOMPLETE_RUN");
      for (const provider of profile === "cold" ? ["liveHint"] : ["deepHint","liveHint"]) {
        const audit = r.audit[provider], started = audit.filter((e:any) => e.stage === "request_started");
        const last = started.at(-1), cs = r.cards.filter((c:any) => c.provider === provider && c.hintId === last?.attemptId);
        const complete = cs.find((c:any) => c.englishComplete);
        const requests = r.requests.filter((e:any) => e.provider === provider);
        const request = requests.at(-1);
        const traces = r.raw.filter((e:any) => e.provider === provider);
        const id = provider === "deepHint"
          ? traces.filter((e:any) => e.e.choices?.[0]?.delta?.content).at(-1)?.e.id
          : traces.filter((e:any) => e.e.type === "response.created").at(-1)?.e.response?.id;
        const firstContent = traces.find((e:any) => provider === "deepHint"
          ? e.e.id === id && e.e.choices?.[0]?.delta?.content
          : e.e.type === "response.output_text.delta" && e.e.response_id === id);
        const created = traces.find((e:any) => e.e.type === "response.created" && e.e.response?.id === id);
        const receipts = audit.filter((e:any) => e.stage === "request_settled");
        const qualityReasons = Array.from(new Set(audit.filter((e:any) =>
          e.stage === "card_rejected" || e.stage === "duplicate_suppressed").map((e:any) => e.reason ?? e.stage)));
        rows.push({ profile, runId:r.runId, fixture, provider, goal:r.source.goal, guest:r.source.text ?? r.source.guest ?? null,
          validFinal: cs.some((c:any) => c.hintPhase === "final"),
          firstWordsMs: cs[0]?.speechEndToCardMs ?? null, completeEnglishMs: complete?.speechEndToCardMs ?? null,
          en:cs.at(-1)?.en ?? null, translation:cs.at(-1)?.translation ?? null,
          requests:started.length, cancelled:audit.filter((e:any) => e.stage==="request_cancelled").length,
          replacements:audit.filter((e:any) => e.stage==="card_replaced").length, qualityReasons,
          stageMs:{ sourceEndToModel:request ? Math.round(request.at-r.sourceEndOffset):null,
            modelToFirstContent:firstContent && request ? Math.round(firstContent.at-request.at):null,
            modelToEnglish:cs[0] && request ? Math.round(cs[0].at-request.at):null,
            modelToResponseCreated:created && request ? Math.round(created.at-request.at):null,
            phone:null },
          promptBytes:request?.systemBytes, receipts,
          httpConnections:r.transport.filter((e:any) => e.type==="http_connected").length,
          warmEchoCaptured:traces.some((e:any) => e.e.capturePhase==="prewarm" && e.e.type==="session.updated") });
      }
    }
    for (const provider of profile === "cold" ? ["liveHint"] : ["deepHint","liveHint"]) {
      const xs=rows.filter(r=>r.profile===profile && r.provider===provider);
      const known=xs.flatMap(r=>r.receipts).filter(c=>!c.estimated);
      const details=(c:any)=>c.usage?.input_token_details ?? c.usage?.input_tokens_details ?? c.usage?.prompt_tokens_details;
      statistics[`${profile}:${provider}`] = { n:xs.length, validFinal:xs.filter(r=>r.validFinal).length,
        measuredFirstWords:xs.filter(r=>r.firstWordsMs!=null).length,
        p50FirstWordsMs:pct(xs.filter(r=>r.firstWordsMs!=null).map(r=>r.firstWordsMs),.5),
        p95FirstWordsMs:pct(xs.filter(r=>r.firstWordsMs!=null).map(r=>r.firstWordsMs),.95),
        p50CompleteEnglishMs:pct(xs.filter(r=>r.completeEnglishMs!=null).map(r=>r.completeEnglishMs),.5),
        p95CompleteEnglishMs:pct(xs.filter(r=>r.completeEnglishMs!=null).map(r=>r.completeEnglishMs),.95),
        p50ModelToEnglishMs:pct(xs.filter(r=>r.stageMs.modelToEnglish!=null).map(r=>r.stageMs.modelToEnglish),.5),
        p95ModelToEnglishMs:pct(xs.filter(r=>r.stageMs.modelToEnglish!=null).map(r=>r.stageMs.modelToEnglish),.95),
        p50SourceEndToModelMs:pct(xs.map(r=>r.stageMs.sourceEndToModel),.5),
        p95SourceEndToModelMs:pct(xs.map(r=>r.stageMs.sourceEndToModel),.95),
        cancelled:xs.reduce((n,r)=>n+r.cancelled,0), replacements:xs.reduce((n,r)=>n+r.replacements,0),
        requests:xs.reduce((n,r)=>n+r.requests,0), knownReceipts:known.length,
        cachedRequests:known.filter(c=>details(c)?.cached_tokens>0).length,
        cachedTokens:known.reduce((n,c)=>n+(details(c)?.cached_tokens??0),0),
        pricedUsageMicroUsd:known.reduce((n,c)=>n+c.microUsd,0),
        estimatedMissingUsageMicroUsd:xs.flatMap(r=>r.receipts).filter(c=>c.estimated).reduce((n,c)=>n+c.microUsd,0),
        missingUsageRequests:xs.flatMap(r=>r.receipts).filter(c=>c.estimated).length,
        unmeasurableRequests:xs.flatMap(r=>r.receipts).filter(c=>c.basis==="unmeasurable_full_hold").length,
        shadowMissingUsageMicroUsd:known.filter(c=>c.observation).reduce((n,c)=>
          n+chargeFor(provider as any,undefined,true,c.cancelled,c.observation).microUsd,0),
        warmEchoCases:xs.filter(r=>r.warmEchoCaptured).length };
    }
  }
  const ledger=JSON.parse(await readFile(`${root}/budget.json`,"utf8"));
  const attempts:any[]=Object.values(ledger.attempts);
  const modelCharges=attempts.filter(a=>a.label!=="diagnostic_dev_envelope_only").map(a=>a.charge).filter(Boolean);
  const pairedBeforeAfter: any = {}, tokenCounterValidation: any = {};
  for (const provider of ["deepHint","liveHint"]) {
    const b=rows.filter(r=>r.profile==="before"&&r.provider===provider&&r.validFinal);
    const a=rows.filter(r=>r.profile==="early"&&r.provider===provider&&r.validFinal&&b.some(x=>x.fixture===r.fixture));
    pairedBeforeAfter[provider]={n:a.length,
      beforeP50Ms:pct(b.filter(x=>a.some(y=>y.fixture===x.fixture)).map(x=>x.completeEnglishMs),.5),
      beforeP95Ms:pct(b.filter(x=>a.some(y=>y.fixture===x.fixture)).map(x=>x.completeEnglishMs),.95),
      afterP50Ms:pct(a.map(x=>x.completeEnglishMs),.5), afterP95Ms:pct(a.map(x=>x.completeEnglishMs),.95)};
    const known=rows.filter(r=>r.profile==="early"&&r.provider===provider).flatMap(r=>r.receipts)
      .filter(c=>!c.estimated&&c.observation&&(c.usage?.input_tokens??c.usage?.prompt_tokens)>0);
    const delta=known.map(c=>(c.usage.input_tokens??c.usage.prompt_tokens)-c.observation.promptTokens);
    tokenCounterValidation[provider]={n:known.length, providerMinusLocalPromptMin:Math.min(...delta),
      providerMinusLocalPromptMax:Math.max(...delta), outputIsNotFullyObservableWithoutProviderUsage:true};
  }
  const result={controlRun, afterRun, method:"same captured Flux events and timing; new paid model rounds; not new audio/PSTN/phone",
    generatedAt:new Date().toISOString(), statistics, pairedBeforeAfter, tokenCounterValidation,
    finances:{limitMicroUsd:ledger.limit, occupiedDevCeilingMicroUsd:ledger.occupied, remainingDevMicroUsd:ledger.limit-ledger.occupied,
      providerInvoiceMicroUsd:null, knownUsagePricedMicroUsd:modelCharges.filter(c=>!c.estimated).reduce((n,c)=>n+c.microUsd,0),
      missingUsageRecordedEstimateMicroUsd:modelCharges.filter(c=>c.estimated).reduce((n,c)=>n+(c.recordedMicroUsd??c.microUsd),0),
      unmeasurableFullHold:modelCharges.filter(c=>c.basis==="unmeasurable_full_hold"),
      diagnosticGuards:attempts.filter(a=>a.label==="diagnostic_dev_envelope_only").reduce((n,a)=>n+a.charge.microUsd,0),
      unsettled:attempts.filter(a=>!a.charge).length,
      legacyLedgerSha256:createHash("sha256").update(await readFile("generated-artifacts/hint-eager/budget.json")).digest("hex")},
    rows};
  await writeFile("docs/hint-eager-refinement.json",JSON.stringify(result,null,2));
  console.log(JSON.stringify({statistics,finances:result.finances},null,2));
}
void main().catch(e=>{console.error(e);process.exitCode=1});
