// Regressions from the 26.12 Translator call: the owner's translation was
// cancelled by any new sound, and "Speak myself" closed the provider connection.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { buildTranslatorCallNotice } from "../callLab/translatorNotice";
import { storage } from "../storage";
import { OpenAIRealtimeTranslationSession } from "../translation/openaiRealtimeTranslator";
import {
  configureTranslatorDialer,
  configureTranslatorElevenLabsStreamFactory,
  expireTranslatorCall,
  getTranslatorBridgeSnapshot,
  handleTranslatorTwilioStream,
  registerTranslatorCall,
  setTranslatorPassthrough,
  subscribeTranslatorFeed,
} from "../translation/twilioBridge";
import type { RealtimeTranslationConfig, RealtimeTranslationProvider } from "../translation/provider";

class FakeWs extends EventEmitter {
  readyState = 1;
  OPEN = 1;
  bufferedAmount = 0;
  sent: any[] = [];
  send(data: string) {
    const msg = JSON.parse(data);
    this.sent.push(msg);
    // Twilio echoes playback marks once the audio has played.
    if (msg.event === "mark") queueMicrotask(() => this.emit("message", Buffer.from(data)));
  }
  close() { this.readyState = 3; this.emit("close"); }
}

// Provider ids are globally unique, also across a reconnected session.
let unique = 0;

/** The real OpenAI session over a scripted socket: no network, real event handling. */
class ScriptedSession extends OpenAIRealtimeTranslationSession {
  sent: any[] = [];
  closedByUs = false;
  constructor(config: RealtimeTranslationConfig) {
    super(config);
    const self = this as any;
    self.ws = {
      readyState: 1,
      send: (d: string) => this.sent.push(JSON.parse(d)),
      close: () => { this.closedByUs = true; },
      terminate: () => { this.closedByUs = true; },
    };
    self.connected = true;
    self.sendSessionUpdate();
  }
  server(msg: any) { (this as any).handleMessage(msg); }
  count(type: string) { return this.sent.filter(m => m.type === type).length; }
  /** A committed utterance; duration comes only from the provider timestamps. */
  speak(name = `item_${++unique}`, startMs = 1_000, endMs = 3_000) {
    this.server({ type: "input_audio_buffer.speech_started", item_id: name, audio_start_ms: startMs });
    this.server({ type: "input_audio_buffer.speech_stopped", item_id: name, audio_end_ms: endMs });
    this.server({ type: "input_audio_buffer.committed", item_id: name });
    return name;
  }
  stt(item: string, transcript: string) {
    this.server({ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript });
  }
  created(id = `resp_${++unique}`) { this.server({ type: "response.created", response: { id } }); return id; }
  text(id: string, delta: string) { this.server({ type: "response.output_text.delta", response_id: id, delta }); }
  done(id: string, text: string, status = "completed") {
    if (text) this.server({ type: "response.output_text.done", response_id: id, text });
    this.server({ type: "response.done", response: { id, status } });
  }
  answer(text: string) { const id = this.created(); this.text(id, text); this.done(id, text); return id; }
  drop() { const self = this as any; self.connected = false; self.emit({ type: "closed" }); }
}

