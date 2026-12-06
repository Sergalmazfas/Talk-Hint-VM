import WebSocket from "ws";
import { models, EAGER_HOLD } from "./policy";
import type { HintProvider } from "../liveHint/policy";
import type { Charge } from "./budget";

export type BrainRequest = { system: string; text: string; signal: AbortSignal; delta: (text: string) => void;
  trace?: (event: any) => void };
export type BrainResult = { raw: string; charge: Charge; completed: boolean; error?: string };
export type Brain = ((r: BrainRequest) => Promise<BrainResult>) & { prepare?: () => void; close?: () => void };
/** Frozen public tariffs. Known usage is priced conservatively, not an invoice:
 * Terra uncached input <=$2.50/M including possible1.25x cache writes, cached
 * reads $0.20/M, output $12/M. Realtime text $4/$0.40/$24. Never reprice history. */
export function chargeFor(provider: HintProvider, usage: any, attempted: boolean, cancelled: boolean): Charge {
  const input = usage?.input_tokens ?? usage?.prompt_tokens;
  const output = usage?.output_tokens ?? usage?.completion_tokens;
  const cached = usage?.input_token_details?.cached_tokens ?? usage?.prompt_tokens_details?.cached_tokens ?? 0;
  const known = Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0 &&
    Number.isSafeInteger(cached) && cached >= 0 && cached <= input;
  return { model: models[provider], cancelled, usage,
    basis: known ? "known_usage_frozen_tariff_upper_including_cache_write_where_possible" : "unknown_usage_full_hold",
    estimated: attempted && !known,
    microUsd: !attempted ? 0 : known ? Math.ceil((input - cached) * (provider === "deepHint" ? 2.5 : 4)
      + cached * (provider === "deepHint" ? 0.2 : 0.4)
      + output * (provider === "deepHint" ? 12 : 24)) : EAGER_HOLD };
}
export const terraBrain: Brain = async r => {
  let raw = "", usage: any, attempted = false, completed = false, error: string | undefined;
  try {
    if (Buffer.byteLength(r.system + r.text) > 60_000) throw Error("HINT_INPUT_BOUND");
    r.signal.throwIfAborted(); attempted = true;
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: models.deepHint, messages: [{ role: "system", content: r.system },
        { role: "user", content: r.text }], stream: true, stream_options: { include_usage: true },
        max_completion_tokens: 512, reasoning_effort: "none" }), signal: r.signal,
    });
    if (!response.ok || !response.body) {
      const body: any = await response.json().catch(() => ({}));
      throw Error(`HINT_HTTP_${response.status}: ${String(body?.error?.message ?? "").slice(0, 240)}`);
    }
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      const lines = pending.split("\n"); pending = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        if (line.trim() === "data: [DONE]") continue;
        const e = JSON.parse(line.slice(6));
        r.trace?.(e);
        if (e.usage) usage = e.usage;
        if (e.choices?.[0]?.finish_reason === "stop") completed = true;
        const d = e.choices?.[0]?.delta?.content;
        if (typeof d === "string") { raw += d; r.delta(d); }
      }
    }
  } catch (e: any) { error = String(e?.message ?? "unknown").slice(0, 300); }
  return { raw, completed: completed && !r.signal.aborted, error,
    charge: chargeFor("deepHint", usage, attempted, r.signal.aborted) };
};

