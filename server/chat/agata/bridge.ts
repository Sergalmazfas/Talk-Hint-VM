import type WebSocket from "ws";
import type { ChatService, VoiceStreamEvent } from "../service";
import type { AgataStore } from "./store";
import { AgataProvider } from "./provider";
import { isPlanAcknowledgement } from "../planAcknowledgement";
import { approvalFromTranscript, digest, readbackSpoken, transcriptSchema, type Turn } from "./policy";
import { explicitVoiceApproval } from "../voicePlan";
import { AgataWsTrace, safeAgataFailure } from "./wsTrace";
import { ChatError } from "../contracts";
import { agataRetryNotice } from "./instructions";
import { AgataTurnLedger } from "./turns";
import { caseVoiceNotice } from "../../assistants/notice";

/** No telephone tools, dialer, confirmation or plan backend imports. All generation uses ChatService. */
export class AgataBridge {
  private stopped = false;
  private epoch = 0;
  private reply?: string;
  private responseId = 0;
  private transcript: Turn[] = [];
  private readback?: { text: string; start: number; interrupted: boolean };
  private turnKey?: string;
  private replyStart?: number;
  private userMessageId?: string;
  private userTurnCount?: number;
  private readonly turns: AgataTurnLedger;
  private generatingEpoch?: number;
  // Chat admission can commit after Retell revises the turn. Drain it (and cancel
  // its late reply) before admitting another turn, not the whole model response.
  private admission: Promise<void> = Promise.resolve();
  private idle: ReturnType<typeof setTimeout>;
  private deadline: ReturnType<typeof setTimeout>;
  private activityKey = "";
  constructor(private socket: WebSocket, private row: any, private chat: ChatService,
    private store: AgataStore, private provider: AgataProvider,
    private release: () => void = () => {}, private trace?: AgataWsTrace) {
    this.reply = row.evidence?.replyId;
    this.turnKey = row.evidence?.turnKey;
    this.userMessageId = row.evidence?.userMessageId;
    this.userTurnCount = row.evidence?.userTurnCount;
    if (Number.isSafeInteger(row.evidence?.replyTranscriptStart) && row.evidence.replyTranscriptStart >= 0)
      this.replyStart = row.evidence.replyTranscriptStart;
    this.turns = new AgataTurnLedger(row.evidence);
    this.idle = setTimeout(() => void this.finish("silence_30s"), 30_000);
    const left = Math.max(0, row.max_seconds * 1000 - (Date.now() - new Date(row.created_at).getTime()));
    this.deadline = setTimeout(() => void this.finish("session_limit"), left);
    this.idle.unref(); this.deadline.unref();
  }
  start() {
    this.send({ response_type: "config", config: { auto_reconnect: true, call_details: true } });
    this.send({ response_type: "response", response_id: 0, content: "", content_complete: true });
    // Serializes control decisions; model generation runs separately and is cancellable.
    let serial = Promise.resolve();
    this.socket.on("message", data => {
      serial = serial.then(async () => {
        try { await this.event(JSON.parse(data.toString())); }
        catch (error) {
          this.trace?.failure("control_event", error, this.responseId);
          if (error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError"))
            await this.finish("protocol_or_storage_error", error, "control_event");
          else await this.roundFailed(error, this.epoch, "control_event");
        }
      });
    });
    this.socket.on("close", () => void this.disconnect());
    this.socket.on("error", () => void this.disconnect());
  }
  /** The next response/reminder requested BY Retell is the safe speaking turn.
   * agent_interrupt would interrupt the owner, even with a quiet heuristic. */
  async deliverAssistant(responseId: number, complete: boolean) {
    const runtime = this.chat.assistants;
    if (!runtime || this.stopped || !Number.isSafeInteger(responseId) ||
        this.socket.readyState !== 1) return false;
    try {
      const session = await this.store.own(this.row.user_id, this.row.id);
      if (!session.evidence?.joined || this.stopped) return false;
      if (!await runtime.store.authorized(this.row.user_id, this.row.conversation_id, this.row.id)) return false;
      const result = await runtime.store.delivery(this.row.user_id, this.row.conversation_id, this.row.id);
      if (!result || this.stopped || this.socket.readyState !== 1) return false;
      const current = await runtime.store.get(this.row.user_id, this.row.conversation_id, result.task.id);
      if (!current || current.generation !== result.task.generation || this.stopped) return false;
      this.send({ response_type: "metadata", metadata: { type: "assistant.case.updated",
        caseId: result.task.id, state: result.task.state, generation: result.task.generation } });
      this.send({ response_type: "response", response_id: responseId,
        content: caseVoiceNotice(result), content_complete: complete });
      // Retell has no receipt for this response frame. Never claim a device/playback ACK.
      await runtime.store.sentUnverified(result.task, this.row.id);
      return true;
    } catch { console.warn("[Assistants] Agata notification unavailable; result remains in chat"); }
    return false;
  }
  private send(event: any) {
    if (this.socket.readyState === 1) {
      this.socket.send(JSON.stringify(event));
      this.trace?.sent(event);
    }
  }
  private activity(turns: Turn[]) {
    const key = digest(JSON.stringify(turns.map(t => [t.role, t.content])));
    if (key !== this.activityKey) {
      this.activityKey = key;
      clearTimeout(this.idle);
      this.idle = setTimeout(() => void this.finish("silence_30s"), 30_000);
      this.idle.unref();
    }
  }
  private async cancel() {
    this.epoch++;
    await this.admission;
    if (this.reply) {
      try { await this.chat.cancelVoice(this.row.user_id, this.row.conversation_id, this.reply, true); }
      catch { /* Never retry generation or execute a tool after cancellation. */ }
    }
    try {
      await this.chat.assistants?.store?.cancelQueuedForSession?.(
        this.row.user_id, this.row.conversation_id, this.row.id,
      );
    } catch { /* Non-fatal: already running tasks finish quietly. */ }
  }
  async event(event: any) {
    if (this.stopped) return;
    if (event.interaction_type === "ping_pong") {
      this.send({ response_type: "ping_pong", timestamp: event.timestamp }); return;
    }
    if (event.interaction_type === "call_details") return; // authorization is performed at socket admission
    if (!["update_only", "response_required", "reminder_required"].includes(event.interaction_type)) return;
    if (event.interaction_type === "response_required" &&
      (!Number.isSafeInteger(event.response_id) || event.response_id <= this.responseId)) return;
    const turns = transcriptSchema.parse(event.transcript ?? []);
    if (event.interaction_type === "response_required") {
      this.responseId = event.response_id;
      const last = turns.at(-1);
      if (last?.role === "user") {
        const key = this.turns.key(turns.filter(t => t.role === "user").length, last.content);
        if (this.turns.has(key)) {
          this.trace?.event("turn_replay_suppressed", { responseId: this.responseId,
            active: this.generatingEpoch === this.epoch, currentTurn: key === this.turnKey });
          // An in-flight identical request uses the new response id, but never restarts
          // generation or resets its output cursor. Completed/reconnected replies stay silent.
          if (this.generatingEpoch !== this.epoch)
            this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true });
          return;
        }
      }
    }
    this.activity(turns);
    this.transcript = turns;
    const complete = !!this.readback && !this.readback.interrupted &&
      readbackSpoken(turns, this.readback.start, this.readback.text);
    const following = this.readback ? turns.slice(this.readback.start).filter(t => t.role === "user") : [];
    if (this.readback && following.length &&
      (!complete || following.some(t => !explicitVoiceApproval(t.content)))) this.readback.interrupted = true;
    // Persist transcript and its revocation together; confirmation locks this same row.
    await this.store.evidence(this.row.id, { providerTranscript: turns,
      readbackComplete: complete && !this.readback?.interrupted,
      ...(!complete || this.readback?.interrupted ? { approvalReady: false } : {}) });
    if (this.reply && this.replyStart !== undefined) await this.store.played(this.row.user_id, this.row.conversation_id, this.reply,
      turns.slice(this.replyStart).filter(t => t.role === "agent").map(t => t.content).join("\n"),
      complete && !this.readback?.interrupted);
    if (event.turntaking === "user_turn") {
      if (this.readback && !readbackSpoken(turns, this.readback.start, this.readback.text))
        this.readback.interrupted = true;
      await this.store.evidence(this.row.id, { orbState: "listening", approvalReady: false });
      await this.cancel();
    }
    if (event.turntaking === "agent_turn")
      await this.store.evidence(this.row.id, { orbState: "speaking" });
    if (event.interaction_type === "reminder_required") {
      if (Number.isSafeInteger(event.response_id)) await this.deliverAssistant(event.response_id, true);
      return; // Silence reminders never call the model or create paid work.
    }
    if (event.interaction_type !== "response_required") return;
    this.trace?.event("response_requested", { responseId: this.responseId,
      userTurns: turns.filter(t => t.role === "user").length,
      characters: turns.at(-1)?.content.length ?? 0 });
    const last = turns.at(-1);
    if (!last || last.role !== "user" || !last.content.trim()) {
      this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true }); return;
    }
    const session = await this.store.own(this.row.user_id, this.row.id);
    if (!session.evidence?.joined) {
      this.trace?.event("response_deferred", { reason: "native_not_joined", responseId: this.responseId });
      this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true }); return;
    }
    const key = this.turns.key(turns.filter(t => t.role === "user").length, last.content);
    if (key === this.turnKey) {
      // Reconnection/replayed Retell event must not add a duplicate user message or model request.
      this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true }); return;
    }
    // Installed minimal-Orb clients retain neutral acknowledgements + card/Start.
    // Only a client explicitly opting into this separate card stage can arm consent.
    if (this.row.evidence?.cardConfirmationVersion === 1 && this.readback && !this.readback.interrupted &&
      approvalFromTranscript(turns, this.readback.start, this.readback.text)) {
      this.turnKey = key;
      await this.store.evidence(this.row.id, { turnKey: key, handledTurnKeys: this.turns.remember(key), approvalReady: true, approvalAt: Date.now(),
        approvalText: last.content, orbState: "listening" });
      // Native app polls the trusted session state and uses the existing explicit approval/review flow.
      // Agata itself NEVER confirms, saves a Hint plan or starts Katya.
      this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true });
      return;
    }
    await this.cancel();
    if (this.stopped || this.responseId !== event.response_id) return;
    await this.deliverAssistant(event.response_id, false);
    const userTurnCount = turns.filter(t => t.role === "user").length;
    if (userTurnCount === this.userTurnCount && this.userMessageId && this.reply) {
      const previous = await this.chat.repo.one(this.row.user_id, this.row.conversation_id, this.reply);
      // Retell can retain the turn count when the owner says yes before card audio starts.
      // Never hide the completed card in that case; this is a new neutral acknowledgement.
      if (!(previous.status === "complete" && previous.action && isPlanAcknowledgement(last.content))) {
        await this.chat.repo.supersedeAgataTurn(this.row.user_id,this.row.conversation_id,this.userMessageId,this.reply);
        // Admission of the replacement starts asynchronously (and can itself be
        // superseded before store.own resolves). Never leave a hidden reply as
        // the current pointer in that gap. A genuine missing/foreign reply above
        // still fails closed; this is not a catch for NOT_FOUND.
        this.reply = undefined;
        this.userMessageId = undefined;
        this.userTurnCount = undefined;
      }
    }
    this.turnKey = key;
    this.readback = undefined;
    this.replyStart = turns.length;
    const epoch = this.epoch, response = this.responseId;
    await this.store.evidence(this.row.id, { turnKey: key, handledTurnKeys: this.turns.remember(key),
      replyId: this.reply ?? null, userMessageId: this.userMessageId ?? null, userTurnCount: this.userTurnCount ?? null,
      card: null, readbackComplete: false, lastResponseError: null,
      approvalReady: false, orbState: "thinking" });
    this.generatingEpoch = epoch;
    void this.respond(last.content, turns.length, epoch, response, userTurnCount).catch(error => {
      if (this.stopped || epoch !== this.epoch) return;
      return this.roundFailed(error, epoch, "chat_response");
    }).finally(() => {
      if (this.generatingEpoch === epoch) this.generatingEpoch = undefined;
    });
  }
  private async roundFailed(error: unknown, epoch: number, stage: string) {
    if (this.stopped || epoch !== this.epoch) return;
    this.trace?.failure(stage, error, this.responseId);
    // Losing ownership/admission is not a retryable model round. Budgets remain fail-closed.
    if (error instanceof ChatError && ["UNAUTHORIZED", "NOT_FOUND", "AGATA_SESSION_NOT_ACTIVE",
      "AGATA_CALL_SCOPE_REJECTED"].includes(error.code))
      return this.finish("session_unavailable", error, stage);
    try { await this.responseFailed(this.responseId, epoch, safeAgataFailure(error).code); }
    catch (noticeError) {
      this.trace?.failure("round_notice", noticeError, this.responseId);
      // No automatic model retry. If durable evidence is temporarily unavailable, keep
      // the authenticated transport alive but do not perform another paid/tool operation.
      if (!this.stopped && epoch === this.epoch && this.socket.readyState === 1) {
        try { this.send({ response_type: "response", response_id: this.responseId,
          content: agataRetryNotice(this.row.evidence?.language ?? "en"), content_complete: true }); }
        catch (transportError) { await this.finish("transport_unavailable", transportError, "round_notice"); }
      }
    }
  }
  private async responseFailed(response: number, epoch: number, code: string) {
    if (this.stopped || epoch !== this.epoch) return;
    this.readback = undefined;
    this.trace?.event("chat_response_failed", { code, responseId: response });
    await this.store.evidence(this.row.id, { lastResponseError: { code, responseId: response },
      card: null, approvalReady: false, readbackComplete: false, orbState: "listening" });
    if (this.stopped || epoch !== this.epoch) return;
    // A fixed service notice, not another model call, fabricated reply or automatic retry.
    this.send({ response_type: "response", response_id: this.responseId,
      content: agataRetryNotice(this.row.evidence?.language ?? "en"), content_complete: true });
  }
  private async respond(text: string, transcriptStart: number, epoch: number, response: number, userTurnCount: number) {
    const current = await this.store.own(this.row.user_id, this.row.id);
    if (this.stopped || epoch !== this.epoch) return;
    if (!current.evidence?.joined) throw Error("AGATA_CLIENT_NOT_JOINED");
    const seed = digest(this.row.id + this.turnKey);
    const request = `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-a${seed.slice(17, 20)}-${seed.slice(20, 32)}`;
    const canDirectStream = typeof this.chat.subscribeVoice === "function";
    let resolveStream!: () => void;
    const streamDone = new Promise<void>(r => { resolveStream = r; });
    let streamed = false;
    let settled = false;
    const finishStream = () => { if (!settled) { settled = true; resolveStream(); } };
    const unsubscribe = canDirectStream ? this.chat.subscribeVoice(request, (ev: VoiceStreamEvent) => {
      if (this.stopped || epoch !== this.epoch || settled) { finishStream(); return; }
      if (ev.type === "delta") {
        if (ev.text) {
          streamed = true;
          this.send({ response_type: "response", response_id: this.responseId, content: ev.text, content_complete: false });
        }
        return;
      }
      if (ev.type === "interrupted") {
        this.trace?.event("round_interrupted", { responseId: this.responseId });
        this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true });
        finishStream();
        return;
      }
      if (ev.type === "failed") {
        void (async () => {
          if (ev.code.startsWith("AGATA_")) {
            await this.store.evidence(this.row.id, { budgetExceeded: ev.code === "AGATA_DAILY_BUDGET_REACHED",
              voiceErrorCode: ev.code, approvalReady: false });
            await this.finish(ev.code === "AGATA_DAILY_BUDGET_REACHED" ? "daily_budget_reached" : "voice_budget_guard",
              new ChatError(ev.code, 503), "budget");
          } else {
            await this.responseFailed(response, epoch, ev.code);
          }
          finishStream();
        })().catch(() => finishStream());
        return;
      }
      if (ev.type === "complete") {
        void (async () => {
          const range = ev.action?.voiceReadback;
          if (range) {
            const readbackText = ev.text.slice(range.offset, range.offset + range.length);
            if (readbackText) {
              this.send({ response_type: "response", response_id: this.responseId, content: readbackText, content_complete: false });
            }
            this.readback = { text: readbackText, start: transcriptStart, interrupted: false };
            await this.store.evidence(this.row.id, { card: { messageId: ev.messageId, planHash: ev.action!.planHash },
              readback: this.readback.text, readbackComplete: false, approvalReady: false });
          } else if (!streamed && ev.text) {
            this.send({ response_type: "response", response_id: this.responseId, content: ev.text, content_complete: false });
          }
          this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true });
          finishStream();
        })().catch(() => finishStream());
      }
    }) : () => {};
    try {
    const admission = (async () => {
      const sent = await this.chat.send(this.row.user_id, this.row.conversation_id, {
        clientRequestId: request, text, attachmentIds: [], mode: "voice", language: this.row.evidence?.language ?? "en",
        ...(this.row.evidence?.context ? { context: this.row.evidence.context } : {}),
      }, false, true, this.store.modelMeter(this.row.user_id,this.row.conversation_id,this.row.id),
       this.row.evidence?.cardConfirmationVersion === 1, this.row.id);
      const reply = sent.reply.id;
      if (this.stopped || epoch !== this.epoch) {
        await this.chat.cancelVoice(this.row.user_id, this.row.conversation_id, reply, true); finishStream(); return;
      }
      this.reply = reply;
      this.userMessageId = sent.message.id;
      this.userTurnCount = userTurnCount;
      await this.store.evidence(this.row.id, { replyId: this.reply, replyTranscriptStart: transcriptStart,
        userMessageId:this.userMessageId,userTurnCount:this.userTurnCount });
      return sent;
    })();
    // Keep control cancellation awaitable even if admission rejects. The original
    // rejection still reaches respond's error handler, with its safe trace code.
    this.admission = admission.then(() => {}, () => {});
    const sent = await admission;
    if (!sent) return;
    const reply = sent.reply.id;
    // Direct generator streaming on real ChatService (zero DB polling).
    if (canDirectStream && sent.created && sent.reply.status === "queued") {
      await streamDone;
      if (this.stopped || epoch !== this.epoch) {
        await this.chat.cancelVoice(this.row.user_id, this.row.conversation_id, reply, true).catch(() => {});
      }
      return;
    }
    let offset = 0;
    let readingCard = false;
    while (!this.stopped && epoch === this.epoch) {
      const message = await this.chat.repo.one(this.row.user_id, this.row.conversation_id, reply);
      if (this.stopped || epoch !== this.epoch) break;
      if(message.errorCode?.startsWith("AGATA_")){
        await this.store.evidence(this.row.id,{budgetExceeded:message.errorCode==="AGATA_DAILY_BUDGET_REACHED",
          voiceErrorCode:message.errorCode,approvalReady:false});
        await this.finish(message.errorCode==="AGATA_DAILY_BUDGET_REACHED"?"daily_budget_reached":"voice_budget_guard",
          new ChatError(message.errorCode, 503), "budget");
        return;
      }
      if (message.errorCode === "GENERATION_INTERRUPTED") {
        this.trace?.event("round_interrupted", { responseId: this.responseId });
        this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true });
        return;
      }
      if (!["queued", "generating", "complete"].includes(message.status)) {
        await this.responseFailed(response, epoch, message.errorCode ?? "AGATA_ROUND_FAILED");
        return;
      }
      const range = message.action?.voiceReadback;
      if (range && !readingCard) { readingCard = true; offset = 0; }
      const spoken = range ? message.text.slice(range.offset, range.offset + range.length)
        : message.action ? "" : message.text;
      if (spoken.length > offset) {
        this.send({ response_type: "response", response_id: this.responseId, content: spoken.slice(offset), content_complete: false });
        offset = spoken.length;
      }
      if (!["queued", "generating"].includes(message.status)) {
        if (message.action?.voiceReadback && message.status === "complete") {
          const { offset: start, length } = message.action.voiceReadback;
          this.readback = { text: message.text.slice(start, start + length), start: transcriptStart, interrupted: false };
          await this.store.evidence(this.row.id, { card: { messageId: message.id, planHash: message.action.planHash },
            readback: this.readback.text, readbackComplete: false, approvalReady: false });
        }
        this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true });
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await this.chat.cancelVoice(this.row.user_id, this.row.conversation_id, reply, true).catch(() => {});
    } finally { unsubscribe(); }
  }
  private async disconnect() {
    if (this.stopped) return;
    // Retell reconnects the custom-LLM socket; release the process lock, keep reservation and transcript.
    this.stopped = true; clearTimeout(this.idle); clearTimeout(this.deadline);
    await this.cancel();
    await this.store.evidence(this.row.id, { approvalReady: false, readbackComplete: false, card: null, orbState: "reconnecting" }).catch(() => {});
    this.release();
  }
  async finish(reason: string, error?: unknown, stage = "session") {
    if (this.stopped) return;
    this.stopped = true; clearTimeout(this.idle); clearTimeout(this.deadline);
    const closeIntent = { reason, stage, responseId: this.responseId, at: new Date().toISOString(),
      ...(error ? { failure: safeAgataFailure(error) } : {}) };
    // Log and persist BEFORE cancellation/provider cleanup can erase the original cause.
    this.trace?.event("finish", closeIntent);
    await this.store.evidence(this.row.id, { closeIntent }).catch(persistError =>
      this.trace?.failure("close_intent_persistence", persistError, this.responseId));
    await this.cancel();
    try {
      this.send({ response_type: "response", response_id: ++this.responseId, content: "", content_complete: true, end_call: true });
    } catch (sendError) { this.trace?.failure("end_call_send", sendError, this.responseId); }
    try {
      await this.provider.stop(this.row.call_id);
      const call = await this.provider.get(this.row.call_id);
      if (!await this.store.settle(this.row, call)) await this.store.unknown(this.row.id, reason);
    } catch (error) {
      this.trace?.failure("stop_or_receipt", error);
      await this.store.unknown(this.row.id, reason).catch(() => {});
    }
    finally {
      await this.store.evidence(this.row.id, { approvalReady: false, readbackComplete: false, card: null, orbState: "ended" }).catch(() => {});
      const normal = ["user_closed", "silence_30s", "session_limit", "daily_budget_reached"].includes(reason);
      const code = normal ? 1000 : 1011;
      if (this.trace) this.trace.close(this.socket, code, normal ? "Session ended" : "Session failed");
      else this.socket.close(code, normal ? "Session ended" : "Session failed");
      this.release();
    }
  }
}
