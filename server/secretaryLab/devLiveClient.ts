import WebSocket from "ws";

export const DEV_LIVE_MODELS = ["gpt-live-1", "gpt-live-1.1"] as const;
export type DevLiveModel = typeof DEV_LIVE_MODELS[number];
export const LIVE_ENDPOINT = "wss://api.openai.com/v1/live/sessions";
export function requireDevLive() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1") throw Error("LIVE_DEV_ONLY");
}
export function devLiveModel(value: unknown, fallback: DevLiveModel = "gpt-live-1"): DevLiveModel {
  if (value === undefined) return fallback;
  if (!DEV_LIVE_MODELS.includes(value as DevLiveModel)) throw Error("LIVE_MODEL_NOT_ALLOWED_NO_FALLBACK");
  return value as DevLiveModel;
}
export type DevLiveConfig = {
  model: DevLiveModel; store: false; instructions: string;
  audio: { format: { type: "audio/pcm" | "audio/pcmu"; rate: number }; output: { voice: string } };
  delegation: { type: "client" }; input: unknown[];
};
export type LiveSocketFactory = () => WebSocket;
/** No network until connect. No retry, model substitution, tools or recording. */
export class DevLiveClient {
  private socket?: WebSocket;
  private ready = false;
  private closing = false;
  private finalized = false;
  private closePromise?: Promise<boolean>;
  private finishClose?: (ok: boolean) => void;
  private startup?: ReturnType<typeof setTimeout>;
  constructor(
    readonly config: DevLiveConfig,
    private event: (event: any) => void,
    private factory: LiveSocketFactory = () => new WebSocket(LIVE_ENDPOINT, {
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    }),
  ) {}
  /** Default remains Dev-only. Only the purpose-specific HintFox subclass overrides this. */
  protected authorizeConnect() { requireDevLive(); }
  connect(): Promise<void> {
    this.authorizeConnect();
    if (this.socket || this.closing) return Promise.reject(Error("LIVE_SINGLE_USE"));
    return new Promise((resolve, reject) => {
      const socket = this.socket = this.factory();
      const fail = (reason: string) => {
        clearTimeout(this.startup);
        reject(Error(reason));
        this.event({ type: "transport_error", reason });
        socket.terminate();
      };
      this.startup = setTimeout(() => fail("LIVE_STARTUP_UNCONFIRMED"), 15_000);
      this.startup.unref?.();
      socket.on("open", () => {
        if (!this.closing) socket.send(JSON.stringify({ type: "session.start", session: this.config }));
      });
      socket.on("message", raw => {
        let e: any; try { e = JSON.parse(raw.toString()); } catch { fail("LIVE_INVALID_JSON"); return; }
        if (e.type === "session.started") {
          const s = e.session, c = this.config;
          if (s?.model !== c.model || s?.audio?.output?.voice !== c.audio.output.voice ||
              s?.audio?.format?.type !== c.audio.format.type || s?.audio?.format?.rate !== c.audio.format.rate ||
              s?.delegation?.type !== "client" || s?.delegation?.responses || s?.store === true) {
            fail("LIVE_CONFIGURATION_MISMATCH_NO_FALLBACK"); return;
          }
          if (this.closing) { socket.send(JSON.stringify({ type: "session.close" })); return; }
          this.ready = true; clearTimeout(this.startup); resolve();
        }
        if (e.type === "session.closed") {
          this.finalized = true;
          // Consumers capture terminal usage before close() resolves.
          this.event(e); this.finishClose?.(true); socket.close(); return;
        }
        if (e.type === "error" && !this.ready) reject(Error("LIVE_STARTUP_REJECTED_NO_FALLBACK"));
        if (!this.closing || e.type === "error") this.event(e);
      });
      socket.on("unexpected-response", (_req, res) => { res.resume(); fail("LIVE_ACCESS_REJECTED_NO_FALLBACK"); });
      socket.on("error", () => fail("LIVE_TRANSPORT_ERROR"));
      socket.on("close", (closeCode: number) => {
        clearTimeout(this.startup);
        if (!this.ready) reject(Error("LIVE_CLOSED_BEFORE_START"));
        this.finishClose?.(this.finalized);
        this.event({ type: "transport_closed", finalized: this.finalized, closeCode });
      });
    });
  }
  send(event: object) {
    if (!this.ready || this.closing || this.socket?.readyState !== WebSocket.OPEN) throw Error("LIVE_NOT_READY");
    if (this.socket.bufferedAmount > 512_000) throw Error("LIVE_BACKPRESSURE");
    this.socket.send(JSON.stringify(event));
  }
  close(): Promise<boolean> {
    if (this.closePromise) return this.closePromise;
    this.closing = true; clearTimeout(this.startup);
    this.closePromise = new Promise(resolve => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return; settled = true; clearTimeout(timer);
        this.socket?.close(); resolve(ok);
      };
      const timer = setTimeout(() => { this.socket?.terminate(); finish(false); }, 5000);
      timer.unref?.(); this.finishClose = finish;
      if (this.finalized) { finish(true); return; }
      if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) { this.socket?.terminate(); finish(false); return; }
      this.socket.send(JSON.stringify({ type: "session.close" }));
    });
    return this.closePromise;
  }
}
