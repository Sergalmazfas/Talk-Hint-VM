import { describe, expect, it, vi } from "vitest";
import { modeNotice } from "../callLab/policy";
import { isEmptyHintReport, renderProcessLetter } from "../callLab/processReport";
import { detectHintIncident } from "../callLab/watchdog";
import {
  DEFAULT_SERVER_VAD_SILENCE_MS,
  DIGIT_MODE_VAD_SILENCE_MS,
  OpenAIRealtimeTranslationSession,
  resolveTranslatorTurnDetectionMode,
} from "../translation/openaiRealtimeTranslator";

function makeLoudPcm16(samples = 480): Buffer {
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(i % 2 === 0 ? 4000 : -4000, i * 2);
  }
  return buf;
}

function makeSilentPcm16(samples = 480): Buffer {
  return Buffer.alloc(samples * 2, 0);
}

describe("Translator mail routing & watchdog isolation (a)", () => {
  it("renders Translator deterministic report via renderProcessLetter without falling into Hint '?' template", () => {
    const notice = modeNotice({
      call_sid: "CA_marriott_fix",
      lab_mode: "translator",
      to_number: "+15058816800",
      started_at: "2026-12-13T01:27:42.000Z",
      ended_at: "2026-12-13T01:28:33.000Z",
      metadata: {
        mode: "translator",
        codeVersion: { commit: "5fd75cbf", sourceHash: "abc123", dirty: false },
        translatorTurns: [
          {
            leg: "owner",
            turnIndex: 0,
            speechStartTs: 1000,
            speechEndTs: 1900,
            speechEndToTurnEndMs: 180,
            sourceTranscript: "Здравствуйте.",
            translatedTranscript: "Hello.",
            responseId: "resp_1",
            responseStatus: "completed",
          },
          {
            leg: "owner",
            turnIndex: 1,
            speechStartTs: 5000,
            speechEndTs: 6200,
            speechEndToTurnEndMs: 240,
            sourceTranscript: "Спасибо.",
            translatedTranscript: "Thank you.",
            responseId: "resp_2",
            responseStatus: "completed",
          },
        ],
        translatorCloneTiming: {
          entries: [
            { responseId: "resp_1", speechToFirstPacketMs: 310, gapsOver40Ms: 0 },
            { responseId: "resp_2", speechToFirstPacketMs: 260, gapsOver40Ms: 0 },
          ],
        },
      },
    }, "production");

    const mail = renderProcessLetter(notice);
    expect(mail.subject).toBe("Звонок в Translator · разбор (2 фраз)");
    expect(mail.subject).not.toContain("Hint ·");
    expect(mail.body).not.toContain("до экрана дошло");
    expect(mail.body).toContain("Конец речи → конец фразы: среднее 210 мс (замеров 2).");
    expect(mail.body).toContain("конец речи→фразы 180 мс");
    expect(mail.body).toContain("конец речи→фразы 240 мс");
  });

  it("never triggers QA_UNACCEPTED in Hint watchdog for Translator calls", () => {
    const now = Date.now();
    const incident = detectHintIncident({
      call_sid: "CA_marriott_fix",
      ended_at: new Date(now - 60_000).toISOString(),
      lab_mode: "translator",
      has_report: true,
      job_key: "k1",
      job_status: "report_ready",
      job_created: new Date(now - 55_000).toISOString(),
      job_updated: new Date(now - 50_000).toISOString(),
      execution: "deterministic_translator_report",
      qa_status: "ДЕТЕРМИНИРОВАННЫЙ РАЗБОР (без AI-оценки)",
      mail_status: "sent_confirmed",
      mail_updated: new Date(now - 45_000).toISOString(),
    } as any, now);
    expect(incident).toBeNull();
  });

  it("detects empty Hint reports with '?' everywhere so they are not emailed", () => {
    expect(isEmptyHintReport({ mode: "hint", execution: "analysis_not_completed", deterministic: {} })).toBe(true);
    expect(isEmptyHintReport({ mode: "hint", duration_ms: 45_000, deterministic: { sent: 2, hints_ui_claimed: 2 } })).toBe(false);
    expect(isEmptyHintReport({ mode: "translator", execution: "deterministic_translator_report" })).toBe(false);
  });
});

