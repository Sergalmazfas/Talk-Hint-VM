import WebSocket from "ws";
import {
  CLONE_SPEECH_MAX_TEXT_CHARS,
  CLONE_SPEECH_MAX_ULAW_BYTES,
  resolveTranslatorElevenLabsModel,
} from "./cloneSpeech";
import {
  isSafeEnglishDelta,
  type CartesiaStreamClient,
  type CartesiaStreamContextHandlers,
} from "./cartesiaStream";

const ELEVENLABS_WS_BASE = "wss://api.elevenlabs.io/v1/text-to-speech";
const OPEN_TIMEOUT_MS = 10_000;
const CONTEXT_IDLE_TIMEOUT_MS = 20_000;

export type ElevenLabsStreamClient = CartesiaStreamClient;
export type ElevenLabsStreamFactory = (voiceId: string, modelId?: string) => ElevenLabsStreamClient;

interface SocketSlot {
  ws: WebSocket;
  opened: boolean;
  pendingMessages: string[];
  openTimer?: ReturnType<typeof setTimeout>;
  dead: boolean;
}

interface ActiveContext {
  slot: SocketSlot;
  handlers: CartesiaStreamContextHandlers;
  totalChars: number;
  totalAudioBytes: number;
  sentAnyText: boolean;
  closed: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
}

/**
 * Per-call ElevenLabs WebSocket stream-input client (direct 8 kHz μ-law).
 * ElevenLabs stream-input uses one WebSocket per utterance/context, so we keep
 * one pre-warmed standby socket ready to eliminate handshake latency on turn start.
 */
