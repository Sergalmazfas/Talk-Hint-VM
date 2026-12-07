import { describe, it, expect, vi } from "vitest";
import { WebAssistant, publicSearchQuery, publicSourceUrl, searchEvidence } from "./web";
import { AssistantStore } from "./store";
import { voiceCost } from "../chat/voiceMonthly";
const task: any = { text: "Find Earthlite Harmony DX price and reviews in US" };
function result() {
  const text = "Harmony DX: price $299 [source]. Reviews say portable [review].";
  const markers = ["[source]", "[review]"];
  return { status: "completed", usage: { input_tokens: 80, output_tokens: 40 }, output: [
    { type: "web_search_call", status: "completed" },
    { type: "message", content: [{ type: "output_text", text, annotations: markers.map((m, i) => ({
      type: "url_citation", start_index: text.indexOf(m), end_index: text.indexOf(m) + m.length,
      url: i ? "https://reviews.example.com/harmony" : "https://www.earthlite.com/harmony",
      title: i ? "Independent review" : "Manufacturer" })) }] }] };
}
function setup() {
  const api: any = { responses: { create: vi.fn().mockResolvedValueOnce({ output_text: JSON.stringify({
    query: "Earthlite Harmony DX price reviews US", quote: "Earthlite Harmony DX", question: null }),
    usage: { input_tokens: 40, output_tokens: 20 }, status: "completed" }).mockResolvedValueOnce(result()) } };
  const meter = { reserve: vi.fn(async () => "r"), settle: vi.fn(async () => {}) }, charge = vi.fn(async () => {});
  return { api, meter, charge, run: () => new WebAssistant(api).run(task, meter, charge, new AbortController().signal) };
}
describe("public source-backed internet helper", () => {
  it("shows provider citations inline and as clickable source list, with freshness warning", async () => {
    const f = setup(), r = await f.run();
    expect(r.sources?.length).toBe(2); expect(r.text).toContain("[1](https://www.earthlite.com/harmony)");
    expect(r.text).toContain("Цена/наличие могут измениться");
    expect(f.charge.mock.calls).toEqual([["attempt"], ["reported", 1]]);
    expect(f.meter.settle).toHaveBeenCalledTimes(2);
    const body = f.api.responses.create.mock.calls[1][0];
    expect(body.input).toEqual([{ role: "user", content: "Earthlite Harmony DX price reviews US" }]);
    expect(body.max_tool_calls).toBe(4); expect(body.tools).toHaveLength(1);
  });
  it("rejects local URLs and credentials/private identifiers", () => {
    for (const s of ["https://127.0.0.1/a", "https://localhost./", "https://u:p@site.com/", "javascript:alert(1)", "https://box.local/"]) expect(publicSourceUrl(s)).toBeUndefined();
    for (const s of ["lookup a@example.com", "call +1 555 010 0123", "VIN 1HGCM82633A004352", "41.978600, -87.904800"])
      expect(() => publicSearchQuery(s)).toThrow("WEB_PRIVATE_QUERY");
  });
  it("never accepts model prose or fake links without actual citation annotations", () => {
    const r = result(); (r.output[1] as any).content[0].annotations = [];
    expect(() => searchEvidence(r)).toThrow("WEB_NO_CITATIONS");
  });
  it("removes non-provider links and escapes raw HTML even alongside real citations", () => {
    const r = result(), part = (r.output[1] as any).content[0];
    part.text += ' [bad](javascript:alert(1)) [internal](/api/call) <a href="https://evil.example.com/">bad</a>';
    const rendered = searchEvidence(r).text;
    expect(rendered).not.toContain("](javascript:"); expect(rendered).not.toContain("](/api/");
    expect(rendered).not.toContain("<a"); expect(rendered).toContain("[1](https://www.earthlite.com/harmony)");
  });
  it("does not claim search succeeded if the tool did not complete", async () => {
    const f = setup(), r = result(); r.output.shift();
    f.api.responses.create.mockReset().mockResolvedValueOnce({ output_text: JSON.stringify({
      query: "Earthlite Harmony DX", quote: "Earthlite Harmony DX", question: null }), usage: { input_tokens: 1, output_tokens: 1 } })
      .mockResolvedValueOnce(r);
    await expect(f.run()).rejects.toThrow("WEB_SEARCH_NOT_COMPLETED");
    expect(f.charge).toHaveBeenLastCalledWith("reported", 0);
  });
  it("records unknown tool spend on failure without retrying or inventing sources", async () => {
    const f = setup(); f.api.responses.create.mockReset().mockResolvedValueOnce({ output_text: JSON.stringify({
      query: "Earthlite Harmony DX", quote: "Earthlite Harmony DX", question: null }), usage: { input_tokens: 1, output_tokens: 1 } })
      .mockRejectedValueOnce(Error("network"));
    await expect(f.run()).rejects.toThrow("network");
    expect(f.charge).toHaveBeenLastCalledWith("unknown", undefined);
    expect(f.api.responses.create).toHaveBeenCalledTimes(2);
    expect(f.meter.settle).toHaveBeenCalledTimes(2);
  });
  it("includes hosted search fees separately even when native seconds are unknown", () => {
    const r = voiceCost({ state: "unknown", agent_id: "hintfox-live-v1", max_seconds: 60, created_at: new Date(),
      evidence: { providerAttempted: true, webRequests: { one: { microUsd: 20000 } } } });
    expect(r.estimated).toBeGreaterThanOrEqual(20000);
  });
  it("records actual hosted search count when OpenAI emits more than max_tool_calls web_search_call items", async () => {
    const query = vi.fn(async () => ({ rowCount: 1, rows: [] }));
    const store = new AssistantStore({ query } as any);
    const c: any = { id: "m1", user: "u1", conversation: "c1", session: "chat:c1", generation: 1 };
    await store.webCharge(c, "reported", 6);
    const payload = JSON.parse((query.mock.calls[0] as any)[1][3]);
    expect(payload.calls).toBe(6);
    expect(payload.microUsd).toBe(60000);
    expect(payload.exceededMaxCalls).toBe(true);
    await expect(store.webCharge(c, "reported", -1)).rejects.toThrow("WEB_UNPRICED_CALLS");
    await expect(store.webCharge(c, "reported", 1.5)).rejects.toThrow("WEB_UNPRICED_CALLS");
  });
});
