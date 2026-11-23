import {describe,it,expect} from "vitest";
import {initialModel} from "../projectModel/seed";
import {applyCommand} from "../projectModel/domain";
import {buildCompanyStructure} from "../../shared/companyStructure";
import {defaultOperatingModel} from "../../shared/operatingModelTemplate";
import {journalDocumentId} from "../productCrew/knowledgeAppend";
import {assertTransactionBatch} from "../projectModel/transactionBatch";
import {persistProductEvent} from "./productEffects";
import {configuredProduct,fixtureAt as at} from "./productCycle.fixtures";
import type {ModelCommand} from "../../shared/projectModel";
function company(){
  let state=applyCommand(initialModel(),{type:"saveOperatingModel",baseVersion:0,data:buildCompanyStructure(defaultOperatingModel())},"owner");
  for(const id of [journalDocumentId,"DOC-KNOWLEDGE-SECRETARY-HEAD"])
    state=applyCommand(state,{type:"createDocument",id,title:id,url:"",elementIds:[],
      text:JSON.stringify({format:"free-fixture",acceptedLessons:["keep"],proposedLessons:[],crewJournalEntries:[]})},"owner");
  let writes=0;const nodesBefore=JSON.stringify(state.operatingModel);
  const repo={read:async()=>structuredClone(state),update:async()=>{throw Error("USE_ATOMIC");},
    updateMany:async(owner:string,revision:number,commands:ModelCommand[],hypothesis?:string)=>{
      expect(revision).toBe(state.revision);assertTransactionBatch(owner,revision,commands,hypothesis!);
      state=commands.reduce((s,c)=>applyCommand(s,c,owner),state);writes++;return structuredClone(state);
    }};
  return {repo,get:()=>state,writes:()=>writes,nodesBefore};
}
describe("existing books with ordinary revision/hash/receipt operations",()=>{
  it("does not create another journal or alter role structure and safely replays a lost response",async()=>{
    const c=company(),{card}=configuredProduct(),event={id:"fixture-real-service",at,card,kind:"department_ack" as const,
      department:"secretary" as const,text:"Ожидания приняты, не приёмка продукта",refs:["fixture:ack"]};
    const options={repo:c.repo,owner:"owner",canWrite:async()=>true};
    await persistProductEvent(options,event);expect(c.writes()).toBe(2);
    const first=c.get(),again:any=await persistProductEvent(options,event);
    expect(c.writes()).toBe(2);expect(again.every((r:any)=>r.replayed)).toBe(true);
    expect(first.documents.map(d=>d.id).sort()).toEqual(c.get().documents.map(d=>d.id).sort());
    expect(JSON.stringify(c.get().operatingModel)).toBe(c.nodesBefore);
    expect(c.get().documents.filter(d=>[journalDocumentId,"DOC-KNOWLEDGE-SECRETARY-HEAD"].includes(d.id))
      .every(d=>JSON.parse(d.text).acceptedLessons[0]==="keep")).toBe(true);
  });
  it("cannot write with an absent permission or overwrite passport without a version-specific decision",async()=>{
    const c=company(),{card}=configuredProduct();
    const event={id:"blocked",at,card,kind:"hypothesis" as const,text:"test",refs:["test:ref"]};
    await expect(persistProductEvent({repo:c.repo,owner:"owner",canWrite:async()=>false},event)).rejects.toThrow("NOT_APPROVED");
    await expect(persistProductEvent({repo:c.repo,owner:"owner",canWrite:async()=>true},
      {...event,kind:"owner_decision"})).rejects.toThrow("VERSION_APPROVAL");
    expect(c.writes()).toBe(0);
  });
});