describe("Translator semantic_vad & turn detection toggle (v)", () => {
  it("defaults TRANSLATOR_TURN_DETECTION to semantic and supports server=350ms", () => {
    expect(resolveTranslatorTurnDetectionMode({})).toBe("semantic");
    expect(resolveTranslatorTurnDetectionMode({ TRANSLATOR_TURN_DETECTION: "semantic" })).toBe("semantic");
    expect(resolveTranslatorTurnDetectionMode({ TRANSLATOR_TURN_DETECTION: "server" })).toBe("server");
  });

  it("uses semantic_vad eagerness=high, short phrases finish <500ms, mid-sentence pause does not split, and digits switch to server_vad 1500ms", () => {
    vi.useFakeTimers();
    try {
      const sent: any[] = [];
      const session = new OpenAIRealtimeTranslationSession({
        languages: ["ru", "en"],
        sourceLangHint: "ru",
        outputLanguage: "en",
        outputMode: "text",
        turnDetectionMode: "semantic",
        semanticEagerness: "high",
        serverVadSilenceMs: DEFAULT_SERVER_VAD_SILENCE_MS,
        inputFormat: { encoding: "pcm16", sampleRateHz: 24000 },
        outputFormat: { encoding: "pcm16", sampleRateHz: 24000 },
      });
      (session as any).ws = { readyState: 1, send: (s: string) => sent.push(JSON.parse(s)) };
      (session as any).connected = true;
      (session as any).sendSessionUpdate();

      expect(sent[0].session.audio.input.turn_detection).toEqual({
        type: "semantic_vad",
        eagerness: "high",
        create_response: true,
        interrupt_response: true,
      });

      const turns: any[] = [];
      session.onEvent((ev) => {
        if (ev.type === "turn_completed") turns.push(ev.metrics);
      });

      // 1) Short phrase "Здравствуйте" finishes 180 ms after last speech frame (< 500 ms!)
      (session as any).handleMessage({ type: "input_audio_buffer.speech_started" });
      session.sendAudio(makeLoudPcm16(24000)); // 1000 ms of audio bytes
      vi.advanceTimersByTime(180);
      session.sendAudio(makeSilentPcm16(480));
      (session as any).handleMessage({ type: "input_audio_buffer.speech_stopped" });
      (session as any).handleMessage({ type: "input_audio_buffer.committed", item_id: "item_1" });
      (session as any).handleMessage({ type: "response.created", response: { id: "resp_1" } });
      (session as any).handleMessage({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "item_1",
        transcript: "Здравствуйте",
      });
      (session as any).handleMessage({ type: "response.output_text.done", response_id: "resp_1", text: "Hello." });
      (session as any).handleMessage({ type: "response.done", response: { id: "resp_1", status: "completed" } });

      expect(turns).toHaveLength(1);
      expect(turns[0].speechEndToTurnEndMs).toBe(180);
      expect(turns[0].speechEndToTurnEndMs).toBeLessThan(500);
      expect(turns[0].turnDetectionMode).toBe("semantic");

      // 2) Long phrase with 450 ms pause inside stays ONE single turn (not split)
      (session as any).handleMessage({ type: "input_audio_buffer.speech_started" });
      session.sendAudio(makeLoudPcm16(24000));
      vi.advanceTimersByTime(450); // mid-sentence pause
      session.sendAudio(makeSilentPcm16(480));
      session.sendAudio(makeLoudPcm16(24000)); // speaker continues
      vi.advanceTimersByTime(220);
      (session as any).handleMessage({ type: "input_audio_buffer.speech_stopped" });
      (session as any).handleMessage({ type: "input_audio_buffer.committed", item_id: "item_2" });
      (session as any).handleMessage({ type: "response.created", response: { id: "resp_2" } });
      (session as any).handleMessage({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "item_2",
        transcript: "Есть ли у вас свободные номера на сегодня и сколько стоит стандартный?",
      });
      (session as any).handleMessage({
        type: "response.output_text.done",
        response_id: "resp_2",
        text: "Do you have any rooms available tonight, and how much is a standard room?",
      });
      (session as any).handleMessage({ type: "response.done", response: { id: "resp_2", status: "completed" } });

      expect(turns).toHaveLength(2);
      expect(turns[1].speechEndToTurnEndMs).toBe(220);

      // 3) Numeric utterance switches turn_detection to server_vad 1500 ms
      const updatesBeforeDigits = sent.filter((m) => m.type === "session.update").length;
      (session as any).handleMessage({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "item_3",
        transcript: "Девять пять четыре, двести восемнадцать",
      });
      const digitUpdates = sent.filter((m) => m.type === "session.update");
      expect(digitUpdates.length).toBe(updatesBeforeDigits + 1);
      expect(digitUpdates[digitUpdates.length - 1].session.audio.input.turn_detection).toMatchObject({
        type: "server_vad",
        silence_duration_ms: DIGIT_MODE_VAD_SILENCE_MS,
      });

      // 4) Normal phrase after digits restores semantic_vad eagerness=high
      (session as any).handleMessage({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "item_4",
        transcript: "Спасибо большое",
      });
      const afterDigitUpdates = sent.filter((m) => m.type === "session.update");
      expect(afterDigitUpdates[afterDigitUpdates.length - 1].session.audio.input.turn_detection).toEqual({
        type: "semantic_vad",
        eagerness: "high",
        create_response: true,
        interrupt_response: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses server_vad silence_duration_ms=350 when turnDetectionMode=server", () => {
    const sent: any[] = [];
    const session = new OpenAIRealtimeTranslationSession({
      languages: ["ru", "en"],
      sourceLangHint: "ru",
      outputLanguage: "en",
      outputMode: "text",
      turnDetectionMode: "server",
      serverVadSilenceMs: DEFAULT_SERVER_VAD_SILENCE_MS,
      inputFormat: { encoding: "pcm16", sampleRateHz: 24000 },
      outputFormat: { encoding: "pcm16", sampleRateHz: 24000 },
    });
    (session as any).ws = { readyState: 1, send: (s: string) => sent.push(JSON.parse(s)) };
    (session as any).connected = true;
    (session as any).sendSessionUpdate();

    expect(sent[0].session.audio.input.turn_detection).toMatchObject({
      type: "server_vad",
      silence_duration_ms: 350,
    });
  });
});