let seq = 0;
async function startCall() {
  const n = ++seq;
  const sessions: Record<"owner" | "guest", ScriptedSession[]> = { owner: [], guest: [] };
  const provider: RealtimeTranslationProvider = {
    name: "scripted",
    async startSession(cfg) {
      const s = new ScriptedSession(cfg);
      sessions[cfg.sourceLangHint === "ru" ? "owner" : "guest"].push(s);
      return s;
    },
  };
  const tts: Array<{ context: string; text: string }> = [];
  const handlers = new Map<string, any>();
  const buffers = new Map<string, string>();
  configureTranslatorElevenLabsStreamFactory(() => ({
    openContext: (id, _voice, h) => { handlers.set(id, h); },
    sendDelta: (context, text, more) => {
      buffers.set(context, (buffers.get(context) || "") + text);
      if (more) return;
      tts.push({ context, text: buffers.get(context)! });
      handlers.get(context)?.onChunk(Buffer.alloc(160, 0x7f), Date.now());
      handlers.get(context)?.onDone();
    },
    cancelContext: () => {},
    close: () => {},
  }));
  configureTranslatorDialer({ createGuestLeg: async () => ({ sid: `CA_guest_r${n}` }), hangup: async () => {} });
  const id = `recovery-${n}`, ownerCallSid = `CA_owner_r${n}`, ownerId = `owner-r${n}`;
  const feed = new FakeWs();
  subscribeTranslatorFeed(ownerId, feed as any);
  registerTranslatorCall({
    id, ownerId, ownerCallSid, guestNumber: "+15055550100", callerId: "+18005550100",
    baseUrl: "https://example.test", cloneVoiceId: "voice-r", cloneProvider: "elevenlabs", playbackPreference: "text",
  });
  const ownerWs = new FakeWs(), guestWs = new FakeWs();
  for (const [ws, leg, sid] of [[ownerWs, "owner", ownerCallSid], [guestWs, "guest", `CA_guest_r${n}`]] as const) {
    handleTranslatorTwilioStream(ws as any, provider);
    ws.emit("message", Buffer.from(JSON.stringify({
      event: "start",
      start: { streamSid: `MZ_${leg}_${n}`, callSid: sid, customParameters: { translatorCallId: id, translatorLeg: leg } },
    })));
    await vi.advanceTimersByTimeAsync(20);
  }
  return {
    id, ownerId, ownerCallSid, sessions, tts, feed, ownerWs, guestWs,
    get owner() { return sessions.owner.at(-1)!; },
    get guest() { return sessions.guest.at(-1)!; },
    spoken: () => tts.map(t => t.text.trim()),
    ownerAudio: () => ownerWs.emit("message", Buffer.from(JSON.stringify({
      event: "media", media: { payload: Buffer.alloc(160, 0x55).toString("base64") },
    }))),
    passthrough: (on: boolean) => setTranslatorPassthrough(ownerId, ownerCallSid, on),
    tick: (ms = 100) => vi.advanceTimersByTimeAsync(ms),
    end() { ownerWs.close(); guestWs.close(); feed.close(); expireTranslatorCall(id); },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  // Calls here are synthetic: keep the bridge away from the database.
  vi.spyOn(storage, "getCallByCallSid").mockResolvedValue(undefined);
  vi.spyOn(storage, "mergeCallMetadataByCallSid").mockResolvedValue(undefined as any);
  vi.spyOn(storage, "updateCallTranscriptByCallSid").mockResolvedValue(undefined as any);
});
afterEach(() => {
  vi.restoreAllMocks();
  configureTranslatorElevenLabsStreamFactory(undefined);
  vi.useRealTimers();
});

