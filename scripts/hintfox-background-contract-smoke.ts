/**
 * Owner-approved native contract gate before assistant implementation.
 * Dev only; synthetic audio in RAM; no DB/tools/dialer; cumulative cap $3.
 * A pending client delegation must NOT block an unrelated spoken answer.
 */
import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { DevLiveClient } from "../server/secretaryLab/devLiveClient";
import { MODEL, VOICE, RATE_MICRO_MINUTE, voiced } from "../server/chat/hintfox/policy";

const dir = "generated-artifacts/hintfox-background-contract";
const path = `${dir}/result.json`;
const result: any = {
  scope: "Dev_native_client_delegation_synthetic_not_iPhone",
  capMicroUsd: 3_000_000, spentMicroUsd: 0, heldMicroUsd: 0,
  model: MODEL, voice: VOICE, events: [], errors: [], transcripts: [],
  assertions: {}, pricing: { liveMicroPerMinute: RATE_MICRO_MINUTE, ttsMicroPerCharacter: 30 },
};
const persist = () => writeFileSync(path, JSON.stringify(result, null, 2));
const hold = (n: number) => {
  if (result.spentMicroUsd + result.heldMicroUsd + n > result.capMicroUsd)
    throw Error("TEST_BUDGET_STOP");
  result.heldMicroUsd += n; persist();
};
const phrases = [
  "Передай помощнику задачу: подготовить карточку звонка в мастерскую, узнать цену диагностики. Пока он работает, давай поговорим.",
  "Пока помощник работает, скажи: сколько дней в неделе?",
];
const instructions = `You are HintFox. Speak briefly in the user's language.
For a request to prepare a call card, delegate to the client application.
The client runs the task in the background. Say briefly that you are working on it.
While the task is pending, keep talking normally and answer unrelated questions immediately.
Never wait silently for the backend before answering a new unrelated question.
Never claim the task is ready before the client provides the result.
Never make calls or save memory. This is a synthetic contract check.`;

