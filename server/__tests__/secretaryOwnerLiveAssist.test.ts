import { describe, expect, it, vi, beforeEach } from "vitest";
import { EventEmitter } from "node:events";
import {
  buildOwnerLiveAssistPrompt,
  clearOwnerLiveAssist,
  DEFAULT_STILL_CHECKING_EN,
  DEFAULT_TIMEOUT_REPLY_EN,
  detectBlockedSecret,
  getActiveOwnerQuestion,
  getTaskSensitiveValues,
  isKatyaAskOwnerEnabled,
  isLuhnValid,
  maskSensitiveText,
  maskTextForTask,
  openOwnerQuestion,
  registerOwnerWhisper,
  resolveOwnerQuestion,
} from "../secretary/ownerLiveAssist";
import { RetellEngineRegistry } from "../secretaryLab/retellEngine";
import { getSecretaryPhoneTools, SecretaryConversationEngine, type EngineStream, type TelephoneTools } from "../secretary/conversationEngine";
import { secretaryEvidence } from "../aiCrew/secretaryReview";
import { observeSecretaryFeed, publishSecretaryFeedEvent, type SecretaryFeedEvent } from "../secretary/feed";

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: any[] = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.emit("close"); }
}

describe("Secretary owner live assist: secrets filter, masking, whispers, ask_owner & timeout", () => {
  const taskIds: string[] = [];
  const track = (id: string) => { taskIds.push(id); return id; };

  beforeEach(() => {
    while (taskIds.length) clearOwnerLiveAssist(taskIds.pop()!);
  });

  it("Scenario 1: blocks passwords, PIN, OTP/SMS codes, and CVV (422) and never stores them", () => {
    const id = track("task-blocked-secrets");
    for (const bad of [
      "скажи пароль qwerty123",
      "my PIN code is 4321",
      "одноразовый код из смс 889911",
      "the OTP is 551122",
      "CVV 345",
    ]) {
      expect(detectBlockedSecret(bad).blocked).toBe(true);
      const res = registerOwnerWhisper(id, bad);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("SENSITIVE_SECRET_BLOCKED");
    }
    expect(getTaskSensitiveValues(id)).toEqual([]);
  });

  it("Scenario 2: whisper enters Katya prompt, triggers agent_interrupt in silence, and does NOT interrupt mid-speech", async () => {
    const id = track("task-whisper-interrupt");
    const seenInputs: any[] = [];
    const stream: EngineStream = async function* (req) {
      seenInputs.push(req.input);
      yield { type: "text", text: "Sure, the last four digits of the SSN are 4567." };
      yield { type: "complete", output: [], tools: [] };
    };
    const tools: TelephoneTools = {
      beforeTurn: async () => "IVR state: human",
      liveAssistPrompt: () => buildOwnerLiveAssistPrompt(id),
      execute: async () => ({ ok: true }),
      blocksEnd: () => false,
    };
    const registry = new RetellEngineRegistry(stream, {
      phone: true,
      telephoneTools: () => tools,
    });
    const { ticket } = registry.reserve("owner-1", "Call the bank about a declined card payment", id);
    registry.registered(id, "call_whisper_1");

    const ws = new FakeSocket();
    registry.attach(ws as any, `/retell-phone-engine/${ticket}/call_whisper_1`);
    await new Promise((r) => setTimeout(r, 15));

    // Other party already greeted -> opening gate open
    ws.emit("message", Buffer.from(JSON.stringify({
      interaction_type: "update_only",
      turntaking: "user_turn",
      transcript: [
        { role: "agent", content: "Hi, calling about a declined payment." },
        { role: "user", content: "Can you verify the last four digits of the SSN?" },
      ],
    })));

    // Register whisper while other party is mid-sentence (user_turn) -> must NOT interrupt
    const w = registerOwnerWhisper(id, "скажи, что последние 4 цифры SSN — 4567");
    expect(w.ok).toBe(true);
    if (w.ok) expect(w.whisper.maskedText).toContain("***4567");
    expect(await registry.triggerOwnerFollowup(id)).toBe(false);

    // Other party stops speaking (agent_turn) -> now agent_interrupt fires cleanly
    ws.emit("message", Buffer.from(JSON.stringify({
      interaction_type: "update_only",
      turntaking: "agent_turn",
      transcript: [
        { role: "agent", content: "Hi, calling about a declined payment." },
        { role: "user", content: "Can you verify the last four digits of the SSN?" },
      ],
    })));
    expect(await registry.triggerOwnerFollowup(id)).toBe(true);

    const interrupt = ws.sent.find((m) => m.response_type === "agent_interrupt");
    expect(interrupt).toBeDefined();
    expect(interrupt.content).toContain("4567");
    expect(seenInputs.some((inp) => JSON.stringify(inp).includes("последние 4 цифры SSN — 4567"))).toBe(true);

    // Ending the call clears raw values from RAM
    registry.ended(id);
    expect(getTaskSensitiveValues(id)).toEqual([]);
  });

  it("Scenario 3: ask_owner says 'One moment, please.', emits feed event, handles owner reply AND 30s timeout", async () => {
    const id = track("task-ask-owner");
    const feedEvents: SecretaryFeedEvent[] = [];
    const unsub = observeSecretaryFeed(id, (e) => feedEvents.push(e));

    // A) Model calls ask_owner -> immediately emits "One moment, please." and opens question
    const askStream: EngineStream = async function* () {
      yield {
        type: "complete",
        output: [{
          type: "function_call",
          call_id: "fc_1",
          name: "ask_owner",
          arguments: JSON.stringify({
            question_ru: "Банк спрашивает номер счёта. Что ответить?",
            hold_phrase_en: "One moment, please.",
          }),
        }],
        tools: [{
          call_id: "fc_1",
          name: "ask_owner",
          arguments: JSON.stringify({
            question_ru: "Банк спрашивает номер счёта. Что ответить?",
            hold_phrase_en: "One moment, please.",
          }),
        }],
      };
    };

    const timedOutCalls: string[] = [];
    const tools: TelephoneTools = {
      beforeTurn: async () => "human",
      liveAssistPrompt: () => buildOwnerLiveAssistPrompt(id),
      execute: async (name, args) => {
        if (name === "ask_owner") {
          const parsed = JSON.parse(args);
          const q = openOwnerQuestion(
            id,
            { questionRu: parsed.question_ru, holdPhraseEn: parsed.hold_phrase_en },
            (qid) => {
              timedOutCalls.push(qid);
              publishSecretaryFeedEvent(id, { type: "owner_question_resolved", questionId: qid, outcome: "timeout" });
            },
            60, // short timeout for unit test (30_000 ms in production)
          );
          publishSecretaryFeedEvent(id, {
            type: "owner_question",
            questionId: q.questionId,
            questionRu: q.questionRu,
            expiresAt: q.expiresAt,
          });
          return { silent: true, spokenFallback: q.holdPhraseEn };
        }
        return { ok: true };
      },
      blocksEnd: () => !!getActiveOwnerQuestion(id),
    };

    const engine = new SecretaryConversationEngine("owner-1", "Check declined payment", askStream, true, undefined, [], tools);
    const spoken: string[] = [];
    await engine.respond(
      [
        { role: "agent", content: "Hi, calling about a declined payment." },
        { role: "user", content: "What is your account number?" },
      ],
      new AbortController().signal,
      (t) => spoken.push(t),
    );
    expect(spoken.join("")).toBe("One moment, please.");
    expect(tools.blocksEnd()).toBe(true);
    expect(buildOwnerLiveAssistPrompt(id)).toContain(DEFAULT_STILL_CHECKING_EN);

    const asked = feedEvents.find((e) => e.type === "owner_question") as any;
    expect(asked?.questionRu).toBe("Банк спрашивает номер счёта. Что ответить?");

    // Owner replies before timeout -> question resolves, value registered for masking
    const replyRes = resolveOwnerQuestion(id, asked.questionId, { text: "номер счёта 9876543210" });
    expect(replyRes.ok).toBe(true);
    if (replyRes.ok) {
      expect(replyRes.outcome).toBe("answered");
      expect(replyRes.maskedText).toContain("***3210");
      expect(replyRes.maskedText).not.toContain("9876543210");
    }
    expect(tools.blocksEnd()).toBe(false);

    // B) Timeout path: open another question and let timer expire
    const q2 = openOwnerQuestion(
      id,
      { questionRu: "Уточнить дату рождения?" },
      (qid) => {
        timedOutCalls.push(qid);
        publishSecretaryFeedEvent(id, { type: "owner_question_resolved", questionId: qid, outcome: "timeout" });
      },
      40,
    );
    await new Promise((r) => setTimeout(r, 70));
    expect(timedOutCalls).toContain(q2.questionId);
    expect(feedEvents.some((e) => e.type === "owner_question_resolved" && e.questionId === q2.questionId && e.outcome === "timeout")).toBe(true);
    expect(DEFAULT_TIMEOUT_REPLY_EN).toContain("double-check");
    unsub();
  });

  it("Scenario 4: preserves phones & order numbers, masks owner whispers, SSN, and Luhn-valid cards", () => {
    const id = track("task-masking");
    registerOwnerWhisper(id, "SSN 4567");

    // Phone number (954 555 1234) and order number (48213377) MUST NOT be masked
    const transcriptLine =
      "Guest: Call back at 954 555 1234, your order number is 48213377. " +
      "Secretary: Last four of SSN is 4567, full SSN 123-45-6789, card 4532 0151 1283 0366.";
    const masked = maskTextForTask(id, transcriptLine);
    expect(masked).toContain("954 555 1234");
    expect(masked).toContain("48213377");
    expect(masked).toContain("***4567");
    expect(masked).toContain("***-**-6789");
    expect(masked).toContain("***0366");
    expect(masked).not.toContain("123-45-6789");
    expect(masked).not.toContain("4532 0151 1283 0366");

    // Non-Luhn 16-digit tracking/reference number is NOT masked; Luhn-valid card IS masked
    expect(isLuhnValid("4532015112830366")).toBe(true);
    expect(isLuhnValid("4532015112830367")).toBe(false);
    clearOwnerLiveAssist(id);
    expect(getTaskSensitiveValues(id)).toEqual([]);
    const summary = maskSensitiveText(
      "Phone 954 555 1234, order 48213377, ref 4532015112830367, card 4532-0151-1283-0366, SSN 123-45-6789.",
    );
    expect(summary).toBe(
      "Phone 954 555 1234, order 48213377, ref 4532015112830367, card ***0366, SSN ***-**-6789.",
    );

    // AI Crew secretaryEvidence masks Luhn-valid cards (while keeping its own [ENTITY_N] redaction)
    const ev = secretaryEvidence(
      "Check order status",
      [
        { speaker: "guest", text: "Card on file 4532 0151 1283 0366, SSN 123-45-6789." },
        { speaker: "secretary", text: "Thank you." },
      ],
      "deadbeef",
    );
    expect(ev.transcript[0].text).toContain("***0366");
    expect(ev.transcript[0].text).not.toContain("4532 0151 1283 0366");
    expect(ev.transcript[0].text).not.toContain("123-45-6789");
  });

  it("Scenario 5: KATYA_ASK_OWNER_ENABLED defaults to false (hides ask_owner tool & prompt) and enables when true", () => {
    const id = track("task-flag-check");
    expect(isKatyaAskOwnerEnabled({})).toBe(false);
    expect(isKatyaAskOwnerEnabled({ KATYA_ASK_OWNER_ENABLED: "false" })).toBe(false);
    expect(isKatyaAskOwnerEnabled({ KATYA_ASK_OWNER_ENABLED: "true" })).toBe(true);

    const offTools = getSecretaryPhoneTools({}).map((t: any) => t.name);
    expect(offTools).not.toContain("ask_owner");
    expect(buildOwnerLiveAssistPrompt(id, {})).not.toContain("ask_owner");

    const onTools = getSecretaryPhoneTools({ KATYA_ASK_OWNER_ENABLED: "true" }).map((t: any) => t.name);
    expect(onTools).toContain("ask_owner");
    expect(buildOwnerLiveAssistPrompt(id, { KATYA_ASK_OWNER_ENABLED: "true" })).toContain("ask_owner");
  });
});
