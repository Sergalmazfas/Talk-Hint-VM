import { describe, expect, it, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";
import { generateDtmfMulawFrames, isValidDtmfDigits } from "../translation/dtmfTone";
import {
  configureTranslatorDialer,
  expireTranslatorCall,
  handleTranslatorTwilioStream,
  registerTranslatorCall,
  sendTranslatorDtmf,
} from "../translation/twilioBridge";
import type { RealtimeTranslationProvider, TranslationEvent } from "../translation/provider";

class FakeWs extends EventEmitter {
  readyState = 1;
  OPEN = 1;
  sent: any[] = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.emit("close"); }
}

describe("DTMF μ-law tone generator", () => {
  it("validates 1-16 DTMF characters from 0-9, *, #", () => {
    expect(isValidDtmfDigits("1")).toBe(true);
    expect(isValidDtmfDigits("1234567890*#")).toBe(true);
    expect(isValidDtmfDigits("")).toBe(false);
    expect(isValidDtmfDigits("12345678901234567")).toBe(false);
    expect(isValidDtmfDigits("1a2")).toBe(false);
    expect(isValidDtmfDigits(1)).toBe(false);
  });

  it("generates 160-byte 20ms μ-law frames with non-silent tone and silent inter-digit pause", () => {
    const frames = generateDtmfMulawFrames("1#");
    // Each digit = 180 ms tone (9 frames) + 80 ms pause (4 frames) = 13 frames -> 26 frames total
    expect(frames).toHaveLength(26);
    for (const f of frames) {
      expect(Buffer.from(f, "base64").length).toBe(160);
    }
    const toneFrame = Buffer.from(frames[3], "base64");
    const pauseFrame = Buffer.from(frames[10], "base64");
    expect(toneFrame.some((b) => b !== 0xff)).toBe(true);
    expect(pauseFrame.every((b) => b === 0xff)).toBe(true);
  });
});

describe("Translator bridge DTMF injection and empty-turn resilience", () => {
  const callIds: string[] = [];

  beforeEach(() => {
    while (callIds.length) expireTranslatorCall(callIds.pop()!);
  });

  async function setupTwoLegCall(ownerId: string, ownerCallSid: string) {
    const handlers = new Map<string, (ev: TranslationEvent) => void>();
    const provider: RealtimeTranslationProvider = {
      name: "openai-realtime",
      async startSession(cfg) {
        const key = cfg.sourceLangHint === "ru" ? "owner" : "guest";
        return {
          sendAudio: vi.fn(),
          stop: vi.fn(async () => {}),
          cancel: vi.fn(),
          onEvent: (cb) => { handlers.set(key, cb); },
        };
      },
    };
    const hangup = vi.fn(async () => {});
    configureTranslatorDialer({
      createGuestLeg: async () => ({ sid: `CA_guest_${ownerCallSid}` }),
      hangup,
    });
    const id = `dtmf-test-${Date.now()}-${Math.random()}`;
    callIds.push(id);
    registerTranslatorCall({
      id,
      ownerId,
      ownerCallSid,
      guestNumber: "+15555550199",
      callerId: "+15555550100",
      baseUrl: "https://example.test",
      playbackPreference: "text",
    });

    const ownerWs = new FakeWs();
    const guestWs = new FakeWs();
    handleTranslatorTwilioStream(ownerWs as any, provider);
    handleTranslatorTwilioStream(guestWs as any, provider);

    ownerWs.emit("message", Buffer.from(JSON.stringify({
      event: "start",
      start: { streamSid: "MZ_owner", callSid: ownerCallSid, customParameters: { translatorCallId: id, translatorLeg: "owner" } },
    })));
    await new Promise((r) => setTimeout(r, 15));
    guestWs.emit("message", Buffer.from(JSON.stringify({
      event: "start",
      start: { streamSid: "MZ_guest", callSid: `CA_guest_${ownerCallSid}`, customParameters: { translatorCallId: id, translatorLeg: "guest" } },
    })));
    await new Promise((r) => setTimeout(r, 15));

    return { id, ownerWs, guestWs, handlers, hangup };
  }

  it("injects DTMF media frames only into the authenticated owner's guest stream", async () => {
    const { ownerWs, guestWs, hangup } = await setupTwoLegCall("user-1", "CA_owner_1");

    // Wrong user is rejected
    expect(sendTranslatorDtmf("user-other", "1", "CA_owner_1")).toMatchObject({
      ok: false,
      code: "call_not_found",
    });

    // Invalid digits rejected
    expect(sendTranslatorDtmf("user-1", "abc", "CA_owner_1")).toMatchObject({
      ok: false,
      code: "invalid_digits",
    });

    // Valid digit sent to guest leg only
    const res = sendTranslatorDtmf("user-1", "2", "CA_owner_1");
    expect(res).toEqual({ ok: true, digits: "2", framesSent: 13 });
    const guestMedia = guestWs.sent.filter((m) => m.event === "media" && m.streamSid === "MZ_guest");
    expect(guestMedia).toHaveLength(13);
    expect(ownerWs.sent.filter((m) => m.event === "media")).toHaveLength(0);
    expect(hangup).not.toHaveBeenCalled();
  });

  it("does not drop the call when text-only guest leg emits a non-fatal empty response error", async () => {
    const { ownerWs, guestWs, handlers, hangup } = await setupTwoLegCall("user-2", "CA_owner_2");

    handlers.get("guest")?.({
      type: "error",
      message: "Text-only Translator response completed without translated text",
      fatal: false,
    });
    await new Promise((r) => setTimeout(r, 15));

    expect(hangup).not.toHaveBeenCalled();
    expect(ownerWs.readyState).toBe(1);
    expect(guestWs.readyState).toBe(1);
  });
});
