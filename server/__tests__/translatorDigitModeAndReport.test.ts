import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import {
  DIGIT_GROUP_PAUSE_MS,
  DIGIT_GROUP_PAUSE_ULAW_BYTES,
  DIGIT_STT_HOLD_MS,
  RU_PHONE_SHORT_TRANSCRIPTION_PROMPT,
  RU_PHONE_TRANSCRIPTION_PROMPT,
  expandPhoneNumbersToEnglishWords,
  extractDigitsFromSpokenText,
  formatDigitsSpokenEnglish,
  formatDigitsSpokenEnglishGroups,
  hasFourOrMoreDigitsOrNumerals,
  isLikelyTranscriptionPromptHallucination,
  isNumericUtterance,
  mergeModelTextWithSttDigits,
  normalizeSpeakDigitsInput,
} from "../translation/digitMode";
import {
  DEFAULT_VAD_SILENCE_MS,
  DIGIT_MODE_VAD_SILENCE_MS,
  OpenAIRealtimeTranslationSession,
} from "../translation/openaiRealtimeTranslator";
import {
  configureTranslatorCloneSynthesizer,
  configureTranslatorDialer,
  configureTranslatorElevenLabsStreamFactory,
  expireTranslatorCall,
  handleTranslatorTwilioStream,
  registerTranslatorCall,
  speakTranslatorDigits,
} from "../translation/twilioBridge";
import type { RealtimeTranslationProvider, RealtimeTranslationSession, TranslationEvent } from "../translation/provider";
import { modeNotice } from "../callLab/policy";

class FakeWs extends EventEmitter {
  readyState = 1;
  OPEN = 1;
  bufferedAmount = 0;
  sent: any[] = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.emit("close"); }
}

