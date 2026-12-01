import {describe,it,expect} from "vitest";
import {assertProbeRoom,probeOccupied} from "./probeAccounting";
describe("shared aggregate synthetic budget",()=>{
  it("retains all predecessor spend including the original unknown reserve",()=>{
    const prior=3_540_797;
    expect(probeOccupied(prior,{tts:{reserve:30000,bound:30000},live:{reserve:100000,bound:null}})).toBe(3_670_797);
    expect(()=>assertProbeRoom(prior,{},16_459_203)).not.toThrow();
    expect(()=>assertProbeRoom(prior,{},16_459_204)).toThrow("CAP");
  });
  it("counts an interrupted pending request at its full reservation",()=>{
    const entries={rt:{reserve:4_347_072,bound:null}};
    expect(probeOccupied(6_000_000,entries)).toBe(10_347_072);
    expect(()=>assertProbeRoom(6_000_000,entries,9_652_929)).toThrow("CAP");
  });
  it("frees only a validated settled bound",()=>{
    expect(probeOccupied(6_000_000,{rt:{reserve:4_347_072,bound:140000}})).toBe(6_140_000);
  });
  it.each([-1,NaN,Infinity,1.1,20_000_001])("rejects invalid predecessor %s",prior=>{
    expect(()=>probeOccupied(prior,{})).toThrow();
  });
  it.each([-1,NaN,Infinity,1.1,1001])("rejects invalid settlement %s",bound=>{
    expect(()=>probeOccupied(0,{a:{reserve:1000,bound}})).toThrow();
  });
  it.each([0,-1,NaN,Infinity,1.1])("rejects invalid new reserve %s",amount=>{
    expect(()=>assertProbeRoom(0,{},amount)).toThrow();
  });
});
