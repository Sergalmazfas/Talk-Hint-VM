import {describe,expect,it} from "vitest";
import {assertReservation,occupied,type Ledger} from "../../scripts/meeting-synthetic-probe";
const ledger=():Ledger=>({cap:20_000_000,generationCostMicro:0,entries:{},results:[]});
describe("synthetic campaign hard cap; no providers or audio generation",()=>{
  it("allows the exact remaining ceiling but not one micro-dollar more",()=>{
    const l=ledger();l.entries.paid={model:"fixture",reserve:19_000_000,bound:19_000_000,state:"settled"};
    expect(()=>assertReservation(l,"next",1_000_000)).not.toThrow();
    expect(()=>assertReservation(l,"next",1_000_001)).toThrow("BUDGET");
  });
  it.each(["unknown","reserved"] as const)("retains the full %s ceiling across reload and blocks all new calls",state=>{
    const l=ledger();l.entries.sent={model:"fixture",reserve:1_275_072,bound:null,state};
    const reload=JSON.parse(JSON.stringify(l));
    expect(occupied(reload)).toBe(1_275_072);
    expect(()=>assertReservation(reload,"next",1)).toThrow("UNRECONCILED");
  });
  it("allows only the same active turn's classifier reservation, including both bounds",()=>{
    const l=ledger();l.entries["turn:translation"]={model:"fixture",reserve:1_275_072,bound:null,state:"reserved"};
    expect(()=>assertReservation(l,"turn:language",3077,"turn:")).not.toThrow();
    expect(()=>assertReservation(l,"other:language",3077,"other:")).toThrow();
    expect(()=>assertReservation(l,"turn:language",19_000_000,"turn:")).toThrow("BUDGET");
  });
  it.each([0,-1,NaN,Infinity,1.5,20_000_001])("rejects invalid reserve %s",amount=>{
    expect(()=>assertReservation(ledger(),"next",amount)).toThrow();
  });
  it("never permits replaying an already charged key",()=>{
    const l=ledger();l.entries.sent={model:"fixture",reserve:100,bound:50,state:"settled"};
    expect(()=>assertReservation(l,"sent",100)).toThrow();
  });
  it("rejects corrupt recovered state instead of treating unknown values as zero",()=>{
    const l=ledger();l.entries.sent={model:"fixture",reserve:100,bound:null,state:"settled"};
    expect(()=>occupied(l)).toThrow("INVALID");
  });
});
