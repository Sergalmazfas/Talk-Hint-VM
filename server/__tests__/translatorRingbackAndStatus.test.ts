import { describe, expect, it, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";
import { getUsRingbackCycleFrames } from "../translation/ringbackTone";
import {
  configureTranslatorDialer,
  expireTranslatorCall,
  getTranslatorBridgeSnapshot,
  handleTranslatorGuestStatus,
  handleTranslatorTwilioStream,
  mapTwilioGuestStatus,
  registerTranslatorCall,
  subscribeTranslatorFeed,
} from "../translation/twilioBridge";
import { hintCallFacts, formatTranslatorGuestStatusesLine, renderHintSummary } from "../callLab/hintSummary";
import type { RealtimeTranslationProvider } from "../translation/provider";

class FakeWs extends EventEmitter {
  readyState = 1;
  OPEN = 1;
  sent: any[] = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.emit("close"); }
}

const dummyProvider: RealtimeTranslationProvider = {
  name: "openai-realtime",
  async startSession() {
    return {
      sendAudio: vi.fn(),
      stop: vi.fn(async () => {}),
      cancel: vi.fn(),
      onEvent: () => {},
    };
  },
};

describe("US ringback tone generator & status mapping", () => {
  it("generates a 6-second 300-frame US ringback cycle (2s tone + 4s silence)", () => {
    const frames = getUsRingbackCycleFrames();
    expect(frames).toHaveLength(300);
    expect(Buffer.from(frames[10], "base64").length).toBe(160);
    expect(Buffer.from(frames[10], "base64").some((b) => b !== 0xff)).toBe(true);
    expect(Buffer.from(frames[150], "base64").every((b) => b === 0xff)).toBe(true);
  });

  it("maps Twilio statuses to dialing / ringing / answered / busy / no_answer / ended", () => {
    expect(mapTwilioGuestStatus("queued")).toBe("dialing");
    expect(mapTwilioGuestStatus("initiated")).toBe("dialing");
    expect(mapTwilioGuestStatus("ringing")).toBe("ringing");
    expect(mapTwilioGuestStatus("in-progress")).toBe("answered");
    expect(mapTwilioGuestStatus("answered")).toBe("answered");
    expect(mapTwilioGuestStatus("busy")).toBe("busy");
    expect(mapTwilioGuestStatus("no-answer")).toBe("no_answer");
    expect(mapTwilioGuestStatus("completed")).toBe("ended");
    expect(mapTwilioGuestStatus("canceled")).toBe("ended");
    expect(mapTwilioGuestStatus("failed")).toBe("ended");
  });
});

