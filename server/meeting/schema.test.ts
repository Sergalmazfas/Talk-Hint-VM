import {describe,expect,it,vi} from "vitest";
import {MEETING_COLUMNS,meetingSchemaReady} from "./store";
const allColumns=Object.entries(MEETING_COLUMNS).flatMap(([table_name,cols])=>cols.map(column_name=>({table_name,column_name})));
const constraints=[
  ...Object.keys(MEETING_COLUMNS).map(table_name=>({table_name,constraint_type:"PRIMARY KEY",columns:"id"})),
  {table_name:"meeting_events",constraint_type:"UNIQUE",columns:"meeting_id,sequence"},
  {table_name:"meeting_budget_entries",constraint_type:"UNIQUE",columns:"operation_key"},
];
function pool(columns=allColumns,keys=constraints){
  return {query:vi.fn().mockResolvedValueOnce({rows:columns}).mockResolvedValueOnce({rows:keys})} as any;
}
describe("meeting schema readiness, fail-closed",()=>{
  it("accepts the complete new schema",async()=>expect(await meetingSchemaReady(pool())).toBe(true));
  it.each(Object.keys(MEETING_COLUMNS))("blocks missing %s columns before paid Start",async(table)=>{
    expect(await meetingSchemaReady(pool(allColumns.filter(c=>c.table_name!==table)))).toBe(false);
  });
  it.each(["operation_key","meeting_id,sequence"])("requires the %s idempotency constraint",async(key)=>{
    expect(await meetingSchemaReady(pool(allColumns,constraints.filter(c=>c.columns!==key)))).toBe(false);
  });
  it("does not turn an unavailable DB into a healthy empty schema",async()=>{
    expect(await meetingSchemaReady({query:vi.fn().mockRejectedValue(Error("offline"))} as any)).toBe(false);
  });
});
