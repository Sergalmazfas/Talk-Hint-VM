import { describe, expect, it } from "vitest";
import { smokeCost } from "../../../scripts/agata-smoke-cost";
describe("Paid smoke accounting does not call unknown usage free",()=>{
  it("counts reported Retell cents and flat model usage without nested usage assumptions",()=>{
    const r=smokeCost({language:"en",providerCost:{combined_cost:3},billedMilliseconds:8000,messages:[
      {sequence:1,role:"user",text:"Hello",status:"complete"},
      {sequence:2,role:"assistant",text:"Hi",status:"complete",usage:{input_tokens:100,output_tokens:10}},
    ]});
    expect(r.costUpperUsd).toBeCloseTo(0.03035);expect(r.unreportedRequests).toEqual([]);
  });
  it("bounds the one unreported FIRST model request rather than claiming zero cancelled cost",()=>{
    const r=smokeCost({language:"es",billedMilliseconds:8000,messages:[
      {sequence:1,role:"user",text:"Hola",status:"complete"},
      {sequence:2,role:"assistant",text:"",status:"failed"},
    ]});
    expect(r.unreportedRequests).toHaveLength(1);expect(r.unreportedRequests[0].upperUsd).toBeGreaterThan(0.06);
    expect(r.costUpperUsd).toBeGreaterThan(0.07);
  });
  it("retains a separate unknown allowance after a reported tool round",()=>{
    const r=smokeCost({language:"en",messages:[
      {sequence:1,role:"user",text:"Find a shop",status:"complete"},
      {sequence:2,role:"assistant",text:"",status:"interrupted",usage:{input_tokens:100,output_tokens:10,rounds:[{}]}},
    ]});
    expect(r.unreportedRequests[0].reason).toBe("later_round_input_not_reconstructed");
    expect(r.costUpperUsd).toBeGreaterThan(0.75);
  });
  it("does not charge seeded fake assistant rows or count previous sessions twice",()=>{
    const r=smokeCost({language:"en",beforeSequence:4,billedMilliseconds:0,providerCost:{combined_cost:0},messages:[
      {sequence:2,role:"assistant",text:"",status:"interrupted",usage:{fixtureSeed:true}},
      {sequence:4,role:"assistant",text:"old",status:"complete",usage:{input_tokens:10000,output_tokens:10000}},
    ]});
    expect(r.costUpperUsd).toBe(0);
  });
  it("refuses missing sequence provenance rather than undercounting a legacy snapshot",()=>{
    expect(()=>smokeCost({messages:[{role:"assistant",status:"interrupted"}]})).toThrow("MISSING_FIXTURE_SEQUENCE");
  });
});
