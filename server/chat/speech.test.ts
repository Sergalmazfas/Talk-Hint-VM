import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { once, EventEmitter } from "node:events";
import express from "express";
import { ChatSpeech, CHAT_SPEECH_MODEL, CHAT_SPEECH_SELECTED_VOICE,
  speechInput, readAloudInput, latencyInput, isChatVoiceOwner } from "./speech";
import { voiceDay, VOICE_DAILY_MICRO_USD, VOICE_MICRO_USD_PER_CHAR } from "./voiceBudget";

afterEach(() => vi.unstubAllEnvs());
const owner = "owner@example.invalid", voice = "test-premade-voice";
const input = { requestId: "11111111-1111-4111-8111-111111111111", offset: 0, length: 6 };
function fixture(row: any = { text: "Hello! Still streaming.", status: "generating" }, fetcher = vi.fn()) {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("BENCHMARK_ADMIN_EMAILS", owner);
  vi.stubEnv("ELEVENLABS_API_KEY", "test-value-not-a-real-key");
  const db = { query: vi.fn().mockResolvedValue({ rows: row ? [row] : [] }) };
  const service = new ChatSpeech(db as any, fetcher, voice);
  vi.spyOn(service.budget, "reserve").mockResolvedValue();
  vi.spyOn(service.budget, "record").mockResolvedValue();
  vi.spyOn(service.budget, "notifyIfNeeded").mockResolvedValue();
  return { db, service, fetcher };
}
describe("Owner-only Flash, no paid requests in tests", () => {
  it("offers a separate read-aloud manifest for complete OLD saved answers without generating audio", async () => {
    const {service,db,fetcher}=fixture({text:"hello ".repeat(300),status:"complete"});
    const manifest=await service.readAloudManifest("u",owner,"c","r");
    expect(manifest.segments.length).toBeGreaterThan(1);
    expect(db.query.mock.calls[0][0]).not.toContain("interval");
    expect(db.query.mock.calls[0][0]).toContain("documentHidden");
    expect(db.query.mock.calls[0][0]).toContain("agataSuperseded");
    expect(db.query.mock.calls[0][0]).toContain("visibility");
    expect(service.budget.reserve).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not accept arbitrary text or a missing playback ID on the new API", () => {
    expect(readAloudInput.safeParse({...input,playbackId:input.requestId}).success).toBe(true);
    expect(readAloudInput.safeParse({...input,text:"injected",playbackId:input.requestId}).success).toBe(false);
    expect(readAloudInput.safeParse(input).success).toBe(false);
  });
  it("does not read interrupted/partial saved answers and can disable only read-aloud", async () => {
    const {service,fetcher}=fixture({text:"partial",status:"interrupted"});
    await expect(service.readAloudManifest("u",owner,"c","r")).rejects.toThrow("VOICE_REPLY_INTERRUPTED");
    vi.stubEnv("CHAT_READ_ALOUD_ENABLED","false");
    await expect(service.readAloudManifest("u",owner,"c","r")).rejects.toThrow("READ_ALOUD_DISABLED");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("budgets normalized read-aloud under an exclusive playback session, not the legacy voice resource", async () => {
    const {service,fetcher}=fixture({text:"PO: 00189",status:"complete"},vi.fn(async()=>new Response(null,{status:422})));
    const res=Object.assign(new EventEmitter(),{writableFinished:false});
    await expect(service.stream("u",owner,"c","r",{...input,length:9,playbackId:input.requestId},res as any,"read_aloud"))
      .rejects.toThrow("CHAT_SPEECH_HTTP_422");
    expect(service.budget.reserve).toHaveBeenCalledWith("u",input.requestId,`read-aloud:r:${input.requestId}`,0,
      "PO: zero zero one eight nine",voice,true);
    vi.mocked(service.budget.reserve).mockRejectedValue(Error("READ_ALOUD_BUSY"));
    await expect(service.stream("u",owner,"c","r",{...input,length:9,playbackId:input.requestId},res as any,"read_aloud"))
      .rejects.toThrow("READ_ALOUD_BUSY");
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("pins Flash and keeps every live voice off before the owner's choice", async () => {
    expect(CHAT_SPEECH_MODEL).toBe("eleven_flash_v2_5");
    expect(CHAT_SPEECH_SELECTED_VOICE).toBe("EXAVITQu4vr4xnSDxMaL");
    const { db, fetcher } = fixture();
    const service = new ChatSpeech(db as any, fetcher, null);
    expect(service.capabilities().available).toBe(false);
    await expect(service.stream("u", owner, "c", "r", input, {} as any)).rejects.toThrow("VOICE_NOT_SELECTED");
    expect(fetcher).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });
  it("does not grant another admin/client the owner's access", async () => {
    const { service, fetcher } = fixture();
    expect(isChatVoiceOwner(owner)).toBe(true);
    vi.stubEnv("BENCHMARK_ADMIN_EMAILS", `${owner},another@example.invalid`);
    expect(isChatVoiceOwner(owner)).toBe(false);
    await expect(service.stream("u", owner, "c", "r", input, {} as any)).rejects.toThrow("VOICE_OWNER_ONLY");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("checks owned, recent voice-turn storage before reserving or generating", async () => {
    const { service, db, fetcher } = fixture(null);
    await expect(service.stream("other", owner, "c", "r", input, {} as any)).rejects.toThrow("NOT_FOUND");
    expect(db.query.mock.calls[0][0]).toContain("a.user_id=$2");
    expect(db.query.mock.calls[0][0]).toContain("u.usage->>'mode'='voice'");
    expect(service.budget.reserve).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects client-provided text, voice, model and excessive slices", () => {
    expect(speechInput.safeParse(input).success).toBe(true);
    for (const extra of [{ text: "other" }, { model: "eleven_multilingual_v2" }, { voice: "x" }, { length: 601 }])
      expect(speechInput.safeParse({ ...input, ...extra }).success).toBe(false);
  });
  it("does not bypass the budget or retry after a reservation error", async () => {
    const { service, fetcher } = fixture();
    vi.mocked(service.budget.reserve).mockRejectedValue(Error("VOICE_DAILY_BUDGET_REACHED"));
    await expect(service.stream("u", owner, "c", "r", input, {} as any)).rejects.toThrow("VOICE_DAILY_BUDGET_REACHED");
    expect(fetcher).not.toHaveBeenCalled();
    expect(service.budget.notifyIfNeeded).toHaveBeenCalledOnce();
  });
  it("normalizes and reserves before production speech; never changes stored prices", async () => {
    const row = { text: "Price $189.", status: "generating", user_text: "Check the price" };
    const { service, fetcher } = fixture(row, vi.fn(async () => new Response(null, { status: 422 })));
    vi.stubEnv("NODE_ENV", "production");
    const res = Object.assign(new EventEmitter(), { writableFinished: false });
    await expect(service.stream("u", owner, "c", "r", { ...input, length: 11 }, res as any))
      .rejects.toThrow("CHAT_SPEECH_HTTP_422");
    expect(service.budget.reserve).toHaveBeenCalledWith("u", input.requestId, "r", 0,
      "Price one hundred eighty nine dollars.", voice);
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({
      model_id: "eleven_flash_v2_5", language_code: "en", apply_text_normalization: "off",
      text: "Price one hundred eighty nine dollars.",
    });
    expect(row.text).toBe("Price $189.");
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it("production non-owner and missing key fail before storage/provider calls", async () => {
    const { service, db, fetcher } = fixture();
    vi.stubEnv("NODE_ENV", "production");
    await expect(service.stream("u", "other@example.invalid", "c", "r", input, {} as any)).rejects.toThrow("VOICE_OWNER_ONLY");
    vi.stubEnv("ELEVENLABS_API_KEY", "");
    await expect(service.stream("u", owner, "c", "r", input, {} as any)).rejects.toThrow("ELEVENLABS_KEY_MISSING");
    expect(db.query).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
  });
  it("passes the first PCM bytes before upstream completion and cancels upstream on disconnect", async () => {
    let upstreamSignal: AbortSignal | undefined;
    const upstream = vi.fn(async (_url: string, options: RequestInit) => {
      upstreamSignal = options.signal as AbortSignal;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]));
          upstreamSignal!.addEventListener("abort", () => controller.error(Error("aborted")), { once: true });
        },
      }), { headers: { "request-id": "test-request", "character-cost": "6" } });
    });
    const { service } = fixture(undefined, upstream as any);
    vi.stubEnv("NODE_ENV", "production");
    const app = express();
    app.use(express.json());
    app.post("/", (req, res) => {
      service.stream("u", owner, "c", "r", input, res).catch(() => res.destroy());
    });
    const server = createServer(app).listen(0, "127.0.0.1");
    await once(server, "listening");
    const abort = new AbortController();
    try {
      const address = server.address() as any;
      const response = await fetch(`http://127.0.0.1:${address.port}`, { method: "POST", signal: abort.signal });
      expect(response.headers.get("x-voice-format")).toBe("pcm_s16le_24000_mono");
      expect(Array.from((await response.body!.getReader().read()).value!)).toEqual([1, 2, 3, 4]);
      expect(upstreamSignal?.aborted).toBe(false);
      expect(JSON.parse(upstream.mock.calls[0][1].body as string)).toMatchObject({ text: "Hello!", model_id: CHAT_SPEECH_MODEL });
      abort.abort();
      await vi.waitFor(() => expect(upstreamSignal?.aborted).toBe(true));
      expect(upstream).toHaveBeenCalledOnce();
      expect(service.budget.record).toHaveBeenCalledWith(input.requestId, "interrupted_charge_reserved",
        "test-request", "6", expect.any(Number));
    } finally { abort.abort(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); }
  });
  it("uses Chicago day boundaries, $5 ceiling and conservative reservations", () => {
    expect(voiceDay(new Date("2026-11-12T05:59:59Z"))).toBe("2026-11-11");
    expect(voiceDay(new Date("2026-11-12T06:00:00Z"))).toBe("2026-11-12");
    expect(VOICE_DAILY_MICRO_USD).toBe(5_000_000);
    expect(VOICE_MICRO_USD_PER_CHAR).toBe(80);
  });
  it("accepts only per-turn finite device measurements, not synthetic transcript or averages", () => {
    expect(latencyInput.safeParse({ ...input, medianMs: 100 }).success).toBe(false);
  });
});