type Prepared = { ws: WebSocket; configSent: boolean; echo?: any; frames: any[]; timer: ReturnType<typeof setTimeout> };
function realtimeRequest(r: BrainRequest, prepared?: Prepared): Promise<BrainResult> { return new Promise(resolve => {
  if (Buffer.byteLength(r.system + r.text) > 60_000) {
    resolve({ raw: "", completed: false, charge: chargeFor("liveHint", undefined, false, false) }); return;
  }
  let raw = "", usage: any, attempted = false, completed = false, done = false, responseId: string | undefined,
    error: string | undefined;
  const ws = prepared?.ws ?? new WebSocket("wss://api.openai.com/v1/realtime?model=" + models.liveHint,
    { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` } });
  if (prepared) {
    clearTimeout(prepared.timer);
    for (const captured of prepared.frames) r.trace?.({ ...captured.e, capturePhase: "prewarm", capturedAtMono: captured.at });
  }
  const finish = () => {
    if (done) return; done = true;
    clearTimeout(timer); clearTimeout(cancelTimer); r.signal.removeEventListener("abort", cancel);
    if (ws.readyState === WebSocket.OPEN) ws.close(); else ws.terminate();
    resolve({ raw, completed: completed && !r.signal.aborted, error,
      charge: chargeFor("liveHint", usage, attempted, r.signal.aborted) });
  };
  const send = (e: object) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(e)); };
  let cancelTimer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (!attempted) { finish(); return; }
    send({ type: "response.cancel", ...(responseId ? { response_id: responseId } : {}) });
    cancelTimer ??= setTimeout(finish, 1500);
  };
  const timer = setTimeout(finish, 15_000);
  r.signal.addEventListener("abort", cancel, { once: true });
  ws.on("open", () => {
    if (r.signal.aborted) { finish(); return; }
    if (prepared?.configSent) return;
    send({ type: "session.update", session: { type: "realtime", model: models.liveHint,
      output_modalities: ["text"], max_output_tokens: 512, reasoning: { effort: "minimal" }, tools: [] } });
  });
  const receive = (e: any, trace = true) => {
    try {
      if (trace) r.trace?.(e);
      if (e.type === "session.updated") {
        if (e.session?.model !== models.liveHint || JSON.stringify(e.session.output_modalities) !== '["text"]' ||
          e.session?.reasoning?.effort !== "minimal") {
          finish(); return;
        }
        if (attempted || r.signal.aborted) return;
        attempted = true;
        send({ type: "response.create", response: { conversation: "none", output_modalities: ["text"],
          instructions: r.system, max_output_tokens: 512,
          input: [{ type: "message", role: "user", content: [{ type: "input_text", text: r.text }] }] } });
      } else if (e.type === "response.created") {
        responseId = e.response?.id; if (r.signal.aborted) cancel();
      } else if (e.type === "response.output_text.delta" && e.response_id === responseId) {
        raw += e.delta; if (!r.signal.aborted) r.delta(e.delta);
      } else if (e.type === "response.done" && e.response?.id === responseId) {
        usage = e.response.usage; completed = e.response.status === "completed"; finish();
      } else if (e.type === "error" && r.signal.aborted && e.error?.code === "response_cancel_not_active") {
        // response.done can already be in flight; collect its usage rather than
        // turning a harmless cancellation race into an unknown full hold.
        return;
      } else if (e.type === "error" || /audio\.delta$/.test(e.type)) {
        error = String(e.error?.message ?? e.type).slice(0, 300); finish();
      }
    } catch { finish(); }
  };
  ws.on("message", data => { try { receive(JSON.parse(data.toString())); } catch { finish(); } });
  ws.on("close", finish); ws.on("error", finish);
  if (r.signal.aborted) cancel();
  else if (prepared?.echo) receive(prepared.echo, false);
}); }
export const realtimeBrain: Brain = r => realtimeRequest(r);

/** A free text-only handshake overlaps listening. No audio or input text is
 * sent, no response is created until run() AFTER its financial reservation.
 * Each response still owns its socket, so cancellation cannot cross epochs. */
function warmRealtime(): Brain {
  let warm: Prepared | undefined, closed = false;
  const prepare = () => {
    if (closed || warm && warm.ws.readyState <= WebSocket.OPEN) return;
    const ws = new WebSocket("wss://api.openai.com/v1/realtime?model=" + models.liveHint,
      { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` } });
    const p: Prepared = { ws, configSent: false, frames: [], timer: setTimeout(() => ws.terminate(), 12_000) };
    p.timer.unref?.(); warm = p;
    ws.on("error", () => {});
    ws.on("open", () => {
      p.configSent = true;
      ws.send(JSON.stringify({ type: "session.update", session: { type: "realtime", model: models.liveHint,
        output_modalities: ["text"], max_output_tokens: 512, reasoning: { effort: "minimal" }, tools: [] } }));
    });
    const capture = (data: WebSocket.RawData) => {
      try {
        const e = JSON.parse(data.toString());
        if (p.frames.length < 8) p.frames.push({ e, at: performance.now() });
        if (e.type === "session.updated") p.echo = e;
      } catch {}
    };
    ws.on("message", capture);
    ws.once("close", () => { clearTimeout(p.timer); ws.removeListener("message", capture); });
  };
  const brain: Brain = r => {
    let p = warm; warm = undefined;
    if (p && p.ws.readyState > WebSocket.OPEN) { clearTimeout(p.timer); p = undefined; }
    const result = realtimeRequest(r, p);
    prepare(); // one empty spare socket, never a second paid response
    return result;
  };
  brain.prepare = prepare;
  brain.close = () => { closed = true; if (warm) { clearTimeout(warm.timer); warm.ws.terminate(); warm = undefined; } };
  return brain;
}
export const brainFor = (p: HintProvider): Brain => p === "deepHint" ? terraBrain : warmRealtime();
