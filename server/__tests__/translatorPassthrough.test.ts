import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import {
  configureTranslatorCloneSynthesizer,
  configureTranslatorDialer,
  expireTranslatorCall,
  handleTranslatorTwilioStream,
  PASSTHROUGH_AUTO_STOP_MS,
  registerTranslatorCall,
  setTranslatorPassthrough,
  subscribeTranslatorFeed,
} from "../translation/twilioBridge";
import type { RealtimeTranslationProvider, RealtimeTranslationSession, TranslationEvent } from "../translation/provider";

class FakeWs extends EventEmitter {
  readyState = 1;
  OPEN = 1;
  bufferedAmount = 0;
  sent: any[] = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.emit("close"); }
}

describe("Translator live voice passthrough ('Говорю сам')", () => {
  it("forwards owner μ-law frames directly to guest, bypasses model, clears clone, logs turn, and auto-stops after 30s", async () => {
    vi.useFakeTimers();
    try {
      const ownerSendAudio = vi.fn();
      const ownerCancel = vi.fn();
      const ownerInterrupt = vi.fn();
      const handlers = new Map<string, (ev: TranslationEvent) => void>();
      const fakeProvider: RealtimeTranslationProvider = {
        name: "fake-provider",
        startSession: vi.fn(async (cfg) => {
          const isOwner = cfg.sourceLangHint === "ru";
          return {
            sendAudio: isOwner ? ownerSendAudio : vi.fn(),
            stop: vi.fn(async () => {}),
            cancel: isOwner ? ownerCancel : vi.fn(),
            interrupt: isOwner ? ownerInterrupt : vi.fn(),
            onEvent: (fn) => { handlers.set(isOwner ? "owner" : "guest", fn); },
          } as RealtimeTranslationSession;
        }),
      };
      configureTranslatorCloneSynthesizer(async () => Buffer.alloc(160, 0x7f));
      configureTranslatorDialer({
        createGuestLeg: async () => ({ sid: "CA_guest_pt" }),
        hangup: async () => {},
      });

      const id = `pt-test-${Date.now()}`;
      const ownerCallSid = "CA_owner_pt";
      const ownerId = "owner-pt-1";
      const feedWs = new FakeWs();
      subscribeTranslatorFeed(ownerId, feedWs as any);

      registerTranslatorCall({
        id,
        ownerId,
        ownerCallSid,
        guestNumber: "+15058816800",
        callerId: "+18005550100",
        baseUrl: "https://example.test",
        cloneVoiceId: "voice-clone-pt",
        cloneProvider: "elevenlabs",
      });

      const ownerWs = new FakeWs();
      const guestWs = new FakeWs();
      handleTranslatorTwilioStream(ownerWs as any, fakeProvider);
      handleTranslatorTwilioStream(guestWs as any, fakeProvider);

      ownerWs.emit("message", Buffer.from(JSON.stringify({
        event: "start",
        start: { streamSid: "MZ_owner_pt", callSid: ownerCallSid, customParameters: { translatorCallId: id, translatorLeg: "owner" } },
      })));
      await vi.advanceTimersByTimeAsync(20);
      guestWs.emit("message", Buffer.from(JSON.stringify({
        event: "start",
        start: { streamSid: "MZ_guest_pt", callSid: "CA_guest_pt", customParameters: { translatorCallId: id, translatorLeg: "guest" } },
      })));
      await vi.advanceTimersByTimeAsync(20);

      // Auth & validation checks
      expect(setTranslatorPassthrough(ownerId, ownerCallSid, "yes")).toMatchObject({ ok: false, code: "invalid_body" });
      expect(setTranslatorPassthrough("other-user", ownerCallSid, true)).toMatchObject({ ok: false, code: "call_not_found" });

      // Normal mode: owner audio goes to model, NOT directly to guest
      const frame1 = Buffer.alloc(160, 0x55).toString("base64");
      ownerWs.emit("message", Buffer.from(JSON.stringify({ event: "media", media: { payload: frame1 } })));
      expect(ownerSendAudio).toHaveBeenCalledTimes(1);
      expect(guestWs.sent.filter((m) => m.event === "media")).toHaveLength(0);

      // Enable passthrough ("Говорю сам" pressed)
      const onRes = setTranslatorPassthrough(ownerId, ownerCallSid, true);
      expect(onRes).toEqual({ ok: true, on: true });
      expect(ownerInterrupt).toHaveBeenCalledTimes(1);
      expect(ownerCancel).not.toHaveBeenCalled(); // connection stays open
      expect(ownerWs.sent.some((m) => m.event === "clear")).toBe(true);
      expect(guestWs.sent.some((m) => m.event === "clear")).toBe(true);

      // While held: owner μ-law frames go directly to guest, NOT to translation model
      const liveFrame = Buffer.alloc(160, 0xaa).toString("base64");
      ownerWs.emit("message", Buffer.from(JSON.stringify({ event: "media", media: { payload: liveFrame } })));
      ownerWs.emit("message", Buffer.from(JSON.stringify({ event: "media", media: { payload: liveFrame } })));
      expect(ownerSendAudio).toHaveBeenCalledTimes(1); // unchanged!
      const guestDirect = guestWs.sent.filter((m) => m.event === "media" && m.media?.payload === liveFrame);
      expect(guestDirect).toHaveLength(2);
      expect(guestDirect[0].streamSid).toBe("MZ_guest_pt");

      await vi.advanceTimersByTimeAsync(1_000);
      // Release button -> stops passthrough, logs "YOU (сам, EN): живой голос", restores normal translation
      const offRes = setTranslatorPassthrough(ownerId, ownerCallSid, false);
      expect(offRes).toEqual({ ok: true, on: false, framesForwarded: 2 });
      expect(feedWs.sent.some((e) => e.type === "translated_transcript_done" && e.text === "YOU (сам, EN): живой голос")).toBe(true);

      // Normal mode restored: audio goes to model again
      ownerWs.emit("message", Buffer.from(JSON.stringify({ event: "media", media: { payload: frame1 } })));
      expect(ownerSendAudio).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(1_000);
      // Auto-stop after 30s if stop command never arrives
      expect(setTranslatorPassthrough(ownerId, ownerCallSid, true)).toEqual({ ok: true, on: true });
      await vi.advanceTimersByTimeAsync(PASSTHROUGH_AUTO_STOP_MS + 100);
      expect(feedWs.sent.some((e) => e.type === "passthrough_state" && e.on === false && e.autoStopped === true)).toBe(true);

      // After auto-stop, normal mode is active again
      ownerWs.emit("message", Buffer.from(JSON.stringify({ event: "media", media: { payload: frame1 } })));
      expect(ownerSendAudio).toHaveBeenCalledTimes(3);

      feedWs.close();
      ownerWs.close();
      guestWs.close();
      expireTranslatorCall(id);
      configureTranslatorCloneSynthesizer(undefined);
    } finally {
      vi.useRealTimers();
    }
  });
});