async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
      process.env.HINTFOX_BACKGROUND_CONTRACT !== "OWNER_APPROVED_3_USD")
    throw Error("DEV_OPT_IN_REQUIRED");
  if (!process.env.OPENAI_API_KEY) throw Error("NOT_CONFIGURED");
  if (existsSync(path)) throw Error("EXISTING_SERIES_NO_AUTOMATIC_RETRY");
  mkdirSync(dir, { recursive: true }); persist();
  const audio: Buffer[] = [];
  for (const input of phrases) {
    const cost = input.length * 30; hold(cost);
    const r = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "tts-1-hd", voice: "onyx", input, response_format: "pcm" }),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw Error(`TTS_HTTP_${r.status}_NO_RETRY`);
    const b = Buffer.from(await r.arrayBuffer());
    if (!b.length || b.length % 2 || b.length > 48000 * 20) throw Error("TTS_PCM_BOUND");
    audio.push(b); result.heldMicroUsd -= cost; result.spentMicroUsd += cost; persist();
  }
  // Conservative envelope including an unknown receipt; 65s bounded session.
  const liveHold = 300_000; hold(liveHold);
  const begun = Date.now();
  let delegation: string | undefined, resultSent = false, input = -1, cursor = 0;
  let pendingAnswer = "", finalAnswer = "", inputText = "", seconds: number | undefined;
  let stopped = false, firstAudioAt: number | undefined;
  const live = new DevLiveClient({
    model: MODEL, store: false, instructions,
    audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: VOICE } },
    delegation: { type: "client" }, input: [],
  }, e => {
    const atMs = Date.now() - begun;
    if (e.type !== "session.output_audio.delta")
      result.events.push({ type: e.type, atMs, eventId: e.event_id, clientEventId: e.client_event_id,
        delegationId: e.delegation?.id, target: e.delegation?.target });
    if (e.type === "session.output_audio.delta" && voiced(Buffer.from(e.delta ?? "", "base64"))) {
      firstAudioAt ??= atMs;
      if (delegation && !resultSent) result.pendingVoicedOutputAtMs = atMs;
      if (resultSent) result.resultVoicedOutputAtMs = atMs;
    }
    if (e.type === "session.delegation.created") {
      if (typeof e.delegation?.id !== "string" || e.delegation.target !== "client") {
        result.errors.push({ atMs, code: "INVALID_CLIENT_DELEGATION" }); return;
      }
      delegation ??= e.delegation.id;
      result.delegationAtMs ??= atMs;
      live.send({ type: "session.thinking.append", event_id: "contract_pending",
        delegation_id: delegation, content: "The call-card task is still running. No card is ready and no call has been made. Continue answering the caller normally." });
    }
    if (e.type === "session.input_transcript.delta") {
      inputText += String(e.delta ?? "");
      result.transcripts.push({ role: "user", atMs, text: e.delta });
    }
    if (e.type === "session.output_transcript.delta") {
      const text = String(e.delta ?? "");
      if (resultSent) finalAnswer += text;
      else if (input === 1) pendingAnswer += text;
      result.transcripts.push({ role: "assistant", atMs, text });
    }
    if (e.type === "session.closed") seconds = e.usage?.seconds;
    if (["error", "transport_error"].includes(e.type))
      result.errors.push({ atMs, code: e.error?.code ?? e.reason ?? "PROVIDER_ERROR",
        message: String(e.error?.message ?? "").slice(0, 600) });
    persist();
  });
  let timer: ReturnType<typeof setInterval> | undefined;
  const waitUntil = async (test: () => boolean, timeout: number) => {
    const end = Date.now() + timeout;
    while (!test()) {
      if (result.errors.length || Date.now() > end || Date.now() - begun > 62_000)
        throw Error(result.errors.length ? "PROVIDER_ERROR" : "CONTRACT_CONDITION_TIMEOUT");
      await sleep(50);
    }
  };
  const say = async (n: number) => {
    input = n; cursor = 0;
    await waitUntil(() => cursor >= audio[n].length, 22000);
    result.events.push({ type: "probe.input_finished", phrase: n, atMs: Date.now() - begun });
    persist();
  };
  const watchdog = setTimeout(() => { stopped = true; void live.close(); }, 65_000);
  try {
    await live.connect();
    timer = setInterval(() => {
      if (stopped) return;
      const bytes = Buffer.alloc(960);
      if (input >= 0 && cursor < audio[input].length) {
        audio[input].copy(bytes, 0, cursor, cursor + 960);
        cursor += 960;
      }
      try { live.send({ type: "session.input_audio.append", audio: bytes.toString("base64") }); }
      catch { result.errors.push({ code: "INPUT_SEND_FAILED" }); stopped = true; }
    }, 20);
    await say(0);
    await waitUntil(() => !!delegation, 12000);
    await sleep(1200);
    await say(1);
    await waitUntil(() => /семь|seven|7/iu.test(pendingAnswer) && !!result.pendingVoicedOutputAtMs, 10000);
    result.assertions.answerWhileBackendPending = true;
    result.backendWithheldUntilMs = Date.now() - begun;
    resultSent = true;
    live.send({ type: "session.commentary.append", event_id: "contract_ready",
      delegation_id: delegation!, content: "The synthetic call card is ready for review. Its verification code is cobalt. No call has been made. Tell the caller briefly in Russian." });
    result.resultSentAtMs = Date.now() - begun;
    await waitUntil(() => /кобальт|cobalt/iu.test(finalAnswer) && !!result.resultVoicedOutputAtMs &&
      result.events.some((e: any) => e.type === "session.commentary.appended" && e.clientEventId === "contract_ready"), 10000);
    result.assertions.verifiedResultReturnedToSameDelegation = true;
    result.assertions.nativeBackgroundGate = true;
  } catch (e) {
    result.failure = e instanceof Error ? e.message : "PROBE_FAILED";
    result.assertions.nativeBackgroundGate = false;
  } finally {
    stopped = true; clearTimeout(watchdog); if (timer) clearInterval(timer);
    await live.close();
    if (typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0 && seconds <= 120) {
      result.heldMicroUsd -= liveHold;
      result.spentMicroUsd += Math.ceil(seconds / 60 * RATE_MICRO_MINUTE);
      result.providerSeconds = seconds; result.usageUnknown = false;
    } else result.usageUnknown = true;
    result.firstVoicedOutputAtMs = firstAudioAt;
    result.inputTranscript = inputText; result.pendingAnswer = pendingAnswer; result.finalAnswer = finalAnswer;
    result.wallMs = Date.now() - begun; persist();
    console.log(JSON.stringify(result, null, 2));
  }
  if (!result.assertions.nativeBackgroundGate) process.exitCode = 1;
}
main().catch(e => { console.error(e instanceof Error ? e.message : "PROBE_FAILED"); process.exitCode = 1; });