describe("Translator recovery (26.12 call)", () => {
  it("never lets new sound cancel a translation: phrase + noise is delivered whole", async () => {
    const call = await startCall();
    for (const s of [call.owner, call.guest]) {
      const vad = s.sent.find(m => m.type === "session.update").session.audio.input.turn_detection;
      expect(vad).toMatchObject({ create_response: false, interrupt_response: false });
    }
    expect(call.owner.sent[0].session.audio.input.noise_reduction).toBeUndefined();
    const phrase = call.owner.speak();
    const r = call.owner.created();
    call.owner.text(r, "Tomorrow we will ");
    const noise = call.owner.speak("noise", 3_100, 4_200);
    call.owner.stt(noise, "");
    call.owner.text(r, "go to the store.");
    call.owner.done(r, "Tomorrow we will go to the store.");
    call.owner.stt(phrase, "Завтра мы пойдём в магазин.");
    await call.tick();
    expect(call.spoken()).toEqual(["Tomorrow we will go to the store."]);
    expect(call.owner.count("response.cancel")).toBe(0);
    expect(call.owner.count("response.create")).toBe(1);
    call.end();
  });

  it("translates two phrases in a row, one after the other", async () => {
    const call = await startCall();
    call.owner.speak("first");
    const r1 = call.owner.created();
    call.owner.text(r1, "First ");
    call.owner.speak("second");
    expect(call.owner.count("response.create")).toBe(1); // queued, not dropped
    call.owner.text(r1, "phrase.");
    call.owner.done(r1, "First phrase.");
    expect(call.owner.count("response.create")).toBe(2);
    call.owner.answer("Second phrase.");
    await call.tick(500);
    expect(call.spoken()).toEqual(["First phrase.", "Second phrase."]);
    call.end();
  });

  it("pins a queued response to its own turn when later turns are already waiting", async () => {
    const call = await startCall();
    call.owner.speak("a");
    const r = call.owner.created();
    call.owner.speak("b");
    call.owner.speak("c");
    call.owner.done(r, "A.");
    const request = call.owner.sent.filter(m => m.type === "response.create").at(-1);
    expect(request.response.input).toEqual([{ type: "item_reference", id: "b" }]);
    call.end();
  });

  it("'Speak myself' keeps the connection, ignores late events, and the next phrase is translated", async () => {
    const call = await startCall();
    call.owner.speak("running");
    const r = call.owner.created();
    call.owner.text(r, "Half a ");
    call.owner.speak("waiting");
    expect(call.passthrough(true)).toMatchObject({ ok: true, on: true });
    expect(call.owner.closedByUs).toBe(false);
    expect(call.owner.count("input_audio_buffer.clear")).toBe(1);
    expect(call.owner.count("response.cancel")).toBe(1);
    // The cancel lost the race: the cancelled response still completes.
    call.owner.text(r, "sentence.");
    call.owner.done(r, "Half a sentence.");
    call.owner.stt("running", "девять пять четыре, пять пять пять, семь четыре восемь пять");
    await call.tick(1_100);
    call.passthrough(false);
    await call.tick(100);
    call.ownerAudio(); // the microphone feeds the same session again
    call.owner.speak("next");
    call.owner.answer("Next phrase.");
    await call.tick(2_000);
    expect(call.spoken()).toEqual(["Next phrase."]);
    expect(call.sessions.owner).toHaveLength(1);
    expect(getTranslatorBridgeSnapshot(call.id)!.errors).toEqual([]);
    call.end();
  });

  it("cancels a response that was requested but not yet created when the button is pressed", async () => {
    const call = await startCall();
    call.owner.speak("early");
    call.passthrough(true);
    expect(call.owner.count("response.cancel")).toBe(0); // nothing active yet
    const r = call.owner.created();
    expect(call.owner.count("response.cancel")).toBe(1);
    call.owner.done(r, "", "cancelled");
    await call.tick(1_100);
    call.passthrough(false);
    call.ownerAudio();
    call.owner.speak("next");
    call.owner.answer("Next phrase.");
    await call.tick(500);
    expect(call.spoken()).toEqual(["Next phrase."]);
    call.end();
  });

  it("treats a double tap within 300 ms as one switch and never leaves live voice stuck", async () => {
    const call = await startCall();
    call.passthrough(true);
    await call.tick(100); call.passthrough(false);
    await call.tick(100); call.passthrough(true);
    await call.tick(100); expect(call.passthrough(false)).toMatchObject({ ok: true, deferred: true });
    const states = () => call.feed.sent.filter(e => e.type === "passthrough_state").map(e => e.on);
    expect(states()).toEqual([true]);
    expect(call.owner.count("input_audio_buffer.clear")).toBe(1);
    await call.tick(800); // one second after the first press
    expect(states()).toEqual([true, false]);
    call.end();
  });

  it("translates the guest's 'Can you hear me?' although its events arrive all at once", async () => {
    const call = await startCall();
    // Timestamps measured on the real API for this phrase; no audio bytes in between.
    const item = call.guest.speak("hear", 564, 1_920);
    expect(call.guest.count("response.create")).toBe(1);
    call.guest.answer("Вы меня слышите?");
    call.guest.stt(item, "Can you hear me?");
    await call.tick();
    const turn = getTranslatorBridgeSnapshot(call.id)!.turns.find(t => t.leg === "guest")!;
    expect(turn).toMatchObject({ translatedTranscript: "Вы меня слышите?", audioInMs: 1_356, responseStatus: "completed" });
    expect(call.guest.count("response.cancel")).toBe(0);
    call.end();
  });

  it("voices a spoken phone number exactly once, digit by digit", async () => {
    const call = await startCall();
    const item = call.owner.speak();
    call.owner.answer("554-555-7485.");
    await call.tick(300);
    call.owner.stt(item, "девять пять четыре, пять пять пять, семь четыре восемь пять");
    await call.tick(2_500);
    expect(call.tts.map(t => t.text)).toEqual(["nine, five, four.", "five, five, five.", "seven, four, eight, five."]);
    call.end();
  });

  it("does not send response.cancel when no response is active", async () => {
    const call = await startCall();
    const item = call.owner.speak();
    call.owner.answer("Hello.");
    call.owner.stt(item, "Владелец может диктовать номер телефона по цифрам.");
    call.owner.server({ type: "error", error: { code: "response_cancel_not_active" } });
    expect(call.owner.count("response.cancel")).toBe(0);
    expect(call.feed.sent.filter(e => e.type === "error")).toEqual([]);
    call.end();
  });

  it("reconnects once after an unexpected close, then tells the owner", async () => {
    const call = await startCall();
    call.owner.speak("lost");
    const r = call.owner.created();
    call.owner.text(r, "Never finished ");
    call.owner.drop();
    await call.tick();
    expect(call.sessions.owner).toHaveLength(2);
    expect(getTranslatorBridgeSnapshot(call.id)!.errors[0]).toContain("reconnecting");
    call.owner.speak("after");
    call.owner.answer("Back again.");
    await call.tick(500);
    expect(call.spoken()).toEqual(["Back again."]);
    call.owner.drop();
    await call.tick();
    expect(call.sessions.owner).toHaveLength(2);
    const error = call.feed.sent.find(e => e.type === "error");
    expect(error).toMatchObject({ fatal: false });
    expect(error.message).toContain("не восстановился");
    expect(getTranslatorBridgeSnapshot(call.id)!.legCount).toBe(2);
    call.end();
  });

  it("gives up on an unanswered translation after 10 s and translates the next phrase", async () => {
    const call = await startCall();
    call.owner.speak("unanswered");
    call.owner.speak("next");
    await call.tick(9_800);
    expect(call.owner.count("response.create")).toBe(1);
    await call.tick(200);
    expect(call.owner.count("response.create")).toBe(2);
    expect(call.owner.sent).toContainEqual({ type: "conversation.item.delete", item_id: "unanswered" });
    call.owner.answer("Next phrase.");
    await call.tick(500);
    expect(call.spoken()).toEqual(["Next phrase."]);
    call.end();
  });

  it("a response that started and hung does not block the queue or disturb the next one", async () => {
    const call = await startCall();
    call.owner.speak("hung");
    const stuck = call.owner.created();
    call.owner.text(stuck, "Half a ");
    call.owner.speak("next");
    await call.tick(10_000);
    expect(call.owner.sent).toContainEqual({ type: "response.cancel", response_id: stuck });
    const r = call.owner.created();
    call.owner.done(stuck, "Half a sentence.", "cancelled"); // late end of the old one
    call.owner.text(r, "Next phrase.");
    call.owner.done(r, "Next phrase.");
    await call.tick(500);
    expect(call.spoken()).toEqual(["Next phrase."]);
    expect(getTranslatorBridgeSnapshot(call.id)!.errors).toEqual([]);
    call.end();
  });

  it("ignores an answer to a timed-out request that only starts late", async () => {
    const call = await startCall();
    call.owner.speak("slow");
    call.owner.speak("next");
    const request = () => call.owner.sent.filter(m => m.type === "response.create").at(-1).response.metadata;
    const old = request();
    await call.tick(10_000);
    call.owner.server({ type: "response.created", response: { id: "late", metadata: old } });
    call.owner.done("late", "Too late.");
    call.owner.server({ type: "response.created", response: { id: "current", metadata: request() } });
    call.owner.text("current", "Next phrase.");
    call.owner.done("current", "Next phrase.");
    await call.tick(500);
    expect(call.spoken()).toEqual(["Next phrase."]);
    call.end();
  });

  it("keeps watching a request cancelled by 'Speak myself' whose end never arrives", async () => {
    const call = await startCall();
    call.owner.speak("running");
    call.owner.created();
    call.passthrough(true);
    await call.tick(1_100);
    call.passthrough(false);
    call.ownerAudio();
    call.owner.speak("next");
    await call.tick(10_000);
    call.owner.answer("Next phrase.");
    await call.tick(500);
    expect(call.spoken()).toEqual(["Next phrase."]);
    call.end();
  });

  it("drops the oldest unvoiced phrase when a ninth arrives, and the call goes on", async () => {
    const metadata: Record<string, any> = {};
    vi.mocked(storage.mergeCallMetadataByCallSid).mockImplementation(async (_sid: string, patch: any) => {
      Object.assign(metadata, patch);
      return undefined as any;
    });
    const call = await startCall();
    // Twilio has not finished playing the first phrase, so the others wait.
    call.ownerWs.send = (data: string) => { call.ownerWs.sent.push(JSON.parse(data)); };
    for (let i = 1; i <= 9; i++) {
      call.owner.speak(`p${i}`);
      call.owner.answer(`Phrase ${i}.`);
      await call.tick(50);
    }
    expect(getTranslatorBridgeSnapshot(call.id)!.legCount).toBe(2);
    expect(call.ownerWs.readyState).toBe(1);
    const marks = () => call.ownerWs.sent.filter(m => m.event === "mark");
    for (let i = 0; i < marks().length; i++) {
      call.ownerWs.emit("message", Buffer.from(JSON.stringify(marks()[i])));
      await call.tick(100);
    }
    expect(marks()).toHaveLength(8); // phrase 1 and 3..9
    expect(metadata.translatorOverflowDropped).toHaveLength(1);
    const notice = buildTranslatorCallNotice({ metadata }, "test");
    expect(notice.analysis.queueOverflowDropped).toBe(1);
    expect(notice.analysis.droppedPhrases).toEqual([
      expect.objectContaining({ reason: "queue_overflow", sourceTranscript: "", turnIndex: 1 }),
    ]);
    call.end();
  });
});
