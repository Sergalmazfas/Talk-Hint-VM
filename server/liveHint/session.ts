import { randomUUID } from "node:crypto";
import type { LiveTransport } from "../voice/liveTransport";
import type { LiveConfig } from "../voice/liveTransport";
import { parseHintCard, config } from "./policy";
import { RealtimeHintTransport } from "./realtimeTransport";

type Transport = Pick<LiveTransport, "connect" | "send" | "close"> & { finishInput?(): void; model?: string };
export interface LiveHintDeps {
  hold(id: string): Promise<void>;
  receipt(id: string, usage: unknown, reason: string): Promise<void>;
  context(): string;
  emit(frame: Record<string, unknown>): void;
  factory?(config: LiveConfig, receive: (event: any) => void): Transport;
  /** Opt-in synthetic diagnostics ONLY. No trace is installed for normal calls. */
  trace?(direction: "in" | "out", event: Record<string, unknown>, epoch: number): void;
}
type Turn = { id: string; epoch: number; utteranceId: number; ai?: Transport;
  ready: boolean; closed: boolean; delivered: boolean; queue: Buffer[]; text: string;
  endAt: number | null; startedAt: number; textComplete?: boolean; responseComplete?: boolean;
  timer?: ReturnType<typeof setTimeout> };

/** Audio-only trigger, independent of Deepgram final. Never forwards ANY model audio.
 * The native Live candidate had no reliable turn/cancel ID. The selected Realtime
 * text adapter also uses scoped transports, plus its real response IDs. Even a late
 * FIRST delta cannot be mislabelled. Handshake cost stays in recorded evidence.
 */
