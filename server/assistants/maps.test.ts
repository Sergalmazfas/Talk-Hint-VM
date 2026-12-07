import { describe, it, expect, vi, afterEach } from "vitest";
import { MapsAssistant, mileage, usdCents } from "./maps";
import { VoicePhoneContexts } from "./phoneContext";
import { voiceCost } from "../chat/voiceMonthly";
afterEach(() => vi.unstubAllEnvs());
const context = (at = Date.now()) => ({ localTime: new Date(at).toISOString(), timeZone: "America/Chicago",
  location: { latitude: 41.9, longitude: -87.6, accuracyMeters: 20, capturedAt: new Date(at).toISOString() } });
function fixture(patch = {}) {
  vi.stubEnv("GOOGLE_MAPS_API_KEY", "offline-synthetic");
  const task: any = { id: "case", generation: 1, user: "u", conversation: "c", session: "s",
    text: "Отсюда до Pickup A, delivery B, ставка 2000 USD; порожняк и $/майл" };
  const input = { usePhone: true, origin: null, pickup: "Pickup A", delivery: "delivery B",
    rateText: "2000 USD", query: null, city: null, ...patch };
  const api: any = { responses: { create: vi.fn(async () => ({ status: "completed", output_text: JSON.stringify(input),
    usage: { input_tokens: 20, output_tokens: 30 } })) } };
  const net: any = vi.fn(async (_url: any, _options: any) => new Response(JSON.stringify({ routes: [{ distanceMeters: 160934.4 }] })));
  const phones = new VoicePhoneContexts(), meter = { reserve: vi.fn(async () => "round"), settle: vi.fn() },
    charge = vi.fn(async (_key: string, _cost: number, _state: string) => {});
  return { task, input, api, net, phones, meter, charge, helper: new MapsAssistant(api, net, phones) };
}
describe("maps helper: road sources and code math", () => {
  it("calculates both rates from unrounded road meters", () => {
    expect(mileage(100000, 160934.4, 804672)).toMatchObject({ deadheadMiles: 100, loadedMiles: 500, totalMiles: 600, loadedRate: 2 });
    expect(mileage(100000, 160934.4, 804672).allRate).toBeCloseTo(1.6666666667);
    expect(usdCents("$1,850.01")).toBe(185001); expect(usdCents("1850 USD")).toBe(185000);
    for (const s of ["0", "-1", "1,50", "NaN", "100 EUR"]) expect(() => usdCents(s)).toThrow();
    expect(() => mileage(100, 0, 0)).toThrow();
  });
  it("never reuses another owner/conversation/session or stale location; revocation clears it", () => {
    const p = new VoicePhoneContexts(); p.put("u", "c", "s", context());
    expect(p.get("u", "c", "s")?.location).toBeDefined();
    for (const ids of [["other", "c", "s"], ["u", "other", "s"], ["u", "c", "other"]])
      expect(p.get(ids[0], ids[1], ids[2])).toBeUndefined();
    expect(p.get("u", "c", "s", Date.now() + 121000)).toBeUndefined();
    p.put("u", "c", "s", context()); p.put("u", "c", "s", { localTime: new Date().toISOString(), timeZone: "UTC" });
    expect(p.get("u", "c", "s")?.location).toBeUndefined();
  });
  it("asks for the starting point instead of fabricating GPS or driving miles", async () => {
    const f = fixture(), r = await f.helper.run(f.task, f.meter, f.charge, new AbortController().signal);
    expect(r.question).toBe(true); expect(f.net).not.toHaveBeenCalled(); expect(f.charge).not.toHaveBeenCalled();
  });
  it("uses opted-in fresh phone coordinates for deadhead and exact source addresses for loaded", async () => {
    const f = fixture(); f.phones.put("u", "c", "s", context());
    const r = await f.helper.run(f.task, f.meter, f.charge, new AbortController().signal);
    expect(r.question).toBe(false); expect(r.calculated?.loadedRate).toBe(20);
    expect(f.net).toHaveBeenCalledTimes(2); expect(f.charge.mock.calls.map(c => c[2])).toEqual(["attempt", "reported", "attempt", "reported"]);
    const first = JSON.parse(f.net.mock.calls[0][1].body); expect(first.origin.location.latLng.latitude).toBe(41.9);
    expect(r.text).toContain("НЕ проверка"); expect(r.text).toContain("Google Routes");
  });
  it("rejects invented addresses before the first Maps request", async () => {
    const f = fixture({ origin: "invented city" });
    await expect(f.helper.run(f.task, f.meter, f.charge, new AbortController().signal)).rejects.toThrow("MAPS_UNGROUNDED_INPUT");
    expect(f.net).not.toHaveBeenCalled();
  });
  it("searches an explicit city without silently biasing results to phone GPS; voice gets readable facts", async () => {
    const f = fixture({ query: "Pickup A", city: "Chicago" }); f.task.text += " Chicago";
    f.phones.put("u", "c", "s", context());
    f.net.mockResolvedValue(new Response(JSON.stringify({ places: [{ displayName: { text: "Public Museum" },
      formattedAddress: "Public address", rating: 4.5 }] })));
    const r = await f.helper.run(f.task, f.meter, f.charge, new AbortController().signal);
    expect(r.text).toContain("Public Museum"); expect(r.text).toContain("Public address");
    expect(JSON.parse(f.net.mock.calls[0][1].body).locationBias).toBeUndefined();
    expect(f.charge.mock.calls[0][1]).toBe(35000);
  });
  it("keeps fees and token estimates when native usage is unknown, without a money gate", () => {
    const row = { state: "ended", agent_id: "hintfox-live-v1", max_seconds: 300,
      created_at: new Date(0), ended_at: new Date(60000), evidence: { providerAttempted: true,
        tableContainers: { c: { microUsd: 30000 } }, mapRequests: { a: { microUsd: 5000 } } } };
    expect(voiceCost(row).estimated).toBe(85000);
  });
  it("settles a failed model once and never retries or invents zero usage", async () => {
    const f = fixture(); f.api.responses.create.mockRejectedValue(new Error("offline"));
    await expect(f.helper.run(f.task, f.meter, f.charge, new AbortController().signal)).rejects.toThrow("MAPS_MODEL_UNAVAILABLE");
    expect(f.meter.settle).toHaveBeenCalledOnce(); expect(f.meter.settle.mock.calls[0][1].usage).toBeUndefined();
    expect(f.net).not.toHaveBeenCalled();
  });
});
