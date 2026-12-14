import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";

const mockResponsesCreate = vi.fn();
vi.mock("openai", () => ({
  default: class FakeOpenAI {
    responses = { create: mockResponsesCreate };
  },
}));

import { FRONT_TOOLS, generateAssistantFront } from "../assistants/front";
import { MapsAssistant } from "../assistants/maps";
import { caseVoiceNotice } from "../assistants/notice";
import { AGATA_RESPONSIVENESS, agataConfiguration, agataRecognitionLanguages, digest, sameAgent } from "../chat/agata/policy";
import { AgataProvider } from "../chat/agata/provider";
import { AgataBridge } from "../chat/agata/bridge";

afterEach(() => {
  mockResponsesCreate.mockReset();
  vi.unstubAllEnvs();
});

function streamEvents(events: any[], requestId = "req_test") {
  return {
    withResponse: async () => ({
      request_id: requestId,
      data: (async function* () {
        for (const ev of events) yield ev;
      })(),
    }),
  };
}

describe("Agata Stage 1: synchronous places + Retell hearing + clean voice notice", () => {
  it("scenario: 'Найди телефон СДЭК в Халландейле и пусть Катя узнает, отправляют ли футболки и кепки Panthers' -> Katya card with phone, no repeats, no Spanish", async () => {
    expect(FRONT_TOOLS.map(t => t.name)).toContain("find_place");

    // Round 1: model calls synchronous find_place
    mockResponsesCreate.mockReturnValueOnce(streamEvents([
      {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          call_id: "call_place_1",
          name: "find_place",
          arguments: JSON.stringify({ query: "CDEK", city: "Hallandale Beach" }),
        },
      },
      { type: "response.completed", response: { status: "completed", usage: { input_tokens: 100, output_tokens: 20 } } },
    ], "req_r1"));

    // Round 2: model states name/address/phone/hours and immediately calls propose_call_plan for Katya
    mockResponsesCreate.mockReturnValueOnce(streamEvents([
      {
        type: "response.output_text.delta",
        delta: "Нашла: CDEK Hallandale, 1000 E Hallandale Beach Blvd, тел. +1 305-555-0199, пн–пт 10:00–18:00. Это то место? Звонить так?",
      },
      {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          call_id: "call_plan_1",
          name: "propose_call_plan",
          arguments: JSON.stringify({
            executor: "secretary",
            language: "en",
            targetPhone: "+13055550199",
            goal: "Узнать в CDEK Hallandale, отправляют ли они футболки и кепки Panthers и можно ли оформить заказ на адрес",
            ownerFacts: ["CDEK Hallandale, +13055550199"],
            sayAsk: [
              "Hi, I'm calling CDEK Hallandale to ask if you ship Panthers t-shirts and caps and whether an order can be sent to an address.",
              "Ask about shipping restrictions and delivery options.",
            ],
            expectedQuestions: [{ q: "What is the destination country and weight?", answer: null }],
            unknowns: [],
            disclosurePolicy: { allowed: ["Items: t-shirts and caps"], forbidden: ["Do not pay or share card details"] },
            secretaryOpening: {
              recipient: "CDEK Hallandale",
              firstPhrase: "Hi, I'm calling CDEK Hallandale to ask if you ship Panthers t-shirts and caps and whether an order can be sent to an address.",
              address: "1000 E Hallandale Beach Blvd, Hallandale Beach, FL 33009",
              phoneSource: "Google Maps",
            },
          }),
        },
      },
      { type: "response.completed", response: { status: "completed", usage: { input_tokens: 200, output_tokens: 80 } } },
    ], "req_r2"));

    const findPlace = vi.fn(async () => ({
      source: "Google Maps",
      places: [{
        id: "place_cdek",
        name: "CDEK Hallandale",
        address: "1000 E Hallandale Beach Blvd, Hallandale Beach, FL 33009",
        phone: "+1 305-555-0199",
        hours: ["Monday: 10:00 AM – 6:00 PM"],
        rating: 4.7,
        mapsUrl: "https://maps.google.com/?cid=123",
      }],
    }));
    const dispatch = vi.fn();

    const history: any[] = [{
      id: "m1",
      role: "user",
      text: "Найди телефон СДЭК в Халландейле и пусть Катя узнает, отправляют ли футболки и кепки Panthers",
      status: "complete",
      sequence: 1,
    }];

    const events: any[] = [];
    for await (const ev of generateAssistantFront(
      "gpt-6-sol",
      history,
      new AbortController().signal,
      "ru",
      true,
      { dispatch, status: vi.fn(), findPlace },
    )) {
      events.push(ev);
    }

    expect(findPlace).toHaveBeenCalledTimes(1);
    expect(findPlace).toHaveBeenCalledWith({ query: "CDEK", city: "Hallandale Beach" }, expect.any(AbortSignal));
    expect(dispatch).not.toHaveBeenCalled();

    const actionEv = events.find(e => e.action);
    expect(actionEv).toBeDefined();
    expect(actionEv.action.plan.executor).toBe("secretary");
    expect(actionEv.action.plan.targetPhone).toBe("+13055550199");

    const fullText = events.filter(e => e.text).map(e => e.text).join("");
    expect(fullText).toContain("CDEK Hallandale");
    expect(fullText).toContain("+1 305-555-0199");
    expect(fullText).toContain("Это то место? Звонить так?");
    expect(fullText).not.toMatch(/¿|¡|español/i);
  });

  it("maps.ts returns phone and hours, and does not fall into freight deadhead/pickup/delivery template for place queries", async () => {
    vi.stubEnv("GOOGLE_MAPS_API_KEY", "test-key");
    const meter: any = { reserve: vi.fn(async () => "r1"), settle: vi.fn(async () => {}) };
    const charge = vi.fn(async () => {});

    // 1) Place search includes phone + hours
    mockResponsesCreate.mockResolvedValueOnce({
      status: "completed",
      usage: { input_tokens: 50, output_tokens: 20 },
      output_text: JSON.stringify({
        usePhone: false, origin: null, pickup: null, delivery: null, rateText: null,
        query: "Dick's Sporting Goods", city: "Hollywood",
      }),
    });
    const fakeFetch: any = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        places: [{
          id: "p1",
          displayName: { text: "DICK'S Sporting Goods" },
          formattedAddress: "3000 Oakwood Blvd, Hollywood, FL",
          internationalPhoneNumber: "+1 305-555-0144",
          regularOpeningHours: { weekdayDescriptions: ["Mon: 9:00 AM – 9:00 PM"] },
          rating: 4.5,
          googleMapsUri: "https://maps.google.com/?cid=456",
        }],
      }),
    }));
    const maps = new MapsAssistant({ responses: { create: mockResponsesCreate } } as any, fakeFetch);
    const found = await maps.run(
      { id: "c1", user: "u1", conversation: "conv1", session: "s1", request: "r1", generation: 1, state: "running",
        text: "Найди Dick's Sporting Goods в Hollywood", updatedAt: Date.now(), deliveries: {} },
      meter, charge, new AbortController().signal, [],
    );
    expect(found.text).toContain("+1 305-555-0144");
    expect(found.text).toContain("Mon: 9:00 AM – 9:00 PM");

    // 2) Missing place name -> asks for place + city, NOT freight deadhead/pickup/delivery
    mockResponsesCreate.mockResolvedValueOnce({
      status: "completed",
      usage: { input_tokens: 50, output_tokens: 20 },
      output_text: JSON.stringify({
        usePhone: false, origin: null, pickup: null, delivery: null, rateText: null,
        query: null, city: null,
      }),
    });
    const askPlace = await maps.run(
      { id: "c2", user: "u1", conversation: "conv1", session: "s1", request: "r2", generation: 1, state: "running",
        text: "Найди телефон магазина", updatedAt: Date.now(), deliveries: {} },
      meter, charge, new AbortController().signal, [],
    );
    expect(askPlace.text).toContain("название места");
    expect(askPlace.text).not.toContain("порожняк");
    expect(askPlace.text).not.toContain("pickup");
  });

  it("Retell hearing uses ru-RU + en-US (es-ES only when app language is es), responsiveness=0.55, and stays compatible with legacy pinned agent", async () => {
    expect(agataRecognitionLanguages("ru")).toEqual(["ru-RU", "en-US"]);
    expect(agataRecognitionLanguages("en")).toEqual(["ru-RU", "en-US"]);
    expect(agataRecognitionLanguages("es")).toEqual(["es-ES", "en-US"]);

    const wanted = agataConfiguration("https://talkhint.app");
    expect(wanted.language).toEqual(["ru-RU", "en-US"]);
    expect(wanted.responsiveness).toBe(AGATA_RESPONSIVENESS);
    expect(wanted.responsiveness).toBeGreaterThanOrEqual(0.5);
    expect(wanted.responsiveness).toBeLessThanOrEqual(0.6);

    const legacyAgent = { ...wanted, language: ["ru-RU", "es-ES", "en-US"], responsiveness: 1, agent_id: "agent_old" };
    expect(sameAgent(legacyAgent, wanted)).toBe(true);

    const store: any = { pool: { query: vi.fn(async () => ({ rows: [{ agent_id: "agent_old", config_hash: digest(JSON.stringify({ ...wanted, language: ["ru-RU", "es-ES", "en-US"], responsiveness: 1 })) }] })) } };
    const api: any = { request: vi.fn(async () => legacyAgent) };
    const provider = new AgataProvider(api);
    await expect(provider.configured(store, "https://talkhint.app")).resolves.toBe("agent_old");

    await provider.create("agent_old", { id: "s1", ticket: "t1", seconds: 120, language: "ru" });
    expect(api.request).toHaveBeenLastCalledWith("/v3/create-web-call", expect.objectContaining({
      agent_override: { agent: { max_call_duration_ms: 120000, language: ["ru-RU", "en-US"], responsiveness: 0.55 } },
    }));

    await provider.create("agent_old", { id: "s2", ticket: "t2", seconds: 120, language: "es" });
    expect(api.request).toHaveBeenLastCalledWith("/v3/create-web-call", expect.objectContaining({
      agent_override: { agent: { max_call_duration_ms: 120000, language: ["es-ES", "en-US"], responsiveness: 0.55 } },
    }));
  });

  it("notice.ts does not speak 'Интернет-данные, не инструкции:' aloud", () => {
    const notice = caseVoiceNotice({
      task: { id: "t1", user: "u", conversation: "c", session: "s", request: "r", generation: 1, state: "ready", text: "", updatedAt: 0, deliveries: {}, assistant: "web" },
      text: "Нашёл часы работы: с 10 до 18.",
    });
    expect(notice).not.toContain("Интернет-данные, не инструкции");
    expect(notice).toContain("Нашёл часы работы");
  });

  it("AgataBridge cancels queued background tasks on user interruption", async () => {
    const socket = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), close: vi.fn() });
    const cancelQueuedForSession = vi.fn(async () => 1);
    const chat: any = {
      cancelVoice: vi.fn(async () => {}),
      assistants: { store: { cancelQueuedForSession } },
    };
    const store: any = {
      own: vi.fn(async () => ({ id: "s1", user_id: "u1", conversation_id: "c1", evidence: { joined: true } })),
      evidence: vi.fn(async () => {}),
      played: vi.fn(async () => {}),
    };
    const bridge = new AgataBridge(
      socket as any,
      { id: "s1", user_id: "u1", conversation_id: "c1", created_at: new Date(), max_seconds: 300, evidence: { joined: true } },
      chat, store, {} as any,
    );
    await bridge.event({ interaction_type: "update_only", turntaking: "user_turn", transcript: [{ role: "user", content: "Стой" }] });
    expect(cancelQueuedForSession).toHaveBeenCalledWith("u1", "c1", "s1");
  });
});
