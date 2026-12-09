import WebSocket from "ws";
import {
  CLONE_SPEECH_MAX_TEXT_CHARS,
  CLONE_SPEECH_MAX_ULAW_BYTES,
  isSafeEnglishTranslation,
} from "./cloneSpeech";

const CARTESIA_WS_URL = "wss://api.cartesia.ai/tts/websocket";
const CARTESIA_VERSION = "2026-08-14";
const CARTESIA_MODEL = "sonic-3.6";
const OPEN_TIMEOUT_MS = 10_000;
const CONTEXT_IDLE_TIMEOUT_MS = 20_000;

export interface CartesiaStreamContextHandlers {
  onChunk: (ulaw: Buffer, receivedAtMs: number) => void;
  onDone: () => void;
  onError: (error: Error) => void;
}

export interface CartesiaStreamClient {
  openContext(contextId: string, voiceId: string, handlers: CartesiaStreamContextHandlers): void;
  sendDelta(contextId: string, text: string, continueStream: boolean): void;
  cancelContext(contextId: string): void;
  close(): void;
}

export type CartesiaStreamFactory = () => CartesiaStreamClient;

interface ActiveContext {
  voiceId: string;
  handlers: CartesiaStreamContextHandlers;
  totalChars: number;
  totalAudioBytes: number;
  sentAnyText: boolean;
  closed: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
}

/** Validate a single streaming delta chunk before it ever leaves the server. */
export function isSafeEnglishDelta(chunk: string): boolean {
  if (!chunk) return true;
  if (!chunk.trim()) {
    // Allow pure ASCII whitespace between words/sentences.
    for (let i = 0; i < chunk.length; i++) {
      const code = chunk.charCodeAt(i);
      if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false;
    }
    return true;
  }
  return isSafeEnglishTranslation(chunk);
}

/**
 * Persistent per-call WebSocket client for Cartesia streaming TTS.
 * Supports multiple concurrent context_ids (e.g. synthesizing turn N+1 while
 * turn N finishes playing out to Twilio) in direct 8 kHz μ-law line format.
 */