export class LiveHintSession {
  static readonly END_SILENCE_MS = 1000;
  private turn?: Turn;
  private epoch = 0;
  private speaking = false;
  private silence = 0;
  private stopped = false;
  private lastVoiced = 0;
  private prerecord: Buffer[] = [];
  private lastCard = "";
  readonly events: Record<string, unknown>[] = [];
  constructor(readonly callSid: string, private deps: LiveHintDeps) {}
  private audit(e: Record<string, unknown>) {
    if (this.events.length < 200) this.events.push({ ...e, at: Date.now() });
  }
  append(bytes: Buffer) {
    if (this.stopped || bytes.length !== 160) return; // Twilio 20 ms, no accelerated buffering/replay.
    let energy = 0;
    for (let i = 0; i < bytes.length; i++) {
      const v = bytes[i];
      const u = (~v) & 255, sample = (((u & 15) << 3) + 132) << ((u >> 4) & 7);
      energy += (sample - 132) ** 2;
    }
    const voiced = Math.sqrt(energy / bytes.length) > 700;
    if (voiced && !this.speaking) {
      this.speaking = true;
      this.begin();
    }
    if (voiced) { this.lastVoiced = Date.now(); this.silence = 0; }
    else if (this.speaking) {
      this.silence += 20;
      if (this.silence >= LiveHintSession.END_SILENCE_MS) {
        this.speaking = false;
        if (this.turn) this.turn.endAt = this.lastVoiced;
        this.audit({ stage: "server_energy_end", epoch: this.epoch, basis: "server_arrival_not_phone_clock" });
        if (this.turn?.ready) {
          try { this.turn.ai?.finishInput?.(); } catch { this.end(this.turn, "LIVEHINT_TRANSPORT_ERROR"); }
        }
        if (this.turn) this.deliver(this.turn);
      }
    }
    const t = this.turn;
    if (t && !t.closed) {
      if (t.ready) this.send(t, bytes);
      else if (t.queue.length < 100) t.queue.push(Buffer.from(bytes));
      else this.end(t, "STARTUP_AUDIO_OVERFLOW");
    }
    this.prerecord.push(Buffer.from(bytes));
    if (this.prerecord.length > 5) this.prerecord.shift();
  }
  private begin() {
    if (this.turn) this.end(this.turn, "superseded");
    const t: Turn = { id: randomUUID(), epoch: ++this.epoch, utteranceId: 1_000_000 + this.epoch,
      queue: this.prerecord.slice(), text: "", ready: false, closed: false, delivered: false, endAt: null, startedAt: Date.now() };
    this.turn = t;
    // Additive lifecycle hook: Mac 018 hides stale card without changing its layout.
    this.deps.emit({ type: "hint_invalidated", provider: "liveHint", callSid: this.callSid,
      utteranceId: t.utteranceId, epoch: t.epoch });
    this.audit({ stage: "guest_start", epoch: t.epoch });
    void this.open(t);
  }
  private async open(t: Turn) {
    try {
      await this.deps.hold(t.id); // durable, atomic BEFORE any paid connection
      if (t.closed || this.stopped) return;
      const make = this.deps.factory ?? ((c, e) => new RealtimeHintTransport(c.instructions, e));
      const startConfig = config(this.deps.context());
      this.deps.trace?.("out", { type: "session.start", session: startConfig }, t.epoch);
      t.ai = make(startConfig, e => this.receive(t, e));
      t.timer = setTimeout(() => this.end(t, "turn_duration_limit"), 30_000);
      t.timer.unref?.();
      await t.ai.connect();
      if (t.closed || this.stopped) { void t.ai.close(); return; }
      t.ready = true;
      this.audit({ stage: "ready", epoch: t.epoch, startupMs: Date.now() - t.startedAt });
      for (const b of t.queue.splice(0)) this.send(t, b);
      if (t.endAt !== null && !this.speaking) t.ai.finishInput?.();
    } catch { this.end(t, "LIVEHINT_UNAVAILABLE"); }
  }
  private send(t: Turn, bytes: Buffer) {
    try {
      this.deps.trace?.("out", { type: "session.input_audio.append", audioBytes: bytes.length }, t.epoch);
      t.ai?.send({ type: "session.input_audio.append", audio: bytes.toString("base64") });
    }
    catch { this.end(t, "LIVEHINT_TRANSPORT_ERROR"); }
  }
  private receive(t: Turn, e: any) {
    this.deps.trace?.("in", e, t.epoch);
    if (e.type === "session.closed") {
      void this.deps.receipt(t.id, e.usage ?? null, "session.closed").catch(() => {});
      this.end(t, "provider_closed"); return;
    }
    if (t !== this.turn || t.closed || this.stopped) return;
    if (e.type === "response.output_text.done") {
      if (typeof e.text !== "string" || e.text !== t.text) { this.end(t, "LIVEHINT_TEXT_MISMATCH"); return; }
      t.textComplete = true; return;
    }
    if (e.type === "response.done") {
      if (e.response?.status !== "completed") { this.end(t, "LIVEHINT_PROTOCOL_ERROR"); return; }
      t.responseComplete = true; this.deliver(t); return;
    }
    if (e.type === "session.output_audio.delta") {
      if (!this.events.some(x => x.stage === "audio_discarded" && x.epoch === t.epoch))
        this.audit({ stage: "audio_discarded", epoch: t.epoch });
      return; // HARD SINK: never socket/iPhone/PSTN
    }
    if (e.type === "session.output_transcript.delta" || e.type === "response.output_text.delta") {
      if (!t.text.length) this.audit({ stage: "first_output_transcript", epoch: t.epoch });
      if (typeof e.delta !== "string" || t.text.length + e.delta.length > 2000) { this.end(t, "INVALID_CARD"); return; }
      t.text += e.delta;
      this.deliver(t);
    } else if (["error", "transport_error", "transport_closed", "delegation.requested", "session.delegation.requested"].includes(e.type))
      this.end(t, "LIVEHINT_PROTOCOL_ERROR");
  }
  private deliver(t: Turn) {
      if (t !== this.turn || t.closed || this.stopped) return;
      if (t.ai?.model === "gpt-realtime-2.1" && (!t.textComplete || !t.responseComplete)) return;
      try {
        const card = parseHintCard(t.text);
        if (t.delivered || this.speaking || t.endAt === null) return;
        const identity = JSON.stringify(card);
        if (identity === this.lastCard) { t.delivered = true; this.audit({ stage: "duplicate_dropped", epoch: t.epoch }); return; }
        t.delivered = true; this.lastCard = identity;
        const first = card.options[0];
        this.deps.emit({ type: "suggestion", en: first.en, translation: first.translation,
          ...(card.options.length === 2 ? { options: card.options, hint_type: "CHOICE" } : { hint_type: "DIRECT" }),
          source: "liveHint", provider: "liveHint", model: t.ai?.model ?? "gpt-live-1.1", epoch: t.epoch,
          utteranceId: t.utteranceId, callSid: this.callSid });
        this.audit({ stage: "card_sent", epoch: t.epoch, utteranceId: t.utteranceId, text: first.en,
          latencyServerEstimateMs: Date.now() - t.endAt, phoneLatencyMs: null });
      } catch {
        // No raw content in diagnostics; one marker distinguishes schema failure
        // from absent output without accumulating personal speech.
        if (!this.events.some(x => x.stage === "card_incomplete_or_invalid" && x.epoch === t.epoch))
          this.audit({ stage: "card_incomplete_or_invalid", epoch: t.epoch });
      }
  }
  private end(t: Turn, reason: string) {
    if (t.closed) return;
    t.closed = true; clearTimeout(t.timer); t.queue.length = 0;
    this.audit({ stage: "closed", epoch: t.epoch, reason, invalidOrIncomplete: !t.delivered });
    if (t.ai) {
      this.deps.trace?.("out", { type: "session.close", reason }, t.epoch);
      void t.ai.close().then(ok => this.deps.receipt(t.id, null, ok ? "closed_usage_pending" : "unknown"))
      .catch(() => this.deps.receipt(t.id, null, "close_failed")).catch(() => {});
    }
    if (!["superseded", "call_ended", "provider_closed"].includes(reason))
      this.deps.emit({ type: "hint_provider_error", provider: "liveHint", callSid: this.callSid, code: reason });
  }
  stop() { this.stopped = true; if (this.turn) this.end(this.turn, "call_ended"); this.prerecord.length = 0; }
}
