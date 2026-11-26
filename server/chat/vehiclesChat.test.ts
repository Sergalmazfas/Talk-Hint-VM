import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", () => ({ default: class { responses = { create: mocks.create }; } }));
import { ResponsesChatProvider } from "./provider";
import { ChatService } from "./service";
import { VehicleSearch } from "./vehicles";

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
it.each(["not-offered", "voice", "answer-only"])("rejects unsolicited search in %s", async mode => {
  vi.stubEnv("OPENAI_API_KEY", "offline-fixture");
  const search = vi.fn();
  mocks.create.mockImplementation(() => ({ withResponse: async () => ({
    data: (async function* () {
      yield { type: "response.output_item.done", item: {
        type: "function_call", name: "search_vehicles", call_id: "bad", arguments: "{}",
      } };
    })(),
  }) }));
  const p = new ResponsesChatProvider({ available: () => false } as any);
  await expect((async () => {
    for await (const _ of p.generate([], [], new AbortController().signal, undefined, undefined, mode === "voice",
      { language: "ru", answerOnly: mode === "answer-only", vehicleSearch: mode === "not-offered" ? undefined : search })) { /* consume */ }
  })()).rejects.toThrow(mode === "answer-only" ? "ANSWER_ONLY_ACTION_REJECTED" : "VEHICLES_FORBIDDEN");
  expect(mocks.create.mock.calls[0][0].tools.some((t: any) => t.name === "search_vehicles")).toBe(false);
  expect(search).not.toHaveBeenCalled();
});
it.each(["owner", "ordinary", "other-admin", "unavailable"])(
  "complete existing chat pipeline: %s (all providers stubbed)", async mode => {
    vi.stubEnv("OPENAI_API_KEY", "offline-fixture");
    const user = mode === "unavailable" ? "owner" : mode;
    const conversation = randomUUID(), reply = randomUUID();
    const query = { make: "BMW", model: "X5", condition: "new", state: "FL" };
    const transport = { search: vi.fn(async () => {
      if (mode === "unavailable") throw Error("private provider diagnostic");
      return { listings: [{ ...query, price: 72900, vin: "FIXTURE-VIN", dealer: "Fixture dealer",
        phone: "+15555550123", url: "https://example.com/fixture" }], incompleteCoverage: true, coverageNote: "Partial fixture" };
    }) };
    const saved: any[] = [];
    const repo = {
      accept: async () => ({ created: true, message: { sequence: 1 }, reply: { id: reply, status: "queued" } }),
      claim: async () => true,
      messages: async () => ({ messages: [{ id: randomUUID(), role: "user", status: "complete", sequence: 1,
        text: "Найди новый BMW X5 строго во Флориде" }] }),
      save: async (...args: any[]) => { saved.push(args); },
    };
    let round = 0;
    mocks.create.mockImplementation((body: any) => ({ withResponse: async () => ({
      data: (async function* () {
        const offered = body.tools.some((t: any) => t.name === "search_vehicles");
        if (++round === 1 && offered) {
          const call = { type: "function_call", name: "search_vehicles", call_id: "fixture", arguments: JSON.stringify(query) };
          yield { type: "response.output_item.done", item: call };
          yield { type: "response.completed", response: { output: [call] } };
        } else {
          const output = body.input.findLast((x: any) => x.type === "function_call_output");
          const text = output ? output.output : "Поиск автомобилей недоступен для этой учётной записи.";
          yield { type: "response.output_text.delta", delta: text };
          yield { type: "response.completed", response: {} };
        }
      })(),
    }) }));
    const svc = new ChatService(repo as any, new ResponsesChatProvider({ available: () => false } as any), {} as any);
    svc.vehicles = new VehicleSearch(async id => ({ id, role: id === "other-admin" ? "admin" : "user" }),
      transport, { decision: async id => id === "owner" ? "granted" : undefined }, () => "development");
    await svc.send(user, conversation, { text: "BMW X5", attachmentIds: [], language: "ru",
      clientRequestId: randomUUID() } as any, mode === "other-admin");
    await vi.waitFor(() => expect(saved.some(x => x[3] === "complete")).toBe(true));
    const final = saved.findLast(x => x[3] === "complete");
    expect(final.slice(0, 2)).toEqual([user, reply]);
    if (mode === "owner") {
      expect(final[2]).toContain("FIXTURE-VIN");
      expect(final[2]).toContain("72900");
      expect(final[2]).toContain("incompleteCoverage");
      expect(transport.search).toHaveBeenCalledOnce();
    } else if (mode === "unavailable") {
      expect(final[2]).toContain("VEHICLES_UNAVAILABLE");
      expect(final[2]).not.toContain("private provider");
      expect(transport.search).toHaveBeenCalledOnce();
    } else expect(transport.search).not.toHaveBeenCalled();
  });