describe("Translator guest statuses, ringback playback, and call summary", () => {
  const callIds: string[] = [];

  beforeEach(() => {
    while (callIds.length) expireTranslatorCall(callIds.pop()!);
  });

  function startOwnerCall(ownerId: string, ownerCallSid: string, guestCallSid: string) {
    const hangup = vi.fn(async () => {});
    configureTranslatorDialer({
      createGuestLeg: async () => ({ sid: guestCallSid }),
      hangup,
    });
    const id = `ringback-test-${Date.now()}-${Math.random()}`;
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

    const feedWs = new FakeWs();
    subscribeTranslatorFeed(ownerId, feedWs as any);

    const ownerWs = new FakeWs();
    handleTranslatorTwilioStream(ownerWs as any, dummyProvider);
    ownerWs.emit("message", Buffer.from(JSON.stringify({
      event: "start",
      start: { streamSid: "MZ_owner_rb", callSid: ownerCallSid, customParameters: { translatorCallId: id, translatorLeg: "owner" } },
    })));

    return { id, ownerWs, feedWs, hangup };
  }

  it("streams dialing -> ringing with ringback audio to owner, then stops immediately with clear on answer", async () => {
    const { id, ownerWs, feedWs } = startOwnerCall("user-rb-1", "CA_own_rb_1", "CA_gst_rb_1");
    await new Promise((r) => setTimeout(r, 250));

    // Ringback frames must be streaming to owner while dialing
    expect(getTranslatorBridgeSnapshot(id)?.lastGuestStatus).toBe("dialing");
    expect(getTranslatorBridgeSnapshot(id)?.ringbackPlaying).toBe(true);
    const mediaWhileDialing = ownerWs.sent.filter((m) => m.event === "media" && m.streamSid === "MZ_owner_rb");
    expect(mediaWhileDialing.length).toBeGreaterThanOrEqual(2);

    // Late feed subscriber immediately receives current status
    const lateFeedWs = new FakeWs();
    subscribeTranslatorFeed("user-rb-1", lateFeedWs as any);
    expect(lateFeedWs.sent[0]).toMatchObject({ type: "guest_status", status: "dialing" });

    // Twilio sends ringing
    expect(handleTranslatorGuestStatus("CA_gst_rb_1", "ringing")).toBe(true);
    expect(getTranslatorBridgeSnapshot(id)?.lastGuestStatus).toBe("ringing");
    expect(getTranslatorBridgeSnapshot(id)?.ringbackPlaying).toBe(true);

    // Guest answers (Twilio statusCallback in-progress) -> ringback stops immediately + clear sent
    expect(handleTranslatorGuestStatus("CA_gst_rb_1", "in-progress")).toBe(true);
    expect(getTranslatorBridgeSnapshot(id)?.lastGuestStatus).toBe("answered");
    expect(getTranslatorBridgeSnapshot(id)?.ringbackPlaying).toBe(false);
    expect(ownerWs.sent.some((m) => m.event === "clear" && m.streamSid === "MZ_owner_rb")).toBe(true);

    const countAfterStop = ownerWs.sent.filter((m) => m.event === "media").length;
    await new Promise((r) => setTimeout(r, 60));
    expect(ownerWs.sent.filter((m) => m.event === "media").length).toBe(countAfterStop);

    const statusEvents = feedWs.sent.filter((e) => e.type === "guest_status").map((e) => e.status);
    expect(statusEvents).toEqual(["dialing", "ringing", "answered"]);
    lateFeedWs.close();
  });

  it("emits busy / no_answer / ended to feed and stops ringback on terminal guest status", async () => {
    for (const [twilioStatus, expected] of [
      ["busy", "busy"],
      ["no-answer", "no_answer"],
      ["completed", "ended"],
    ] as const) {
      const uid = `user-term-${twilioStatus}`;
      const ownSid = `CA_own_${twilioStatus}`;
      const gstSid = `CA_gst_${twilioStatus}`;
      const { ownerWs, feedWs } = startOwnerCall(uid, ownSid, gstSid);
      await new Promise((r) => setTimeout(r, 45));

      expect(handleTranslatorGuestStatus(gstSid, "ringing")).toBe(true);
      expect(handleTranslatorGuestStatus(gstSid, twilioStatus)).toBe(true);
      await new Promise((r) => setTimeout(r, 15));

      const statuses = feedWs.sent.filter((e) => e.type === "guest_status").map((e) => e.status);
      expect(statuses).toEqual(["dialing", "ringing", expected]);
      expect(ownerWs.readyState).toBe(3);
    }
  });

  it("includes guest status progression in translator call summary", () => {
    const t0 = 1_796_840_000_000;
    const statuses = [
      { status: "dialing", rawStatus: "initiated", at: t0 },
      { status: "ringing", rawStatus: "ringing", at: t0 + 1200 },
      { status: "answered", rawStatus: "in-progress", at: t0 + 6500 },
      { status: "ended", rawStatus: "completed", at: t0 + 46500 },
    ];
    const line = formatTranslatorGuestStatusesLine(statuses);
    expect(line).toBe("Статусы собеседника: набираю (+0.0с) → идут гудки (+1.2с) → ответил (+6.5с) → сброс (+46.5с).");

    const facts = hintCallFacts({
      call_sid: "CA_summary_test",
      started_at: new Date(t0).toISOString(),
      ended_at: new Date(t0 + 46500).toISOString(),
      to_number: "+15555550199",
      metadata: {
        mode: "translator",
        translatorGuestStatuses: statuses,
      },
    });
    expect(facts.translatorGuestStatuses).toEqual(statuses);

    const rendered = renderHintSummary({
      call_id: "CA_summary_test",
      ended_at: new Date(t0 + 46500).toISOString(),
      duration_ms: 46500,
      hint_call_facts: facts,
    });
    expect(rendered.body).toContain("Статусы собеседника: набираю (+0.0с) → идут гудки (+1.2с) → ответил (+6.5с) → сброс (+46.5с).");
  });
});