export function createElevenLabsStreamClient(
  defaultVoiceId: string,
  apiKey = process.env.ELEVENLABS_API_KEY,
  modelId: string = resolveTranslatorElevenLabsModel(),
): ElevenLabsStreamClient {
  if (!apiKey) {
    throw new Error("Owner cloned voice is unavailable: ElevenLabs is not configured");
  }

  const contexts = new Map<string, ActiveContext>();
  let standby: { voiceId: string; slot: SocketSlot } | null = null;
  let closed = false;

  const buildUrl = (voiceId: string) =>
    `${ELEVENLABS_WS_BASE}/${encodeURIComponent(voiceId)}/stream-input?model_id=${encodeURIComponent(modelId)}&output_format=ulaw_8000&inactivity_timeout=60`;

  const closeSlot = (slot: SocketSlot) => {
    slot.dead = true;
    if (slot.openTimer) { clearTimeout(slot.openTimer); slot.openTimer = undefined; }
    slot.pendingMessages.length = 0;
    try {
      if (slot.ws.readyState === WebSocket.OPEN || slot.ws.readyState === WebSocket.CONNECTING) {
        slot.ws.close();
      }
    } catch {}
  };

  const sendOnSlot = (slot: SocketSlot, payload: object) => {
    if (slot.dead) return;
    const encoded = JSON.stringify(payload);
    if (slot.opened && slot.ws.readyState === WebSocket.OPEN) {
      slot.ws.send(encoded);
    } else {
      slot.pendingMessages.push(encoded);
    }
  };

  const createSlot = (voiceId: string, onFatalError?: (err: Error) => void): SocketSlot => {
    const ws = new WebSocket(buildUrl(voiceId), { headers: { "xi-api-key": apiKey } });
    const slot: SocketSlot = { ws, opened: false, pendingMessages: [], dead: false };

    slot.openTimer = setTimeout(() => {
      if (!slot.opened && !slot.dead) {
        closeSlot(slot);
        onFatalError?.(new Error("ElevenLabs WebSocket connection timed out"));
      }
    }, OPEN_TIMEOUT_MS);
    slot.openTimer.unref?.();

    ws.on("open", () => {
      if (slot.openTimer) { clearTimeout(slot.openTimer); slot.openTimer = undefined; }
      if (closed || slot.dead) {
        closeSlot(slot);
        return;
      }
      slot.opened = true;
      // BOS frame initializes generation config immediately on connect.
      ws.send(JSON.stringify({
        text: " ",
        generation_config: { chunk_length_schedule: [50, 120, 160, 290] },
      }));
      while (slot.pendingMessages.length && ws.readyState === WebSocket.OPEN) {
        ws.send(slot.pendingMessages.shift()!);
      }
    });

    ws.on("error", () => {
      if (slot.openTimer) { clearTimeout(slot.openTimer); slot.openTimer = undefined; }
      slot.dead = true;
      if (standby?.slot === slot) standby = null;
    });

    ws.on("close", () => {
      if (slot.openTimer) { clearTimeout(slot.openTimer); slot.openTimer = undefined; }
      slot.dead = true;
      if (standby?.slot === slot) standby = null;
    });

    return slot;
  };

  const prewarm = (voiceId: string) => {
    if (closed || !voiceId.trim()) return;
    if (standby && standby.voiceId === voiceId && !standby.slot.dead &&
      (standby.slot.ws.readyState === WebSocket.OPEN || standby.slot.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (standby) {
      closeSlot(standby.slot);
      standby = null;
    }
    standby = { voiceId, slot: createSlot(voiceId) };
  };

  const resetIdleTimer = (contextId: string, ctx: ActiveContext) => {
    if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
    ctx.idleTimer = setTimeout(() => {
      const current = contexts.get(contextId);
      if (!current || current.closed) return;
      contexts.delete(contextId);
      current.closed = true;
      closeSlot(current.slot);
      current.handlers.onError(new Error("ElevenLabs streaming synthesis timed out"));
    }, CONTEXT_IDLE_TIMEOUT_MS);
    ctx.idleTimer.unref?.();
  };

  const attachContextListeners = (contextId: string, ctx: ActiveContext) => {
    const { ws } = ctx.slot;

    ws.on("message", (raw: WebSocket.RawData) => {
      if (closed || ctx.closed) return;
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (typeof msg?.audio === "string" && msg.audio.length > 0) {
        const buf = Buffer.from(msg.audio, "base64");
        if (buf.length > 0) {
          ctx.totalAudioBytes += buf.length;
          if (ctx.totalAudioBytes > CLONE_SPEECH_MAX_ULAW_BYTES) {
            if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
            contexts.delete(contextId);
            ctx.closed = true;
            closeSlot(ctx.slot);
            ctx.handlers.onError(new Error("Owner cloned voice exceeded the call limit"));
            return;
          }
          resetIdleTimer(contextId, ctx);
          ctx.handlers.onChunk(buf, Date.now());
        }
      }
      if (msg?.isFinal === true) {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        contexts.delete(contextId);
        ctx.closed = true;
        closeSlot(ctx.slot);
        ctx.handlers.onDone();
      } else if (msg?.error) {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        contexts.delete(contextId);
        ctx.closed = true;
        closeSlot(ctx.slot);
        const message = typeof msg.message === "string" ? msg.message : String(msg.error);
        ctx.handlers.onError(new Error(`ElevenLabs stream error: ${message}`));
      }
    });

    ws.on("error", (err: Error) => {
      if (closed || ctx.closed) return;
      if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
      contexts.delete(contextId);
      ctx.closed = true;
      closeSlot(ctx.slot);
      ctx.handlers.onError(new Error(`ElevenLabs WebSocket error: ${err.message}`));
    });

    ws.on("close", () => {
      if (closed || ctx.closed) return;
      if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
      contexts.delete(contextId);
      ctx.closed = true;
      ctx.handlers.onError(new Error("ElevenLabs WebSocket closed unexpectedly"));
    });
  };

  // Pre-warm first standby socket as soon as the call bridge starts.
  if (defaultVoiceId.trim()) prewarm(defaultVoiceId);

  return {
    openContext(contextId, voiceId, handlers) {
      if (closed) throw new Error("ElevenLabs stream client is closed");
      if (!voiceId.trim()) throw new Error("Owner cloned voice received an invalid voice ID");

      let slot: SocketSlot;
      if (standby && standby.voiceId === voiceId && !standby.slot.dead &&
        (standby.slot.ws.readyState === WebSocket.OPEN || standby.slot.ws.readyState === WebSocket.CONNECTING)) {
        slot = standby.slot;
        standby = null;
      } else {
        slot = createSlot(voiceId, (err) => {
          const current = contexts.get(contextId);
          if (!current || current.closed) return;
          if (current.idleTimer) clearTimeout(current.idleTimer);
          contexts.delete(contextId);
          current.closed = true;
          current.handlers.onError(err);
        });
      }

      const ctx: ActiveContext = {
        slot,
        handlers,
        totalChars: 0,
        totalAudioBytes: 0,
        sentAnyText: false,
        closed: false,
      };
      contexts.set(contextId, ctx);
      attachContextListeners(contextId, ctx);
      resetIdleTimer(contextId, ctx);
    },

    sendDelta(contextId, text, continueStream) {
      const ctx = contexts.get(contextId);
      if (!ctx || ctx.closed) return;
      if (text.length > 0 && !isSafeEnglishDelta(text)) {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        contexts.delete(contextId);
        ctx.closed = true;
        closeSlot(ctx.slot);
        ctx.handlers.onError(new Error("Owner cloned voice received an invalid English translation"));
        return;
      }
      ctx.totalChars += text.length;
      if (ctx.totalChars > CLONE_SPEECH_MAX_TEXT_CHARS) {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        contexts.delete(contextId);
        ctx.closed = true;
        closeSlot(ctx.slot);
        ctx.handlers.onError(new Error("Owner cloned voice translation exceeded text limit"));
        return;
      }
      if (!text && !ctx.sentAnyText && !continueStream) {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        contexts.delete(contextId);
        ctx.closed = true;
        closeSlot(ctx.slot);
        ctx.handlers.onDone();
        return;
      }
      if (text.trim().length > 0) ctx.sentAnyText = true;
      resetIdleTimer(contextId, ctx);

      if (text.length > 0) {
        sendOnSlot(ctx.slot, { text, try_trigger_generation: true });
      }
      if (!continueStream) {
        // EOS frame flushes remaining audio and triggers isFinal: true.
        sendOnSlot(ctx.slot, { text: "" });
        // Pre-warm next standby socket while this turn finishes playing.
        prewarm(defaultVoiceId);
      }
    },

    cancelContext(contextId) {
      const ctx = contexts.get(contextId);
      if (!ctx) return;
      if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
      ctx.closed = true;
      contexts.delete(contextId);
      closeSlot(ctx.slot);
      prewarm(defaultVoiceId);
    },

    close() {
      if (closed) return;
      closed = true;
      for (const ctx of Array.from(contexts.values())) {
        if (ctx.idleTimer) clearTimeout(ctx.idleTimer);
        ctx.closed = true;
        closeSlot(ctx.slot);
      }
      contexts.clear();
      if (standby) {
        closeSlot(standby.slot);
        standby = null;
      }
    },
  };
}