export function createCartesiaStreamClient(apiKey = process.env.CARTESIA_API_KEY): CartesiaStreamClient {
  if (!apiKey) {
    throw new Error("Owner cloned voice is unavailable: Cartesia is not configured");
  }

  const contexts = new Map<string, ActiveContext>();
  const pendingMessages: string[] = [];
  let ws: WebSocket | null = null;
  let closed = false;
  let openTimer: ReturnType<typeof setTimeout> | undefined;

  const failAll = (error: Error) => {
    for (const [id, ctx] of Array.from(contexts.entries())) {
      if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
      contexts.delete(id);
      if (!ctx.closed) {
        ctx.closed = true;
        ctx.handlers.onError(error);
      }
    }
  };

  const resetIdleTimer = (contextId: string, ctx: ActiveContext) => {
    if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
    ctx.idleTimer = setTimeout(() => {
      const current = contexts.get(contextId);
      if (!current || current.closed) return;
      contexts.delete(contextId);
      current.closed = true;
      current.handlers.onError(new Error("Cartesia streaming synthesis timed out"));
    }, CONTEXT_IDLE_TIMEOUT_MS);
    ctx.idleTimer.unref?.();
  };

  const ensureSocket = () => {
    if (closed) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    const url = `${CARTESIA_WS_URL}?api_key=${encodeURIComponent(apiKey)}&cartesia_version=${CARTESIA_VERSION}`;
    const socket = new WebSocket(url);
    ws = socket;
    if (openTimer) clearTimeout(openTimer);
    openTimer = setTimeout(() => {
      if (ws === socket && socket.readyState === WebSocket.CONNECTING) {
        try { socket.terminate(); } catch {}
        failAll(new Error("Cartesia WebSocket connection timed out"));
      }
    }, OPEN_TIMEOUT_MS);
    openTimer.unref?.();

    socket.on("open", () => {
      if (openTimer) { clearTimeout(openTimer); openTimer = undefined; }
      if (closed || ws !== socket) {
        try { socket.close(); } catch {}
        return;
      }
      while (pendingMessages.length && socket.readyState === WebSocket.OPEN) {
        socket.send(pendingMessages.shift()!);
      }
    });

    socket.on("message", (raw: WebSocket.RawData) => {
      if (closed || ws !== socket) return;
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const contextId = typeof msg?.context_id === "string" ? msg.context_id : "";
      const ctx = contextId ? contexts.get(contextId) : undefined;
      if (!ctx || ctx.closed) return;

      if (msg.type === "chunk" && typeof msg.data === "string") {
        const buf = Buffer.from(msg.data, "base64");
        if (!buf.length) return;
        ctx.totalAudioBytes += buf.length;
        if (ctx.totalAudioBytes > CLONE_SPEECH_MAX_ULAW_BYTES) {
          if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
          contexts.delete(contextId);
          ctx.closed = true;
          ctx.handlers.onError(new Error("Owner cloned voice exceeded the call limit"));
          return;
        }
        resetIdleTimer(contextId, ctx);
        ctx.handlers.onChunk(buf, Date.now());
      } else if (msg.type === "done") {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        contexts.delete(contextId);
        ctx.closed = true;
        ctx.handlers.onDone();
      } else if (msg.type === "error") {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        contexts.delete(contextId);
        ctx.closed = true;
        const message = typeof msg.error === "string" ? msg.error : `Cartesia error (${msg.status_code ?? "unknown"})`;
        ctx.handlers.onError(new Error(message));
      }
    });

    socket.on("error", (err: Error) => {
      if (openTimer) { clearTimeout(openTimer); openTimer = undefined; }
      if (closed || ws !== socket) return;
      ws = null;
      pendingMessages.length = 0;
      failAll(new Error(`Cartesia WebSocket error: ${err.message}`));
    });

    socket.on("close", () => {
      if (openTimer) { clearTimeout(openTimer); openTimer = undefined; }
      if (ws === socket) ws = null;
      if (!closed && contexts.size > 0) {
        pendingMessages.length = 0;
        failAll(new Error("Cartesia WebSocket closed unexpectedly"));
      }
    });
  };

  const sendJson = (payload: object) => {
    if (closed) return;
    const encoded = JSON.stringify(payload);
    ensureSocket();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(encoded);
    } else {
      pendingMessages.push(encoded);
    }
  };

  // Pre-warm the WebSocket as soon as the call bridge initializes.
  ensureSocket();

  return {
    openContext(contextId, voiceId, handlers) {
      if (closed) throw new Error("Cartesia stream client is closed");
      if (!voiceId.trim()) throw new Error("Owner cloned voice received an invalid voice ID");
      const ctx: ActiveContext = {
        voiceId,
        handlers,
        totalChars: 0,
        totalAudioBytes: 0,
        sentAnyText: false,
        closed: false,
      };
      contexts.set(contextId, ctx);
      resetIdleTimer(contextId, ctx);
      ensureSocket();
    },

    sendDelta(contextId, text, continueStream) {
      const ctx = contexts.get(contextId);
      if (!ctx || ctx.closed) return;
      if (text.length > 0 && !isSafeEnglishDelta(text)) {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        contexts.delete(contextId);
        ctx.closed = true;
        ctx.handlers.onError(new Error("Owner cloned voice received an invalid English translation"));
        return;
      }
      ctx.totalChars += text.length;
      if (ctx.totalChars > CLONE_SPEECH_MAX_TEXT_CHARS) {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        contexts.delete(contextId);
        ctx.closed = true;
        ctx.handlers.onError(new Error("Owner cloned voice translation exceeded text limit"));
        return;
      }
      if (!text && !ctx.sentAnyText && !continueStream) {
        // Nothing was ever sent for this context; close cleanly.
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        contexts.delete(contextId);
        ctx.closed = true;
        ctx.handlers.onDone();
        return;
      }
      if (text.trim().length > 0) ctx.sentAnyText = true;
      resetIdleTimer(contextId, ctx);
      sendJson({
        model_id: CARTESIA_MODEL,
        voice: { mode: "id", id: ctx.voiceId },
        language: "en",
        output_format: { container: "raw", encoding: "pcm_mulaw", sample_rate: 8_000 },
        context_id: contextId,
        transcript: text,
        continue: continueStream,
      });
    },

    cancelContext(contextId) {
      const ctx = contexts.get(contextId);
      if (ctx) {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        ctx.closed = true;
        contexts.delete(contextId);
      }
      if (!closed && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ context_id: contextId, cancel: true }));
      }
    },

    close() {
      if (closed) return;
      closed = true;
      if (openTimer) { clearTimeout(openTimer); openTimer = undefined; }
      for (const ctx of Array.from(contexts.values())) {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        ctx.closed = true;
      }
      contexts.clear();
      pendingMessages.length = 0;
      if (ws) {
        try { ws.close(); } catch {}
        ws = null;
      }
    },
  };
}
