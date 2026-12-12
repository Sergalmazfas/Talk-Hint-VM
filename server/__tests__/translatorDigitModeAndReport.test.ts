import { describe, expect, it } from "vitest";
import {
  RU_PHONE_TRANSCRIPTION_PROMPT,
  expandPhoneNumbersToEnglishWords,
  extractDigitsFromSpokenText,
  formatDigitsSpokenEnglish,
  isNumericUtterance,
} from "../translation/digitMode";
import {
  DEFAULT_VAD_SILENCE_MS,
  DIGIT_MODE_VAD_SILENCE_MS,
  OpenAIRealtimeTranslationSession,
} from "../translation/openaiRealtimeTranslator";
import { modeNotice } from "../callLab/policy";

describe("Translator digit dictation mode", () => {
  it("detects numeric utterances (digits and Russian numerals) and ignores regular speech", () => {
    expect(isNumericUtterance("555-218-7485")).toBe(true);
    expect(isNumericUtterance("Девятьсот пятьдесят четыре")).toBe(true);
    expect(isNumericUtterance("двести восемнадцать")).toBe(true);
    expect(isNumericUtterance("Семьдесят четыре, восемьдесят пять.")).toBe(true);
    expect(isNumericUtterance("семь четыре восемь пять")).toBe(true);
    expect(isNumericUtterance("Дверь 54.")).toBe(true);
    expect(isNumericUtterance("Не работает интернет.")).toBe(false);
    expect(isNumericUtterance("Переведите меня к оператору, пожалуйста.")).toBe(false);
  });

  it("extracts digits from Russian numerals and formats grouped English digit words", () => {
    expect(extractDigitsFromSpokenText("Девятьсот пятьдесят четыре")).toBe("954");
    expect(extractDigitsFromSpokenText("двести восемнадцать")).toBe("218");
    expect(extractDigitsFromSpokenText("Семьдесят четыре, восемьдесят пять.")).toBe("7485");
    expect(extractDigitsFromSpokenText("семь четыре восемь пять")).toBe("7485");
    expect(formatDigitsSpokenEnglish("5552187485")).toBe("five five five, two one eight, seven four eight five");
    expect(formatDigitsSpokenEnglish("218")).toBe("two one eight");
    expect(expandPhoneNumbersToEnglishWords("My phone number is 555-218-7485. The internet is not working."))
      .toBe("My phone number is five five five, two one eight, seven four eight five. The internet is not working.");
    expect(expandPhoneNumbersToEnglishWords("74-85.")).toBe("seven four eight five.");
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
    // Attach fake open WS
    (session as any).ws = { readyState: 1, OPEN: 1, send: (s: string) => sent.push(JSON.parse(s)) };
    (session as any).sendSessionUpdate();

    expect(sent[0].type).toBe("session.update");
    expect(sent[0].session.audio.input.transcription.language).toBe("ru");
    expect(sent[0].session.audio.input.transcription.prompt).toContain("девятьсот");
    expect(sent[0].session.audio.input.turn_detection.silence_duration_ms).toBe(DEFAULT_VAD_SILENCE_MS);

    // Numeric utterance arrives -> switches VAD silence to 1500ms
    (session as any).handleMessage({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item_num_1",
      transcript: "двести восемнадцать",
    });
    expect(sent.at(-1).session.audio.input.turn_detection.silence_duration_ms).toBe(DIGIT_MODE_VAD_SILENCE_MS);

    // Regular non-numeric utterance arrives -> switches VAD silence back to 500ms
    (session as any).handleMessage({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item_text_2",
      transcript: "Не работает интернет.",
    });
    expect(sent.at(-1).session.audio.input.turn_detection.silence_duration_ms).toBe(DEFAULT_VAD_SILENCE_MS);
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
});
