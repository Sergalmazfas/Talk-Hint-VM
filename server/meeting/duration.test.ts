import {describe,it,expect} from "vitest";
import {effectiveMeeting,MEETING_SECONDS,MEETING_CAP_MICRO} from "./config";
describe("approved meeting duration without DDL",()=>{
  it("exposes 90 minutes and $40",()=>{
    expect(MEETING_SECONDS).toBe(5400);expect(MEETING_CAP_MICRO).toBe(40_000_000);
  });
  it("uses the frozen config while retaining the existing bounded DB column",()=>{
    const row={config:{durationSeconds:5400},max_duration_seconds:3600};
    expect(effectiveMeeting(row).max_duration_seconds).toBe(5400);
    expect(row.max_duration_seconds).toBe(3600);
  });
  it.each([undefined,0,-1,5401,90000,"5400",1.2])("rejects unsafe override %s",durationSeconds=>{
    expect(effectiveMeeting({config:{durationSeconds},max_duration_seconds:3600}).max_duration_seconds).toBe(3600);
  });
});
