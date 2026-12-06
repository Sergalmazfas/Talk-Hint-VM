import WebSocket from "ws";
import { liveHintDev } from "./policy";

type Factory = () => WebSocket;
/** Purpose-specific Dev-only adapter. Does not alter HintFox/Secretary transports.
 * Real text-only output, PCMU input, explicit commit after our speech endpoint.
 * One scoped socket per utterance: no response can cross into a newer epoch.
 */
export class RealtimeHintTransport {
  readonly model = "gpt-realtime-2.1";
  private ws?: WebSocket;
  private ready = false;
  private closing = false;
  private committed = false;
  private closePromise?: Promise<boolean>;
  private responseId?: string;
  private usages: unknown[] = [];
  constructor(private instructions: string, private event: (e: any) => void,
    private trace?: (direction: "in" | "out", event: any) => void,
    private factory: Factory = () => new WebSocket("wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1", {
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    })) {}
  connect(): Promise<void> {
    if (!liveHintDev()) return Promise.reject(Error("LIVEHINT_DEV_ONLY"));
    if (this.ws || this.closing) return Promise.reject(Error("HINT_TRANSPORT_SINGLE_USE"));
    return new Promise((resolve, reject) => {
      const ws = this.ws = this.factory();
      const timer = setTimeout(() => { reject(Error("REALTIME_STARTUP_TIMEOUT")); void this.close(); }, 15_000);
      timer.unref?.();
      const fail = (reason: string) => { clearTimeout(timer); reject(Error(reason)); this.event({ type: "transport_error", reason }); };
      ws.on("open", () => this.sendRaw({ type: "session.update", session: {
        type: "realtime", model: "gpt-realtime-2.1", instructions: this.instructions,
        output_modalities: ["text"], max_output_tokens: 350, tools: [],
        audio: { input: { format: { type: "audio/pcmu" }, turn_detection: null } },
      } }));
      ws.on("message", bytes => {
        let e: any; try { e = JSON.parse(bytes.toString()); } catch { fail("REALTIME_INVALID_JSON"); return; }
        this.trace?.("in", e);
        if (e.type === "session.updated" && !this.ready) {
          const s = e.session;
          if (s?.model !== "gpt-realtime-2.1" || s?.output_modalities?.length !== 1 ||
            s.output_modalities[0] !== "text" || s?.audio?.input?.format?.type !== "audio/pcmu" ||
            s?.audio?.input?.turn_detection != null) {
            fail("REALTIME_CONFIGURATION_MISMATCH"); void this.close(); return;
          }
          this.ready = true; clearTimeout(timer); resolve();
        }
        if (e.type === "response.created") this.responseId = e.response?.id;
        if (e.type === "response.output_text.delta" && e.response_id !== this.responseId) return;
        if (e.type === "response.done") {
          if (e.response?.usage) this.usages.push(e.response.usage);
          if (e.response?.status !== "completed") {
            this.event({ type: "error", code: "REALTIME_RESPONSE_NOT_COMPLETED", detail: e.response?.status_details }); return;
          }
        }
        if (/^response\.(output_)?audio/.test(e.type)) {
          this.event({ type: "error", code: "REALTIME_UNEXPECTED_AUDIO" }); return;
        }
        this.event(e);
        if (e.type === "error" && !this.ready) fail("REALTIME_STARTUP_REJECTED");
      });
      ws.on("unexpected-response", (_r, res) => { res.resume(); fail(`REALTIME_HTTP_${res.statusCode}`); });
      ws.on("error", () => fail("REALTIME_SOCKET_ERROR"));
      ws.on("close", (code: number) => {
        clearTimeout(timer);
        if (!this.ready) reject(Error("REALTIME_CLOSED_BEFORE_READY"));
        this.event({ type: "transport_closed", closeCode: code });
      });
    });
  }
  private sendRaw(e: any) {
    if (this.ws?.readyState !== WebSocket.OPEN) throw Error("REALTIME_SOCKET_NOT_OPEN");
    if (this.ws.bufferedAmount > 512_000) throw Error("REALTIME_BACKPRESSURE");
    this.trace?.("out", e.type === "input_audio_buffer.append" ? { type: e.type, audioBytes: Buffer.from(e.audio, "base64").length } : e);
    this.ws.send(JSON.stringify(e));
  }
  send(e: any) {
    if (!this.ready || this.closing) throw Error("REALTIME_NOT_READY");
    if (e.type !== "session.input_audio.append") throw Error("REALTIME_COMMAND_NOT_ALLOWED");
    // Silence after commit must not become an uncommitted second input buffer.
    if (!this.committed) this.sendRaw({ type: "input_audio_buffer.append", audio: e.audio });
  }
  finishInput() {
    if (this.committed) return;
    if (!this.ready || this.closing) throw Error("REALTIME_NOT_READY");
    this.committed = true;
    this.sendRaw({ type: "input_audio_buffer.commit" });
    this.sendRaw({ type: "response.create", response: { output_modalities: ["text"] } });
  }
  close(): Promise<boolean> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = new Promise(resolve => {
      const ws = this.ws;
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return; settled = true;
        clearTimeout(timer);
        this.event({ type: "session.closed", synthetic: true, source: "local_realtime_socket_close",
          usage: this.usages.length ? { scope: "response_usage_not_session_invoice", responses: this.usages } : null });
        resolve(ok);
      };
      const timer = setTimeout(() => { ws?.terminate(); finish(false); }, 2000);
      timer.unref?.();
      if (!ws || ws.readyState === WebSocket.CLOSED) { finish(true); return; }
      ws.once("close", () => finish(true));
      if (ws.readyState === WebSocket.CONNECTING) ws.terminate(); else ws.close(1000, "hint_turn_complete");
    });
    return this.closePromise;
  }
}
