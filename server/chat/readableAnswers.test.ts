import { describe, expect, it } from "vitest";
import { answerPresentation, copyableValues } from "./answerPresentation";
import { checkSpeechRange, normalizedReadAloud, speechPlainText, speechSegments } from "./readAloud";
import { generalDefinition } from "../documents/general";
import { shortDocumentSummary } from "../documents/presentation";
import { compareDocuments } from "../documents/comparison";
import { appendScenarioVersion, professionSeeds, scenarioData, withPackagedScenarios } from "./scenarios/catalog";
import type { Extraction } from "../documents/contracts";

const field = (value: string | null, needsReview = false) => ({ value,needsReview,confidence:.95,page:2,evidence:"Printed source" });
const extraction = (values: Record<string,string>): Extraction => ({
  fields:Object.fromEntries(Object.entries(values).map(([key,value]) => [key,field(value)])),warnings:[],
});
describe("Readable universal answers, free deterministic fixtures", () => {
  it("copies raw address, phone, email, leading-zero PO and multiline code without button labels", () => {
    const text = "**Адрес:** 123 Main St, Dallas, TX 75001\nТелефон: +1 (555) 010-2345\nПочта: demo@example.invalid\nPO: 000012-AB\n```text\n0012\n0013\n```";
    expect(copyableValues(text)).toEqual(expect.arrayContaining([
      {kind:"address",value:"123 Main St, Dallas, TX 75001"}, {kind:"phone",value:"+1 (555) 010-2345"},
      {kind:"email",value:"demo@example.invalid"},{kind:"reference",value:"000012-AB"},
      {kind:"code",value:"0012\n0013\n"},
    ]));
    expect(answerPresentation(text)).toMatchObject({revision:1,format:"markdown"});
    expect(text).toContain("**Адрес:**");
  });
  it("preserves several addresses and deduplicates equal values", () => {
    const values=copyableValues("Адреса: 1 First Rd\nАдреса: 2 Second Rd\nАдреса: 1 First Rd");
    expect(values).toEqual([{kind:"address",value:"1 First Rd"},{kind:"address",value:"2 Second Rd"}]);
  });
  it("segments the ENTIRE long answer using UTF16 without losing text or splitting an emoji", () => {
    const text="a".repeat(599)+"🌍\n"+("Русский. Español. English!\n".repeat(100));
    const plan=speechSegments(text);
    expect(plan.segments.length).toBeGreaterThan(3);
    expect(plan.segments.map(s => text.slice(s.offset,s.offset+s.length)).join("")).toBe(text);
    for (const s of plan.segments) {
      expect(s.length).toBeLessThanOrEqual(600); checkSpeechRange(text,s.offset,s.length);
      expect(/^[\uDC00-\uDFFF]/.test(text.slice(s.offset))).toBe(false);
    }
    expect(() => checkSpeechRange(text,600,1)).toThrow("VOICE_INVALID_BOUNDARY");
    expect(() => checkSpeechRange(text,0,600)).toThrow("VOICE_INVALID_BOUNDARY");
    expect(speechSegments(text).textHash).toBe(plan.textHash);
    expect(speechSegments(text+"!").textHash).not.toBe(plan.textHash);
  });
  it.each(["ru","es","en"] as const)("normalizes prices and reads PO zeros separately in %s, not changing the saved text", language => {
    const text="PO: 00189\nPrice: $189\n3.1 cubic feet\n+1 (555) 010-2345";
    const spoken=normalizedReadAloud(text,language);
    expect(spoken).not.toContain("$189");
    expect(spoken).not.toContain("00189");
    expect(spoken).toContain({ru:"ноль ноль",es:"cero cero",en:"zero zero"}[language]);
    expect(text).toContain("00189");
  });
  it("reads rendered Markdown instead of formatting marks and does not execute links", () => {
    expect(speechPlainText("# Title\n**Hello** [map](https://example.invalid)\n```text\nPO: 001\n```"))
      .toContain("Title\nHello map");
    expect(speechPlainText("**Hello**")).toBe("Hello");
  });
  it.each(["cargo","general"] as const)("short %s summary is universal, masks sensitive fields and retains full evidence", category => {
    const type=generalDefinition({typeId:null,typeName:category==="cargo"?"BOL":"Unknown document",confidence:.95,category});
    const result=extraction({number:"000123",summary:"A factual document",parties:"Party A / Party B",
      dates:"2026-11-20",addresses:"1 Main St\n2 First Rd",amounts:"$189",deadlines:"2026-11-25",
      penalties:"Late fee $50",obligations:"Several actual duties",other:"Full text ".repeat(1000)});
    const before=JSON.stringify(result);
    const summary=shortDocumentSummary(type,result,true);
    expect(summary.split("\n").length).toBeLessThanOrEqual(10);
    expect(summary.startsWith(`Сохранил: ${type.title} 000123`)).toBe(true);
    expect(summary).toContain("Late fee $50");
    expect(summary).toContain("дополнительные условия");
    expect(summary).not.toContain("Printed source");
    expect(JSON.stringify(result)).toBe(before);
  });
  it("keeps a late material clause explicit even if long, and never silently claims complete conditions", () => {
    const type=generalDefinition({typeId:null,typeName:"Lease",confidence:.95,category:"general"});
    const summary=shortDocumentSummary(type,extraction({summary:"Brief document",other:"x".repeat(2000),
      penalties:"Fee ".repeat(120)}),true);
    expect(summary).toContain("дополнительные условия");
    expect(summary).toContain("подробнее");
  });
  it("does not claim identity facts are saved or a questionable number is verified", () => {
    const type=generalDefinition({typeId:null,typeName:"Credential",confidence:.95,category:"identity"});
    const result=extraction({number:"MAYBE-42"});
    result.fields.number.needsReview=true;
    const summary=shortDocumentSummary(type,result,false);
    expect(summary).toContain("ещё не сохранена");
    expect(summary).not.toContain("Сохранил:");
    expect(summary).toContain("Проверь:");
  });
  it("a massage document gets the SAME default summary as a person with no profession", () => {
    const type=generalDefinition({typeId:null,typeName:"Salon contract",confidence:.95,category:"general"});
    const result=extraction({parties:"Client / Salon",amounts:"30%",deadlines:"2026-12-01"});
    expect(shortDocumentSummary(type,result,true)).toContain("30%");
    expect(shortDocumentSummary(type,result,true)).not.toMatch(/broker|MC|USDOT/);
  });
  it("compares only sourced facts; missing and questionable fields are not equal", () => {
    const left=extraction({addresses:"Pickup: 001 First Rd\nDelivery: 10 Main Rd",other:"PO: 00012\nSeal: A001"});
    const right=extraction({addresses:"Pickup: 001 First Rd\nDelivery: 20 Main Rd",other:"PO: 00012"});
    right.fields.number=field("fake",true);
    const rows=compareDocuments(left,right,["pickup_address","delivery_address","po","seal","pallets","number"]);
    expect(rows.map(r => r.status)).toEqual(["same_text","different_text","same_text","unknown","unknown","unknown"]);
    expect(rows[0].left).toMatchObject({value:"001 First Rd",source:{page:2,evidence:"Printed source"}});
  });
  it("has versioned profession DATA and a full unknown-profession fallback, not private facts", () => {
    expect(professionSeeds.map(p => p.id)).toEqual(expect.arrayContaining(["truck_driver","massage_therapist","custom"]));
    const truck=professionSeeds.find(p => p.id==="truck_driver")!;
    const massage=professionSeeds.find(p => p.id==="massage_therapist")!;
    expect(scenarioData(truck)?.data.comparisonFields).toContain("po");
    expect(scenarioData(massage)?.data.documentFocus).toContain("лицензия");
    expect(scenarioData({id:"unknown",title:"Unknown"})).toBeNull();
    expect(scenarioData(professionSeeds.find(p => p.id==="custom"))).toBeNull();
    expect(withPackagedScenarios({...truck,scenarios:undefined}).scenarios).toEqual(truck.scenarios);
    expect(withPackagedScenarios({...truck,scenarios:[]} as any).scenarios).toEqual([]);
    expect(() => appendScenarioVersion(truck,{...truck.scenarios[0],boundaries:["changed"]})).toThrow("IMMUTABLE");
    const next=appendScenarioVersion(truck,{...truck.scenarios[0],version:2});
    expect(scenarioData(next,1)?.contentHash).toBe(scenarioData(truck)?.contentHash);
    expect(scenarioData(next)?.version).toBe(2);
    expect(truck.scenarios).toHaveLength(1);
  });
});