describe("Translator digit dictation mode (direct bypass + format expansion)", () => {
  it("detects numeric utterances and protects money, times, and dates", () => {
    expect(isNumericUtterance("954-555-7485")).toBe(true);
    expect(isNumericUtterance("Мой номер 954-555-7485")).toBe(true);
    expect(isNumericUtterance("девять пять четыре, пять пять пять, семь четыре восемь пять")).toBe(true);
    expect(isNumericUtterance("Девятьсот пятьдесят четыре")).toBe(true);
    expect(isNumericUtterance("двести восемнадцать")).toBe(true);
    expect(isNumericUtterance("Семьдесят четыре, восемьдесят пять.")).toBe(true);
    expect(isNumericUtterance("Дверь 54.")).toBe(true);

    // Must NOT treat money, times, dates, or normal speech as numeric dictation
    expect(isNumericUtterance("Двести долларов")).toBe(false);
    expect(isNumericUtterance("$200")).toBe(false);
    expect(isNumericUtterance("в 5:30")).toBe(false);
    expect(isNumericUtterance("12/12/2026")).toBe(false);
    expect(isNumericUtterance("Не работает интернет.")).toBe(false);
  });

  it("extracts digits from Russian numerals and formats 3-3-4 English digit words (including * and #)", () => {
    expect(extractDigitsFromSpokenText("девять пять четыре, пять пять пять, семь четыре восемь пять"))
      .toBe("9545557485");
    expect(extractDigitsFromSpokenText("последние четыре 4567")).toBe("4567");
    expect(formatDigitsSpokenEnglish("4567")).toBe("four five six seven");
    expect(formatDigitsSpokenEnglish("9545557485"))
      .toBe("nine five four, five five five, seven four eight five");
    expect(formatDigitsSpokenEnglish("123#45*"))
      .toBe("one two three, pound, four five, star");
    expect(expandPhoneNumbersToEnglishWords("20.")).toBe("20.");
    expect(expandPhoneNumbersToEnglishWords("Apartment 54.")).toBe("Apartment 54.");
    expect(normalizeSpeakDigitsInput("954-555-7485")).toBe("9545557485");
    expect(normalizeSpeakDigitsInput("123*45#")).toBe("123*45#");
    expect(normalizeSpeakDigitsInput("")).toBeNull();
    expect(normalizeSpeakDigitsInput("1".repeat(21))).toBeNull();
    expect(normalizeSpeakDigitsInput("abc")).toBeNull();
  });

  it("expands comma/space/dot/hyphen grouped 7-11 digit phone numbers and leaves money/time/dates untouched", () => {
    // Comma-separated groups like model output "954, 555, 74, 85"
    expect(expandPhoneNumbersToEnglishWords("954, 555, 74, 85"))
      .toBe("nine five four, five five five, seven four eight five");
    expect(expandPhoneNumbersToEnglishWords("Мой номер 954-555-7485"))
      .toBe("Мой номер nine five four, five five five, seven four eight five");
    expect(expandPhoneNumbersToEnglishWords("My phone number is 954.555.7485. The internet is not working."))
      .toBe("My phone number is nine five four, five five five, seven four eight five. The internet is not working.");
    expect(expandPhoneNumbersToEnglishWords("74-85.")).toBe("seven four eight five.");

    // Protected: money, times, dates
    expect(expandPhoneNumbersToEnglishWords("Двести долларов")).toBe("Двести долларов");
    expect(expandPhoneNumbersToEnglishWords("It costs $200 or 200 dollars.")).toBe("It costs $200 or 200 dollars.");
    expect(expandPhoneNumbersToEnglishWords("в 5:30")).toBe("в 5:30");
    expect(expandPhoneNumbersToEnglishWords("Call back at 5:30 pm on 12/12/2026 or 2026-12-12."))
      .toBe("Call back at 5:30 pm on 12/12/2026 or 2026-12-12.");
  });

  it("fixes STT language + prompt and extends VAD silence_duration_ms to 1500ms on numeric utterances", () => {
    const sent: any[] = [];
    const session = new OpenAIRealtimeTranslationSession({
      languages: ["ru", "en"],
      sourceLangHint: "ru",
      transcriptionPrompt: RU_PHONE_TRANSCRIPTION_PROMPT,
      outputLanguage: "en",
      outputMode: "text",
      inputFormat: { encoding: "pcm16", sampleRateHz: 24_000 },
      outputFormat: { encoding: "pcm16", sampleRateHz: 24_000 },
    });
    (session as any).ws = { readyState: 1, OPEN: 1, send: (s: string) => sent.push(JSON.parse(s)) };
    (session as any).sendSessionUpdate();

    expect(sent[0].type).toBe("session.update");
    expect(sent[0].session.audio.input.transcription.language).toBe("ru");
    expect(sent[0].session.audio.input.transcription.prompt).toContain("девятьсот");
    expect(sent[0].session.audio.input.turn_detection.silence_duration_ms).toBe(DEFAULT_VAD_SILENCE_MS);

    (session as any).handleMessage({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item_num_1",
      transcript: "двести восемнадцать",
    });
    expect(sent.at(-1).session.audio.input.turn_detection.silence_duration_ms).toBe(DIGIT_MODE_VAD_SILENCE_MS);

    (session as any).handleMessage({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item_text_2",
      transcript: "Не работает интернет.",
    });
    expect(sent.at(-1).session.audio.input.turn_detection.silence_duration_ms).toBe(DEFAULT_VAD_SILENCE_MS);
  });

  it("bypasses model translation on numeric owner ASR and supports speakTranslatorDigits", async () => {
    const spokenByClone: string[] = [];
    configureTranslatorCloneSynthesizer(async (_voiceId, text) => {
      spokenByClone.push(text);
      return Buffer.alloc(160, 0xff);
    });
    const handlers = new Map<string, (ev: TranslationEvent) => void>();
    const fakeProvider: RealtimeTranslationProvider = {
      name: "fake-provider",
      startSession: vi.fn(async (cfg) => {
        const key = cfg.sourceLangHint === "ru" ? "owner" : "guest";
        return {
          sendAudio: vi.fn(),
          stop: vi.fn(async () => {}),
          cancel: vi.fn(),
          onEvent: (fn) => { handlers.set(key, fn); },
        } as RealtimeTranslationSession;
      }),
    };
    configureTranslatorDialer({
      createGuestLeg: async () => ({ sid: "CA_guest_digit_test" }),
      hangup: async () => {},
    });

    const id = `digit-test-${Date.now()}`;
    const ownerCallSid = "CA_digit_bypass_test";
    registerTranslatorCall({
      id,
      ownerId: "owner-digit-test",
      ownerCallSid,
      guestNumber: "+18005550199",
      callerId: "+18005550100",
      baseUrl: "https://example.test",
      cloneVoiceId: "voice-clone-test",
      cloneProvider: "elevenlabs",
    });

    const ownerWs = new FakeWs();
    const guestWs = new FakeWs();
    handleTranslatorTwilioStream(ownerWs as any, fakeProvider);
    handleTranslatorTwilioStream(guestWs as any, fakeProvider);

    ownerWs.emit("message", Buffer.from(JSON.stringify({
      event: "start",
      start: { streamSid: "MZ_owner_1", callSid: ownerCallSid, customParameters: { translatorCallId: id, translatorLeg: "owner" } },
    })));
    await new Promise((r) => setTimeout(r, 20));
    guestWs.emit("message", Buffer.from(JSON.stringify({
      event: "start",
      start: { streamSid: "MZ_guest_1", callSid: "CA_guest_digit_test", customParameters: { translatorCallId: id, translatorLeg: "guest" } },
    })));
    await new Promise((r) => setTimeout(r, 20));

    spokenByClone.length = 0;
    // Owner speaks 10 digits in Russian -> immediately bypasses model (10 digits flushes right away)
    const emitOwner = (ev: TranslationEvent) => handlers.get("owner")?.(ev);
    emitOwner({
      type: "source_transcript",
      itemId: "item_ru_digits",
      text: "девять пять четыре, пять пять пять, семь четыре восемь пять",
    });
    // Model later tries to send its own "954, 555, 74, 85" response -> must be ignored
    emitOwner({ type: "response_created", responseId: "resp_model_ignored", sourceItemId: "item_ru_digits" });
    emitOwner({ type: "translated_transcript_done", responseId: "resp_model_ignored", text: "954, 555, 74, 85" });
    emitOwner({
      type: "turn_completed",
      metrics: {
        provider: "openai-realtime",
        model: "gpt-realtime",
        turnIndex: 0,
        sourceItemId: "item_ru_digits",
        responseId: "resp_model_ignored",
        responseStatus: "completed",
        translatedTranscript: "954, 555, 74, 85",
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(spokenByClone).toEqual(["nine five four, five five five, seven four eight five"]);
    // Acknowledge playback mark so the next queued clone phrase starts immediately
    const firstMark = ownerWs.sent.find((m) => m.event === "mark");
    if (firstMark) {
      ownerWs.emit("message", Buffer.from(JSON.stringify({ event: "mark", mark: firstMark.mark })));
    }

    // POST /api/translator/:callId/speak-digits handler logic
    const bad = speakTranslatorDigits("owner-digit-test", ownerCallSid, "bad!");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.code).toBe("invalid_digits");

    const wrongOwner = speakTranslatorDigits("other-user", ownerCallSid, "9545557485");
    expect(wrongOwner.ok).toBe(false);
    if (!wrongOwner.ok) expect(wrongOwner.code).toBe("call_not_found");

    const ok = speakTranslatorDigits("owner-digit-test", ownerCallSid, "954-555-7485");
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.digits).toBe("9545557485");
      expect(ok.spokenText).toBe("nine five four, five five five, seven four eight five");
    }
    await new Promise((r) => setTimeout(r, 30));
    expect(spokenByClone).toHaveLength(2);

    ownerWs.close();
    guestWs.close();
    expireTranslatorCall(id);
    configureTranslatorCloneSynthesizer(null);
  });

  it("narrows bypass to 4+ digits: 'двадцать' and 'квартира 54' use model translation, 'последние четыре 4567' uses digit-by-digit", async () => {
    vi.useFakeTimers();
    try {
      const spokenByClone: string[] = [];
      configureTranslatorCloneSynthesizer(async (_voiceId, text) => {
        spokenByClone.push(text);
        return Buffer.alloc(160, 0xff);
      });
      const handlers = new Map<string, (ev: TranslationEvent) => void>();
      const fakeProvider: RealtimeTranslationProvider = {
        name: "fake-provider",
        startSession: vi.fn(async (cfg) => {
          const key = cfg.sourceLangHint === "ru" ? "owner" : "guest";
          return {
            sendAudio: vi.fn(),
            stop: vi.fn(async () => {}),
            cancel: vi.fn(),
            onEvent: (fn) => { handlers.set(key, fn); },
          } as RealtimeTranslationSession;
        }),
      };
      configureTranslatorDialer({
        createGuestLeg: async () => ({ sid: "CA_guest_narrow" }),
        hangup: async () => {},
      });

      const id = `digit-narrow-${Date.now()}`;
      const ownerCallSid = "CA_digit_narrow_test";
      registerTranslatorCall({
        id,
        ownerId: "owner-narrow",
        ownerCallSid,
        guestNumber: "+18005550199",
        callerId: "+18005550100",
        baseUrl: "https://example.test",
        cloneVoiceId: "voice-clone-test",
        cloneProvider: "elevenlabs",
      });

      const ownerWs = new FakeWs();
      const guestWs = new FakeWs();
      handleTranslatorTwilioStream(ownerWs as any, fakeProvider);
      handleTranslatorTwilioStream(guestWs as any, fakeProvider);

      ownerWs.emit("message", Buffer.from(JSON.stringify({
        event: "start",
        start: { streamSid: "MZ_owner_n", callSid: ownerCallSid, customParameters: { translatorCallId: id, translatorLeg: "owner" } },
      })));
      await vi.advanceTimersByTimeAsync(20);
      guestWs.emit("message", Buffer.from(JSON.stringify({
        event: "start",
        start: { streamSid: "MZ_guest_n", callSid: "CA_guest_narrow", customParameters: { translatorCallId: id, translatorLeg: "guest" } },
      })));
      await vi.advanceTimersByTimeAsync(20);

      const emitOwner = (ev: TranslationEvent) => handlers.get("owner")?.(ev);
      const ackMark = () => {
        const mark = [...ownerWs.sent].reverse().find((m) => m.event === "mark");
        if (mark) ownerWs.emit("message", Buffer.from(JSON.stringify({ event: "mark", mark: mark.mark })));
      };

      // 1) "двадцать" (2 digits < 4) -> model translation "Twenty." (NOT "two zero")
      emitOwner({ type: "source_transcript", itemId: "item_20", text: "двадцать" });
      emitOwner({ type: "response_created", responseId: "resp_20", sourceItemId: "item_20" });
      emitOwner({ type: "translated_transcript_done", responseId: "resp_20", text: "Twenty." });
      emitOwner({
        type: "turn_completed",
        metrics: {
          provider: "openai-realtime", model: "gpt-realtime", turnIndex: 0,
          sourceItemId: "item_20", responseId: "resp_20", responseStatus: "completed",
          translatedTranscript: "Twenty.",
        },
      });
      await vi.advanceTimersByTimeAsync(1_600);
      expect(spokenByClone).toEqual(["Twenty."]);
      ackMark();

      // 2) "квартира 54" (1 extra word + 2 digits < 4) -> model translation "Apartment fifty-four."
      emitOwner({ type: "source_transcript", itemId: "item_apt54", text: "квартира 54" });
      emitOwner({ type: "response_created", responseId: "resp_apt54", sourceItemId: "item_apt54" });
      emitOwner({ type: "translated_transcript_done", responseId: "resp_apt54", text: "Apartment fifty-four." });
      emitOwner({
        type: "turn_completed",
        metrics: {
          provider: "openai-realtime", model: "gpt-realtime", turnIndex: 1,
          sourceItemId: "item_apt54", responseId: "resp_apt54", responseStatus: "completed",
          translatedTranscript: "Apartment fifty-four.",
        },
      });
      await vi.advanceTimersByTimeAsync(1_600);
      expect(spokenByClone).toEqual(["Twenty.", "Apartment fifty-four."]);
      ackMark();

      // 3) "последние четыре 4567" (4 digits >= 4) -> bypasses model, speaks "four five six seven"
      emitOwner({ type: "source_transcript", itemId: "item_4567", text: "последние четыре 4567" });
      emitOwner({ type: "response_created", responseId: "resp_4567", sourceItemId: "item_4567" });
      emitOwner({ type: "translated_transcript_done", responseId: "resp_4567", text: "Last four 4567." });
      emitOwner({
        type: "turn_completed",
        metrics: {
          provider: "openai-realtime", model: "gpt-realtime", turnIndex: 2,
          sourceItemId: "item_4567", responseId: "resp_4567", responseStatus: "completed",
          translatedTranscript: "Last four 4567.",
        },
      });
      await vi.advanceTimersByTimeAsync(1_600);
      expect(spokenByClone).toEqual(["Twenty.", "Apartment fifty-four.", "four five six seven"]);

      ownerWs.close();
      guestWs.close();
      expireTranslatorCall(id);
      configureTranslatorCloneSynthesizer(null);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Translator post-call deterministic report email (modeNotice)", () => {
  it("builds numeric report with phrases, translations, latency, >40ms gaps, and dropped phrases instead of 'разбор не подключён'", () => {
    const notice = modeNotice({
      call_sid: "CA_mint_test",
      lab_mode: "translator",
      to_number: "+18006837392",
      started_at: "2026-12-12T23:03:40.000Z",
      ended_at: "2026-12-12T23:05:30.000Z",
      metadata: {
        mode: "translator",
        translatorTurns: [
          {
            leg: "owner", turnIndex: 0, speechStartTs: 1000, speechEndTs: 7200,
            responseId: "r0", responseStatus: "completed",
            sourceTranscript: "Мой телефон 555-218-7485. Не работает интернет.",
            translatedTranscript: "My phone number is 555-218-7485. The internet is not working.",
          },
          {
            leg: "owner", turnIndex: 1, speechStartTs: 10000,
            responseId: "r1", responseStatus: "cancelled", cancelled: true, cancelReason: "turn_detected",
            sourceTranscript: "двести восемнадцать",
          },
          {
            leg: "guest", turnIndex: 0, responseStatus: "completed",
            sourceTranscript: "Could you repeat your number?",
            translatedTranscript: "Можете повторить номер?",
          },
        ],
        translatorCloneTiming: {
          entries: [
            { responseId: "r0", speechToFirstPacketMs: 566, gapsOver40Ms: 6, maxPacketGapMs: 433 },
          ],
        },
      },
    }, "production");

    expect(notice.execution).toBe("deterministic_translator_report");
    expect(notice.letter.subject).toContain("разбор");
    expect(notice.letter.subject).toContain("пропало 1");
    expect(notice.letter.subject).not.toContain("разбор не подключён");
    expect(notice.letter.body).toContain("Фраз владельца: 2 (озвучено 1, пропало 1)");
    expect(notice.letter.body).toContain("Время до звука (клон): p50 566 мс, p95 566 мс");
    expect(notice.letter.body).toContain("Паузы >40 мс: 6 (макс 433 мс)");
    expect(notice.letter.body).toContain("«двести восемнадцать» → [ПРОПАЛА: turn_detected]");
  });

  it("blocks Whisper/gpt-4o-transcribe digit-prompt echo hallucinations and >20-digit bursts", () => {
    const prodHallucination =
      "Ноль, один, два, три, четыре, пять, шесть, семь, восемь, девять, десять, двадцать, тридцать, сорок, пятьдесят, шестьдесят, семьдесят, восемьдесят, девяносто, сто, двести, триста, четыреста, пятьсот, шестьсот, семьсот, восемьсот, девятьсот.";
    expect(isNumericUtterance(prodHallucination)).toBe(false);
    expect(isNumericUtterance("Ноль, один, два, три, четыре, пять")).toBe(false);
    expect(isNumericUtterance("1".repeat(21))).toBe(false);
    // Real 10-digit phone numbers still pass
    expect(isNumericUtterance("девять пять четыре, пять пять пять, семь четыре восемь пять")).toBe(true);
  });

  it("cancels silence-only turns via response.cancel before audio reaches the caller, and enables noise_reduction", () => {
    const sent: any[] = [];
    const events: any[] = [];
    const session = new OpenAIRealtimeTranslationSession({
      languages: ["ru", "en"],
      sourceLangHint: "en",
      outputLanguage: "ru",
      outputMode: "audio",
      noiseReduction: "far_field",
      inputFormat: { encoding: "pcm16", sampleRateHz: 24_000 },
      outputFormat: { encoding: "pcm16", sampleRateHz: 24_000 },
    });
    (session as any).ws = { readyState: 1, OPEN: 1, send: (s: string) => sent.push(JSON.parse(s)) };
    (session as any).connected = true;
    session.onEvent((ev) => events.push(ev));
    (session as any).sendSessionUpdate();

    expect(sent[0].session.audio.input.noise_reduction).toEqual({ type: "far_field" });
    expect(sent[0].session.audio.input.turn_detection.threshold).toBe(0.6);

    // Silent turn (1000ms of zero/background-noise PCM16 with RMS < 300)
    (session as any).handleMessage({ type: "input_audio_buffer.speech_started" });
    session.sendAudio(Buffer.alloc(24_000 * 2, 0)); // 1000 ms silence
    (session as any).handleMessage({ type: "input_audio_buffer.speech_stopped" });
    (session as any).handleMessage({ type: "input_audio_buffer.committed", item_id: "item_silent" });
    (session as any).handleMessage({ type: "response.created", response: { id: "resp_silent" } });

    expect(sent.some((m) => m.type === "response.cancel")).toBe(true);
    expect(events.some((e) => e.type === "suppressed_microturn" && e.reason === "silence_only" && e.itemId === "item_silent")).toBe(true);
    (session as any).handleMessage({ type: "response.done", response: { id: "resp_silent", status: "cancelled", status_details: { reason: "client_cancelled" } } });

    // Real speech turn (RMS >= 300) is NOT cancelled
    sent.length = 0;
    const loud = Buffer.alloc(24_000 * 2);
    for (let i = 0; i < 24_000; i++) loud.writeInt16LE(i % 2 === 0 ? 3500 : -3500, i * 2);
    (session as any).handleMessage({ type: "input_audio_buffer.speech_started" });
    session.sendAudio(loud);
    (session as any).handleMessage({ type: "input_audio_buffer.speech_stopped" });
    (session as any).handleMessage({ type: "input_audio_buffer.committed", item_id: "item_real" });
    (session as any).handleMessage({ type: "response.created", response: { id: "resp_real" } });

    expect(sent.some((m) => m.type === "response.cancel")).toBe(false);
  });

  it("formats 3-3-4 digit groups with 400ms pause, keeps owner noise_reduction off (threshold 0.5), and suppresses short prompt echo", () => {
    // 1) 10-digit Russian spoken number -> 3-3-4 articulated English groups + 400ms μ-law pause
    const spokenRu = "девять пять четыре, пять пять пять, семь четыре восемь пять";
    expect(isNumericUtterance(spokenRu)).toBe(true);
    const digits = extractDigitsFromSpokenText(spokenRu);
    expect(digits).toBe("9545557485");
    expect(formatDigitsSpokenEnglishGroups(digits)).toEqual([
      "nine, five, four.",
      "five, five, five.",
      "seven, four, eight, five.",
    ]);
    expect(DIGIT_GROUP_PAUSE_MS).toBe(400);
    expect(DIGIT_GROUP_PAUSE_ULAW_BYTES).toBe(3200);

    // 2) Short prompt echo -> 0 audio (cancelled via prompt_echo)
    expect(isLikelyTranscriptionPromptHallucination(RU_PHONE_SHORT_TRANSCRIPTION_PROMPT)).toBe(true);
    expect(isNumericUtterance(RU_PHONE_SHORT_TRANSCRIPTION_PROMPT)).toBe(false);

    const sent: any[] = [];
    const events: any[] = [];
    const ownerSession = new OpenAIRealtimeTranslationSession({
      languages: ["ru", "en"],
      sourceLangHint: "ru",
      transcriptionPrompt: RU_PHONE_SHORT_TRANSCRIPTION_PROMPT,
      noiseReduction: "none",
      serverVadThreshold: 0.5,
      outputLanguage: "en",
      outputMode: "text",
      inputFormat: { encoding: "pcm16", sampleRateHz: 24_000 },
      outputFormat: { encoding: "pcm16", sampleRateHz: 24_000 },
    });
    (ownerSession as any).ws = { readyState: 1, OPEN: 1, send: (s: string) => sent.push(JSON.parse(s)) };
    (ownerSession as any).connected = true;
    ownerSession.onEvent((ev) => events.push(ev));
    (ownerSession as any).sendSessionUpdate();

    expect(sent[0].session.audio.input.noise_reduction).toBeUndefined();
    expect(sent[0].session.audio.input.turn_detection.threshold).toBe(0.5);
    expect(sent[0].session.audio.input.transcription.prompt).toBe(RU_PHONE_SHORT_TRANSCRIPTION_PROMPT);

    const loud = Buffer.alloc(24_000 * 2);
    for (let i = 0; i < 24_000; i++) loud.writeInt16LE(i % 2 === 0 ? 3500 : -3500, i * 2);
    (ownerSession as any).handleMessage({ type: "input_audio_buffer.speech_started" });
    ownerSession.sendAudio(loud);
    (ownerSession as any).handleMessage({ type: "input_audio_buffer.speech_stopped" });
    (ownerSession as any).handleMessage({ type: "input_audio_buffer.committed", item_id: "item_echo" });
    (ownerSession as any).handleMessage({ type: "response.created", response: { id: "resp_echo" } });
    (ownerSession as any).handleMessage({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item_echo",
      transcript: RU_PHONE_SHORT_TRANSCRIPTION_PROMPT,
    });
    expect(sent.some((m) => m.type === "response.cancel")).toBe(true);
    expect(events.some((e) => e.type === "suppressed_microturn" && e.reason === "prompt_echo" && e.itemId === "item_echo")).toBe(true);
  });

  it("holds 4+ digit model translation until STT arrives: cancels model on numeric STT, merges mixed phrases, expands on 1.5s timeout, and adds 0ms delay for non-digit speech", async () => {
    vi.useFakeTimers();
    try {
      // Unit checks for mixed-phrase merging and 4+ digit detection
      expect(hasFourOrMoreDigitsOrNumerals("554-555-7485.")).toBe(true);
      expect(hasFourOrMoreDigitsOrNumerals("nine five four, five five five")).toBe(true);
      expect(hasFourOrMoreDigitsOrNumerals("Hello, how are you?")).toBe(false);
      expect(hasFourOrMoreDigitsOrNumerals("Apartment 54.")).toBe(false);
      expect(hasFourOrMoreDigitsOrNumerals("It costs $2000 at 5:30 on 12/12/2026.")).toBe(false);

      expect(
        mergeModelTextWithSttDigits(
          "My number is 554-555-7485, the mobile network isn't working.",
          "Мой номер 954-555-7485. Не работает мобильная связь.",
        ),
      ).toBe("My number is nine five four, five five five, seven four eight five, the mobile network isn't working.");

      // Streaming clone integration test (ElevenLabs WS stream mock)
      const spokenDeltas: Array<{ contextId: string; text: string }> = [];
      const cancelledContexts: string[] = [];
      configureTranslatorElevenLabsStreamFactory(() => ({
        openContext: (_id, _voiceId, handlers) => {
          // Immediately complete audio upon sendDelta(..., false)
          (handlers as any)._open = true;
          openHandlers.set(_id, handlers);
        },
        sendDelta: (contextId, text, continueStream) => {
          spokenDeltas.push({ contextId, text });
          if (!continueStream) {
            const h = openHandlers.get(contextId);
            h?.onChunk(Buffer.alloc(320, 0x7f), Date.now());
            h?.onDone();
          }
        },
        cancelContext: (contextId) => {
          cancelledContexts.push(contextId);
        },
        close: () => {},
      }));
      const openHandlers = new Map<string, any>();
      configureTranslatorDialer({
        createGuestLeg: async () => ({ sid: "CA_guest_hold" }),
        hangup: async () => {},
      });

      const handlers = new Map<string, (ev: TranslationEvent) => void>();
      const provider: RealtimeTranslationProvider = {
        name: "fake-hold-stt",
        async startSession(cfg) {
          const legKey = cfg.sourceLangHint === "ru" ? "owner" : "guest";
          const session: RealtimeTranslationSession = {
            provider: "fake",
            model: "gpt-realtime",
            sendAudio() {},
            onEvent(cb) { handlers.set(legKey, cb); },
            async stop() {},
            cancel() {},
          };
          return session;
        },
      };

      const callId = `hold-stt-${Date.now()}`;
      registerTranslatorCall({
        id: callId,
        ownerId: "owner-hold",
        ownerCallSid: "CA_owner_hold",
        guestNumber: "+18005550199",
        callerId: "+15550001111",
        baseUrl: "https://example.test",
        cloneVoiceId: "voice_owner_hold",
        cloneProvider: "elevenlabs",
        playbackPreference: "clone",
      });

      const ownerWs = new FakeWs();
      const guestWs = new FakeWs();
      const origGuestSend = guestWs.send.bind(guestWs);
      guestWs.send = (data: string) => {
        origGuestSend(data);
        const msg = JSON.parse(data);
        if (msg.event === "mark" && msg.mark?.name) {
          queueMicrotask(() => {
            guestWs.emit("message", Buffer.from(JSON.stringify({ event: "mark", mark: { name: msg.mark.name } })));
          });
        }
      };
      handleTranslatorTwilioStream(ownerWs as any, provider);
      handleTranslatorTwilioStream(guestWs as any, provider);
      ownerWs.emit("message", Buffer.from(JSON.stringify({
        event: "start",
        start: { streamSid: "MZ_owner_h", callSid: "CA_owner_hold", customParameters: { translatorCallId: callId, translatorLeg: "owner" } },
      })));
      await vi.advanceTimersByTimeAsync(20);
      guestWs.emit("message", Buffer.from(JSON.stringify({
        event: "start",
        start: { streamSid: "MZ_guest_h", callSid: "CA_guest_hold", customParameters: { translatorCallId: callId, translatorLeg: "guest" } },
      })));
      await vi.advanceTimersByTimeAsync(20);

      const ownerEmit = handlers.get("owner")!;
      expect(ownerEmit).toBeDefined();

      // Scenario A: Non-digit speech -> streams immediately with 0 ms delay
      ownerEmit({ type: "response_created", ts: Date.now(), responseId: "resp_nodigit", sourceItemId: "item_nodigit" });
      ownerEmit({ type: "translated_transcript_delta", text: "Hello, ", responseId: "resp_nodigit" });
      expect(spokenDeltas.some(d => d.contextId === "resp_nodigit" && d.text === "Hello, ")).toBe(true);
      ownerEmit({ type: "translated_transcript_done", text: "Hello, how are you?", responseId: "resp_nodigit" });
      ownerEmit({
        type: "turn_completed",
        metrics: {
          provider: "openai-realtime", model: "gpt-realtime", turnIndex: 0,
          responseId: "resp_nodigit", sourceItemId: "item_nodigit",
          responseStatus: "completed", translatedTranscript: "Hello, how are you?",
        },
      });

      // Scenario B: Model outputs wrong digits "554-555-7485." BEFORE STT arrives -> held, then cancelled on numeric STT -> ONLY 3-3-4 STT digits voiced once!
      spokenDeltas.length = 0;
      cancelledContexts.length = 0;
      ownerEmit({ type: "response_created", ts: Date.now(), responseId: "resp_bad_digits", sourceItemId: "item_digits_1" });
      ownerEmit({ type: "translated_transcript_delta", text: "554-555-7485.", responseId: "resp_bad_digits" });
      ownerEmit({ type: "translated_transcript_done", text: "554-555-7485.", responseId: "resp_bad_digits" });
      ownerEmit({
        type: "turn_completed",
        metrics: {
          provider: "openai-realtime", model: "gpt-realtime", turnIndex: 1,
          responseId: "resp_bad_digits", sourceItemId: "item_digits_1",
          responseStatus: "completed", translatedTranscript: "554-555-7485.",
        },
      });
      // Nothing sent to clone yet while waiting for STT!
      expect(spokenDeltas).toHaveLength(0);

      // STT arrives 300ms later with the verified Russian spoken digits
      await vi.advanceTimersByTimeAsync(300);
      ownerEmit({
        type: "source_transcript",
        itemId: "item_digits_1",
        text: "девять пять четыре, пять пять пять, семь четыре восемь пять",
      });
      // Flush digit-direct debounce window (1.5s)
      await vi.advanceTimersByTimeAsync(1600);

      expect(cancelledContexts).toContain("resp_bad_digits");
      expect(spokenDeltas.some(d => d.text.includes("554"))).toBe(false);
      const digitDirectTexts = spokenDeltas.filter(d => d.contextId.startsWith("digit-direct-")).map(d => d.text);
      expect(digitDirectTexts).toEqual([
        "nine, five, four.",
        "five, five, five.",
        "seven, four, eight, five.",
      ]);

      // Scenario C: Mixed phrase -> model words + STT digits merged in ONE voicing
      spokenDeltas.length = 0;
      ownerEmit({ type: "response_created", ts: Date.now(), responseId: "resp_mixed", sourceItemId: "item_mixed" });
      ownerEmit({ type: "translated_transcript_delta", text: "My number is ", responseId: "resp_mixed" });
      ownerEmit({ type: "translated_transcript_delta", text: "554-555-7485, the internet isn't working.", responseId: "resp_mixed" });
      ownerEmit({ type: "translated_transcript_done", text: "My number is 554-555-7485, the internet isn't working.", responseId: "resp_mixed" });
      ownerEmit({
        type: "turn_completed",
        metrics: {
          provider: "openai-realtime", model: "gpt-realtime", turnIndex: 2,
          responseId: "resp_mixed", sourceItemId: "item_mixed",
          responseStatus: "completed", translatedTranscript: "My number is 554-555-7485, the internet isn't working.",
        },
      });
      // Only the prefix "My number is " streamed before digits; the digit tail is held!
      expect(spokenDeltas.map(d => d.text)).toEqual(["My number is "]);
      ownerEmit({
        type: "source_transcript",
        itemId: "item_mixed",
        text: "Мой номер 954-555-7485. Не работает интернет.",
      });
      await vi.advanceTimersByTimeAsync(200);
      expect(spokenDeltas.map(d => d.text)).toEqual([
        "My number is ",
        "nine five four, five five five, seven four eight five, the internet isn't working.",
      ]);

      expireTranslatorCall(callId);
      configureTranslatorElevenLabsStreamFactory(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it("voices model answer with expanded digits after 1.5s when STT never arrives", async () => {
    vi.useFakeTimers();
    try {
      const spokenDeltas: Array<{ contextId: string; text: string }> = [];
      const openHandlers = new Map<string, any>();
      configureTranslatorElevenLabsStreamFactory(() => ({
        openContext: (_id, _voiceId, handlers) => { openHandlers.set(_id, handlers); },
        sendDelta: (contextId, text, continueStream) => {
          spokenDeltas.push({ contextId, text });
          if (!continueStream) {
            const h = openHandlers.get(contextId);
            h?.onChunk(Buffer.alloc(320, 0x7f), Date.now());
            h?.onDone();
          }
        },
        cancelContext: () => {},
        close: () => {},
      }));
      configureTranslatorDialer({
        createGuestLeg: async () => ({ sid: "CA_guest_to" }),
        hangup: async () => {},
      });
      const handlers = new Map<string, (ev: TranslationEvent) => void>();
      const provider: RealtimeTranslationProvider = {
        name: "fake-hold-timeout",
        async startSession(cfg) {
          const legKey = cfg.sourceLangHint === "ru" ? "owner" : "guest";
          return {
            provider: "fake",
            model: "gpt-realtime",
            sendAudio() {},
            onEvent(cb) { handlers.set(legKey, cb); },
            async stop() {},
            cancel() {},
          };
        },
      };
      const callId = `hold-timeout-${Date.now()}`;
      registerTranslatorCall({
        id: callId,
        ownerId: "owner-to",
        ownerCallSid: "CA_owner_to",
        guestNumber: "+18005550199",
        callerId: "+15550001111",
        baseUrl: "https://example.test",
        cloneVoiceId: "voice_owner_to",
        cloneProvider: "elevenlabs",
        playbackPreference: "clone",
      });
      const ownerWs = new FakeWs();
      const guestWs = new FakeWs();
      handleTranslatorTwilioStream(ownerWs as any, provider);
      handleTranslatorTwilioStream(guestWs as any, provider);
      ownerWs.emit("message", Buffer.from(JSON.stringify({
        event: "start",
        start: { streamSid: "MZ_owner_to", callSid: "CA_owner_to", customParameters: { translatorCallId: callId, translatorLeg: "owner" } },
      })));
      await vi.advanceTimersByTimeAsync(20);
      guestWs.emit("message", Buffer.from(JSON.stringify({
        event: "start",
        start: { streamSid: "MZ_guest_to", callSid: "CA_guest_to", customParameters: { translatorCallId: callId, translatorLeg: "guest" } },
      })));
      await vi.advanceTimersByTimeAsync(20);

      const ownerEmit = handlers.get("owner")!;
      ownerEmit({ type: "response_created", ts: Date.now(), responseId: "resp_timeout", sourceItemId: "item_timeout" });
      ownerEmit({ type: "translated_transcript_delta", text: "554-555-7485.", responseId: "resp_timeout" });
      ownerEmit({ type: "translated_transcript_done", text: "554-555-7485.", responseId: "resp_timeout" });
      ownerEmit({
        type: "turn_completed",
        metrics: {
          provider: "openai-realtime", model: "gpt-realtime", turnIndex: 0,
          responseId: "resp_timeout", sourceItemId: "item_timeout",
          responseStatus: "completed", translatedTranscript: "554-555-7485.",
        },
      });
      expect(spokenDeltas).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(DIGIT_STT_HOLD_MS + 50);
      expect(spokenDeltas.map(d => d.text)).toEqual([
        "five five four, five five five, seven four eight five.",
      ]);

      expireTranslatorCall(callId);
      configureTranslatorElevenLabsStreamFactory(null);
    } finally {
      vi.useRealTimers();
    }
  });
});
