import WebSocket from "ws";
import { models, EAGER_HOLD } from "./policy";
import type { HintProvider } from "../liveHint/policy";
import type { Charge } from "./budget";
import { observe, chargeFor, tokens } from "./accounting";
export { chargeFor } from "./accounting";

export type BrainRequest = { system: string; text: string; signal: AbortSignal; delta: (text: string) => void;
  trace?: (event: any) => void; progress?: (charge: Charge) => void; cache?: boolean };
export type BrainResult = { raw: string; charge: Charge; completed: boolean; error?: string };
export type Brain = ((r: BrainRequest) => Promise<BrainResult>) & { prepare?: () => void; close?: () => void };
export const terraBrain: Brain = async r => {
  let raw = "", usage: any, attempted = false, completed = false, error: string | undefined;
  let observation: ReturnType<typeof observe> | undefined;
  let checkpoint = 0;
  const progress = () => {
    if (observation && Date.now() - checkpoint >= 100) {
      checkpoint = Date.now();
      r.progress?.(chargeFor("deepHint", undefined, attempted, r.signal.aborted,
        { ...observation, outputTokens: tokens(raw), outputBytes: Buffer.byteLength(raw) }));
    }
  };
  try {
    if (Buffer.byteLength(r.system + r.text) > 60_000) throw Error("HINT_INPUT_BOUND");
    try { observation = observe(r.system, r.text); } catch {}
    r.signal.throwIfAborted(); attempted = true;
    r.progress?.(chargeFor("deepHint", undefined, true, false, observation));
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: models.deepHint, messages: [{ role: "system", content: r.system },
        { role: "user", content: r.text }], stream: true, stream_options: { include_usage: true },
        max_completion_tokens: 512, reasoning_effort: "none",
        ...(r.cache === false ? {} : { prompt_cache_key: "talkhint-shared-hint-v3" }) }), signal: r.signal,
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
        if (typeof d === "string") { raw += d; progress(); if (!r.signal.aborted) r.delta(d); }
      }
    }
  } catch (e: any) { error = String(e?.message ?? "unknown").slice(0, 300); }
  return { raw, completed: completed && !r.signal.aborted, error,
    charge: chargeFor("deepHint", usage, attempted, r.signal.aborted,
      observation ? { ...observation, outputTokens: tokens(raw), outputBytes: Buffer.byteLength(raw) } : undefined) };
};

type Prepared = { ws: WebSocket; configSent: boolean; echo?: any; frames: any[]; timer: ReturnType<typeof setTimeout> };
function realtimeRequest(r: BrainRequest, prepared?: Prepared): Promise<BrainResult> { return new Promise(resolve => {
  if (Buffer.byteLength(r.system + r.text) > 60_000) {
    resolve({ raw: "", completed: false, charge: chargeFor("liveHint", undefined, false, false) }); return;
  }
  let raw = "", usage: any, attempted = false, completed = false, done = false, responseId: string | undefined,
    error: string | undefined;
  let observation: ReturnType<typeof observe> | undefined;
  let checkpoint = 0;
  try { observation = observe(r.system, r.text); } catch {}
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
      charge: chargeFor("liveHint", usage, attempted, r.signal.aborted,
        observation ? { ...observation, outputTokens: tokens(raw), outputBytes: Buffer.byteLength(raw) } : undefined) });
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
        r.progress?.(chargeFor("liveHint", undefined, true, false, observation));
        send({ type: "response.create", response: { conversation: "none", output_modalities: ["text"],
          instructions: r.system, max_output_tokens: 512,
          input: [{ type: "message", role: "user", content: [{ type: "input_text", text: r.text }] }] } });
      } else if (e.type === "response.created") {
        responseId = e.response?.id; if (r.signal.aborted) cancel();
      } else if (e.type === "response.output_text.delta" && e.response_id === responseId) {
        raw += e.delta;
        if (observation && Date.now() - checkpoint >= 100) {
          checkpoint = Date.now();
          r.progress?.(chargeFor("liveHint", undefined, true, r.signal.aborted,
            { ...observation, outputTokens: tokens(raw), outputBytes: Buffer.byteLength(raw) }));
        }
        if (!r.signal.aborted) r.delta(e.delta);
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
export const katHintBrain: Brain = async r => {
  let raw = "", usage: any, attempted = false, completed = false, error: string | undefined;
  let observation: ReturnType<typeof observe> | undefined;
  let checkpoint = 0;
  const progress = () => {
    if (observation && Date.now() - checkpoint >= 100) {
      checkpoint = Date.now();
      r.progress?.(chargeFor("katHint", undefined, attempted, r.signal.aborted,
        { ...observation, outputTokens: tokens(raw), outputBytes: Buffer.byteLength(raw) }));
    }
  };
  try {
    if (Buffer.byteLength(r.system + r.text) > 60_000) throw Error("HINT_INPUT_BOUND");
    try { observation = observe(r.system, r.text); } catch {}
    r.signal.throwIfAborted(); attempted = true;
    r.progress?.(chargeFor("katHint", undefined, true, false, observation));
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: models.katHint,
        instructions: r.system,
        input: [{ role: "user", content: r.text }],
        reasoning: { effort: "low" },
        max_output_tokens: 350,
        stream: true,
        ...(r.cache === false ? {} : { prompt_cache_key: "talkhint-kathint-v1" }),
      }),
      signal: r.signal,
    });
    if (!response.ok || !response.body) {
      const body: any = await response.json().catch(() => ({}));
      throw Error(`KATHINT_HTTP_${response.status}: ${String(body?.error?.message ?? "").slice(0, 240)}`);
    }
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      const lines = pending.split("\n"); pending = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const dataStr = line.slice(6).trim();
        if (!dataStr || dataStr === "[DONE]") continue;
        const e = JSON.parse(dataStr);
        r.trace?.(e);
        if (e.type === "response.output_text.delta" && typeof e.delta === "string") {
          raw += e.delta; progress(); if (!r.signal.aborted) r.delta(e.delta);
        } else if (e.type === "response.completed") {
          if (e.response?.usage) usage = e.response.usage;
          completed = e.response?.status === "completed" || !!raw.trim();
        } else if (e.type === "response.failed" || e.type === "error") {
          error = String(e.response?.error?.message ?? e.error?.message ?? e.type).slice(0, 300);
        }
      }
    }
  } catch (e: any) { error = String(e?.message ?? "unknown").slice(0, 300); }
  return { raw, completed: completed && !r.signal.aborted, error,
    charge: chargeFor("katHint", usage, attempted, r.signal.aborted,
      observation ? { ...observation, outputTokens: tokens(raw), outputBytes: Buffer.byteLength(raw) } : undefined) };
};

export const brainFor = (p: HintProvider): Brain =>
  p === "deepHint" ? terraBrain : p === "katHint" ? katHintBrain : warmRealtime();
