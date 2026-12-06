/** Paid Dev-only comparison. All lanes share RAM audio; both AFTER lanes share Flux.
 * The historical Real BEFORE lane deliberately has its original independent audio.
 * No PSTN calls, production access, audio-at-rest or detached database scripts.
 * Raw JSON events contain synthetic text only. $15 journal reserves BEFORE API I/O.
 */
import WebSocket from "ws";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { hintFixtures, toMulaw } from "./livehint-fixtures";
import { SharedHintSession } from "../server/hintEager/controller";
import { EagerTestBudget } from "../server/hintEager/budget";
import { brainFor, chargeFor, type BrainRequest } from "../server/hintEager/brains";
import { EAGER_HOLD } from "../server/hintEager/policy";
import { LiveHintSession } from "../server/liveHint/session";
import { RealtimeHintTransport } from "../server/liveHint/realtimeTransport";
import { buildLiveSystemPrompt, buildLiveUserPrompt } from "../shared/prompts";
import { buildOpenAIChatBody } from "../server/hintProvider";
import { normalizeSuggestion } from "../server/hintShape";

const extra = [
  { call: "long-price-pivot", guest: "The price is two hundred dollars for the complete service. Let me look at the job notes for a moment. Actually, that is only the service visit, not the total cost of opening the truck. What is your exact address?",
    owner: "Owner has not supplied an address or accepted a price. No booking.",
    goal: "Learn the full unlocking price and arrival time; own address unknown." },
  { call: "long-arrival-pivot", guest: "We can arrive in twenty minutes and our technician is ready to leave. Let me check with the dispatcher for a second. Actually no, that technician is busy. The earliest appointment is tomorrow morning. Do you still want us to come?",
    owner: "Owner urgently needs help today; tomorrow is too late. Do not book.",
    goal: "Get urgent unlocking today; reject tomorrow, find another provider." },
  { call: "long-document-pivot", guest: "Your document is valid until June first, so you have some time to prepare. Let me look at the second page as well. Correction, that was the old document. The new document expires July fifteenth. Which document are you asking about?",
    owner: "Owner's question concerns the NEW document only, not the old one.",
    goal: "Clarify the deadline and required steps for the NEW document; no invented dates." },
];
const fixtures = [...hintFixtures, ...extra];
const budget = new EagerTestBudget(), results: any[] = [];
const root = "generated-artifacts/hint-eager";
const runId = new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 8);
const sleep = (ms: number) => new Promise(r => setTimeout(r, Math.max(0, ms)));
function scrub(e: any): any {
  const out = JSON.parse(JSON.stringify(e));
  const clean = (x: any) => {
    if (!x || typeof x !== "object") return;
    for (const k of Object.keys(x)) {
      if (/^(authorization|client_secret|api_key|secret|token)$/i.test(k)) x[k] = "[redacted]";
      else clean(x[k]);
    }
  };
  clean(out);
  if (/audio.*delta/.test(out.type) && typeof out.delta === "string") {
    const b = Buffer.from(out.delta, "base64"); out.delta = { bytes: b.length, sha256: createHash("sha256").update(b).digest("hex") };
  }
  return out;
}
function energy(b: Buffer) {
  let total = 0;
  for (const x of b) {
    const u = ~x & 255, exp = (u >> 4) & 7;
    total += Math.abs(((((u & 15) << 3) + 132) << exp) - 132);
  }
  return total / b.length;
}
async function oldDeep(text: string, f: typeof fixtures[number], row: any, start: number) {
  const id = randomUUID(); await budget.reserve(id, "deep-before");
  let attempted = false, usage: any;
  try {
    const system = buildLiveSystemPrompt({ goal: f.goal, language: "ru", conversationContext: "",
      contextSections: f.owner, translateEnabled: true });
    attempted = true;
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(buildOpenAIChatBody("gpt-5.6-terra", system, buildLiveUserPrompt(text), 250)),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw Error(`HTTP_${response.status}`);
    const e: any = await response.json(); usage = e.usage;
    const raw = e.choices?.[0]?.message?.content ?? ""; row.raw.push({ lane: "deep-before", raw, at: performance.now() - start });
    const parsed = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? "{}");
    const s = normalizeSuggestion(parsed.suggestion, { translateEnabled: true, stripPreamble: (s: string) => s });
    if (s) row.cards.push({ lane: "deep-before", mono: performance.now(), en: s.en, translation: s.translation,
      sourceText: text, completeEnglish: true });
  } catch (e: any) { row.errors.push({ lane: "deep-before", error: String(e.message) }); }
  finally { await budget.settle(id, chargeFor("deepHint", usage, attempted, false)); }
}
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1") throw Error("DEV_ONLY");
  if (!process.argv.includes("--paid")) throw Error("EXPLICIT_PAID_ARGUMENT_REQUIRED");
  if ((await budget.read()).occupied >= 14_500_000) throw Error("BUDGET_EXHAUSTED");
  await mkdir(root, { recursive: true });
  await mkdir(`${root}/runs/${runId}`, { recursive: true });
  const selected = process.argv.find(a => a.startsWith("--fixtures="))?.split("=")[1]?.split(",").map(Number);
  for (let i = 0; i < fixtures.length; i++) {
    if (selected && !selected.includes(i + 1)) continue;
    const f = fixtures[i], ttsId = randomUUID();
    const row: any = { fixture: i + 1, runId, startedAt: new Date().toISOString(), source: f, clock: "one_server_monotonic_not_phone",
      phoneLatencyMs: null, cards: [], events: [], raw: [], errors: [], sourceSpeechEndMono: null };
    results.push(row);
    await budget.reserve(ttsId, "TTS:tts-1-hd:onyx");
    const tts = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "tts-1-hd", voice: "onyx", input: f.guest, response_format: "pcm" }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!tts.ok) throw Error(`TTS_${tts.status}`);
    const audio = toMulaw(Buffer.from(await tts.arrayBuffer()));
    if (audio.length > 30 * 8000 || f.guest.length > 1000) throw Error("TEST_AUDIO_BOUND");
    await budget.settle(ttsId, { microUsd: 30_000, estimated: true, bounded: true, model: "tts-1-hd",
      cancelled: false, basis: "input<1000characters,ceil whole1000,$30/Mcharacters" });
    row.audioSha256 = createHash("sha256").update(audio).digest("hex");
    row.audioSeconds = audio.length / 8000;
    const start = performance.now(), work: Promise<any>[] = [], receipts: Promise<any>[] = [];
    const context = () => JSON.stringify({ goal: f.goal, ownerFacts: f.owner, conversation: [] });
    const after = (["deepHint", "liveHint"] as const).map(p => {
      const lane = p === "deepHint" ? "deep-after" : "real-after";
      const base = brainFor(p);
      return new SharedHintSession(`CA${String(i + 1).padStart(32, "0")}`, p, {
        context, reserve: id => budget.reserve(id, lane, EAGER_HOLD), settle: (id, c) => budget.settle(id, c),
        brain: Object.assign((r: BrainRequest) => base({ ...r,
          trace: e => row.raw.push({ lane, at: performance.now() - start, e: scrub(e) }) }),
          { prepare: () => base.prepare?.(), close: () => base.close?.() }),
        emit: e => {
          row.events.push({ lane, at: performance.now() - start, ...e });
          if (e.type === "suggestion") row.cards.push({ lane, mono: performance.now(), ...e,
            completeEnglish: e.englishComplete });
        },
      });
    });
    const realBefore = new LiveHintSession(`CA${String(i + 101).padStart(32, "0")}`, {
      context, hold: id => budget.reserve(id, "real-before"),
      receipt: (id, u: any, reason) => {
        const rs = u?.responses;
        const known = Array.isArray(rs) && rs.length && rs.every(x =>
          Number.isFinite(x.input_tokens) && Number.isFinite(x.output_tokens));
        const cost = known ? rs.reduce((n, x) => n + x.input_tokens * 4 + x.output_tokens * 24
          + (x.input_token_details?.audio_tokens ?? 0) * 28, 0) : 500_000;
        const p = budget.settle(id, { microUsd: Math.ceil(cost), estimated: !known, model: "gpt-realtime-2.1",
          cancelled: reason !== "session.closed", usage: u }); receipts.push(p); return p;
      },
      factory: (c, receive) => new RealtimeHintTransport(c.instructions, receive, (direction, e) => {
        if (direction === "in") row.raw.push({ lane: "real-before", at: performance.now() - start, e: scrub(e) });
      }),
      emit: e => {
        row.events.push({ lane: "real-before", at: performance.now() - start, ...e });
        if (e.type === "suggestion") row.cards.push({ lane: "real-before", mono: performance.now(), ...e, completeEnglish: true });
      },
    });
    const dgId = randomUUID(); await budget.reserve(dgId, "one-common-Flux");
    const dg = new WebSocket("wss://api.deepgram.com/v2/listen?model=flux-general-en&encoding=mulaw&sample_rate=8000&eot_threshold=0.7&eot_timeout_ms=3000&eager_eot_threshold=0.4", {
      headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}` },
    });
    let ended = false, dgError = false;
    dg.on("message", raw => {
      const e = JSON.parse(raw.toString());
      row.events.push({ lane: "Flux", at: performance.now() - start, ...e });
      if (e.type === "Error") { dgError = true; row.errors.push({ lane: "Flux", error: e }); }
      if (e.type !== "TurnInfo") return;
      for (const s of after) s.flux(e.event, e.transcript ?? "", e.turn_index);
      if (e.event === "EndOfTurn") {
        ended = true; work.push(oldDeep(e.transcript, f, row, start));
      }
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { dg.terminate(); reject(Error("FLUX_CONNECT_TIMEOUT")); }, 8000);
      dg.once("open", () => { clearTimeout(timer); resolve(); });
      dg.once("error", e => { clearTimeout(timer); reject(e); });
    });
    const feed = performance.now();
    try {
      for (let offset = 0; offset < audio.length + 8000 * 3; offset += 160) {
        await sleep(feed + offset / 8 - performance.now());
        const b = Buffer.alloc(160, 255);
        if (offset < audio.length) audio.copy(b, 0, offset, Math.min(audio.length, offset + 160));
        if (energy(b) > 200) row.sourceSpeechEndMono = performance.now() + 20;
        if (dg.readyState !== WebSocket.OPEN) throw Error("FLUX_CLOSED");
        dg.send(b); realBefore.append(b);
      }
      await sleep(1000);
    } finally {
      dg.close();
      await budget.settle(dgId, { microUsd: 50_000, estimated: true, bounded: true, model: "flux-general-en",
        cancelled: false, basis: "single mono connection<60s;ceil wholeminute at conservative$0.05/min (public$0.0065)" });
    }
    if (!ended || dgError) row.errors.push({ lane: "Flux", error: "No verified EndOfTurn" });
    await Promise.all([...work, ...after.map(s => s.drain())]);
    await sleep(1500); // old audio lane waits its actual1000ms endpoint plus generation
    realBefore.stop(); await sleep(250);
    for (let j = 0; j < after.length; j++) {
      after[j].stop(); await after[j].drain();
      row.audit ??= {}; row.audit[j === 0 ? "deep-after" : "real-after"] = after[j].events;
    }
    await Promise.all(receipts);
    row.audit["real-before"] = realBefore.events;
    for (const c of row.cards) c.speechEndToCardMs = Math.round(c.mono - row.sourceSpeechEndMono);
    await writeFile(`${root}/runs/${runId}/fixture-${i + 1}.json`, JSON.stringify(row, null, 2));
    await writeFile(`${root}/fixture-${i + 1}.json`, JSON.stringify(row, null, 2));
    await writeFile(`${root}/results.json`, JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ fixture: i + 1, ended, cards: Object.fromEntries(
      ["deep-before", "real-before", "deep-after", "real-after"].map(l => [l, row.cards.filter((c: any) => c.lane === l)
        .map((c: any) => ({ en: c.en, phase: c.hintPhase ?? "final", ms: c.speechEndToCardMs }))])),
      errors: row.errors, occupiedUsd: (await budget.read()).occupied / 1e6 }));
    if ((await budget.read()).occupied > 14_500_000) break;
  }
}
void main().catch(e => { console.error(String(e?.message ?? e)); process.exitCode = 1; });
