import type WebSocket from "ws";
import type { ChatService } from "../service";
import type { AgataStore } from "./store";
import { AgataProvider } from "./provider";
import { isPlanAcknowledgement } from "../planAcknowledgement";
import { approvalFromTranscript, digest, readbackSpoken, transcriptSchema, type Turn } from "./policy";
import { explicitVoiceApproval } from "../voicePlan";
import { AgataWsTrace } from "./wsTrace";
import { ChatError } from "../contracts";
import { recoverableVoiceFailure, voiceFailureNotice } from "../modelFailure";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** No telephone tools, dialer, confirmation or plan backend imports. All generation uses ChatService. */
export class AgataBridge {
  private stopped = false;
  private epoch = 0;
  private reply?: string;
  private responseId = 0;
  private transcript: Turn[] = [];
  private readback?: { text: string; start: number; interrupted: boolean };
  private turnKey?: string;
  private replyStart = 0;
  private userMessageId?: string;
  private userTurnCount?: number;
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
          this.trace?.failure("control_event", error);
          await this.finish("protocol_or_storage_error");
        }
      });
    });
    this.socket.on("close", () => void this.disconnect());
    this.socket.on("error", () => void this.disconnect());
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
  }
  async event(event: any) {
    if (this.stopped) return;
    if (event.interaction_type === "ping_pong") {
      this.send({ response_type: "ping_pong", timestamp: event.timestamp }); return;
    }
    if (event.interaction_type === "call_details") return; // authorization is performed at socket admission
    if (!["update_only", "response_required", "reminder_required"].includes(event.interaction_type)) return;
    const turns = transcriptSchema.parse(event.transcript ?? []);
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
    if (this.reply) await this.store.played(this.row.user_id, this.row.conversation_id, this.reply,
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
    if (event.interaction_type !== "response_required") return; // silence reminders never call the model
    if (!Number.isSafeInteger(event.response_id) || event.response_id <= this.responseId) return;
    this.responseId = event.response_id;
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
    const key = digest(JSON.stringify([turns.filter(t => t.role === "user").length, last.content]));
    if (key === this.turnKey) {
      // Reconnection/replayed Retell event must not add a duplicate user message or model request.
      this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true }); return;
    }
    // Installed minimal-Orb clients retain neutral acknowledgements + card/Start.
    // Only a client explicitly opting into this separate card stage can arm consent.
    if (this.row.evidence?.cardConfirmationVersion === 1 && this.readback && !this.readback.interrupted &&
      approvalFromTranscript(turns, this.readback.start, this.readback.text)) {
      this.turnKey = key;
      await this.store.evidence(this.row.id, { turnKey: key, approvalReady: true, approvalAt: Date.now(),
        approvalText: last.content, orbState: "listening" });
      // Native app polls the trusted session state and uses the existing explicit approval/review flow.
      // Agata itself NEVER confirms, saves a Hint plan or starts Katya.
      this.send({ response_type: "response", response_id: this.responseId, content: "", content_complete: true });
      return;
    }
    await this.cancel();
    const userTurnCount = turns.filter(t => t.role === "user").length;
    if (userTurnCount === this.userTurnCount && this.userMessageId && this.reply) {
      const previous = await this.chat.repo.one(this.row.user_id, this.row.conversation_id, this.reply);
      // Retell can retain the turn count when the owner says yes before card audio starts.
      // Never hide the completed card in that case; this is a new neutral acknowledgement.
      if (!(previous.status === "complete" && previous.action && isPlanAcknowledgement(last.content)))
        await this.chat.repo.supersedeAgataTurn(this.row.user_id,this.row.conversation_id,this.userMessageId,this.reply);
    }
    this.turnKey = key;
    this.readback = undefined;
    this.replyStart = turns.length;
    const epoch = this.epoch, response = this.responseId;
    await this.store.evidence(this.row.id, { turnKey: key, card: null, readbackComplete: false, lastResponseError: null,
      approvalReady: false, orbState: "thinking" });
    void this.respond(last.content, turns.length, epoch, response, userTurnCount).catch(error => {
      if (this.stopped || epoch !== this.epoch) return;
      this.trace?.failure("chat_response", error);
      if (error instanceof ChatError && (recoverableVoiceFailure(error.code) ||
        ["CHAT_BUSY", "CHAT_RATE_LIMIT"].includes(error.code)))
        return this.responseFailed(response, epoch, error.code).catch(() => this.finish("chat_response_failed"));
      return this.finish("chat_response_failed");
    });
  }
  private async responseFailed(response: number, epoch: number, code: string) {
    if (this.stopped || epoch !== this.epoch) return;
    this.trace?.event("chat_response_failed", { code, responseId: response });
    await this.store.evidence(this.row.id, { lastResponseError: { code, responseId: response }, orbState: "listening" });
    if (this.stopped || epoch !== this.epoch) return;
    // A fixed service notice, not another model call, fabricated reply or automatic retry.
    this.send({ response_type: "response", response_id: response,
      content: voiceFailureNotice(this.row.evidence?.language ?? "en"), content_complete: true });
  }
  private async respond(text: string, transcriptStart: number, epoch: number, response: number, userTurnCount: number) {
    const current = await this.store.own(this.row.user_id, this.row.id);
    if (this.stopped || epoch !== this.epoch) return;
    if (!current.evidence?.joined) throw Error("AGATA_CLIENT_NOT_JOINED");
    const seed = digest(this.row.id + this.turnKey);
    const request = `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-a${seed.slice(17, 20)}-${seed.slice(20, 32)}`;
    const admission = (async () => {
      const sent = await this.chat.send(this.row.user_id, this.row.conversation_id, {
        clientRequestId: request, text, attachmentIds: [], mode: "voice", language: this.row.evidence?.language ?? "en",
        ...(this.row.evidence?.context ? { context: this.row.evidence.context } : {}),
      }, false, true, this.store.modelMeter(this.row.user_id,this.row.conversation_id,this.row.id),
      this.row.evidence?.cardConfirmationVersion === 1);
      const reply = sent.reply.id;
      if (this.stopped || epoch !== this.epoch) {
        await this.chat.cancelVoice(this.row.user_id, this.row.conversation_id, reply, true); return;
      }
      this.reply = reply;
      this.userMessageId = sent.message.id;
      this.userTurnCount = userTurnCount;
      await this.store.evidence(this.row.id, { replyId: this.reply, userMessageId:this.userMessageId,userTurnCount:this.userTurnCount });
      return sent;
    })();
    // Keep control cancellation awaitable even if admission rejects. The original
    // rejection still reaches respond's error handler, with its safe trace code.
    this.admission = admission.then(() => {}, () => {});
    const sent = await admission;
    if (!sent) return;
    const reply = sent.reply.id;
    let offset = 0;
    while (!this.stopped && epoch === this.epoch) {
      const message = await this.chat.repo.one(this.row.user_id, this.row.conversation_id, reply);
      if (this.stopped || epoch !== this.epoch) break;
      if(message.errorCode?.startsWith("AGATA_")){
        await this.store.evidence(this.row.id,{budgetExceeded:message.errorCode==="AGATA_DAILY_BUDGET_REACHED",
          voiceErrorCode:message.errorCode,approvalReady:false});
        await this.finish(message.errorCode==="AGATA_DAILY_BUDGET_REACHED"?"daily_budget_reached":"voice_budget_guard");
        return;
      }
      if (!["queued", "generating"].includes(message.status) && recoverableVoiceFailure(message.errorCode)) {
        await this.responseFailed(response, epoch, message.errorCode);
        return;
      }
      if (message.text.length > offset) {
        this.send({ response_type: "response", response_id: response, content: message.text.slice(offset), content_complete: false });
        offset = message.text.length;
      }
      if (!["queued", "generating"].includes(message.status)) {
        if (message.action?.voiceReadback && message.status === "complete") {
          const { offset: start, length } = message.action.voiceReadback;
          this.readback = { text: message.text.slice(start, start + length), start: transcriptStart, interrupted: false };
          await this.store.evidence(this.row.id, { card: { messageId: message.id, planHash: message.action.planHash },
            readback: this.readback.text, readbackComplete: false, approvalReady: false });
        }
        this.send({ response_type: "response", response_id: response, content: "", content_complete: true });
        return;
      }
      await wait(80);
    }
    await this.chat.cancelVoice(this.row.user_id, this.row.conversation_id, reply, true).catch(() => {});
  }
  private async disconnect() {
    if (this.stopped) return;
    // Retell reconnects the custom-LLM socket; release the process lock, keep reservation and transcript.
    this.stopped = true; clearTimeout(this.idle); clearTimeout(this.deadline);
    await this.cancel();
    await this.store.evidence(this.row.id, { approvalReady: false, readbackComplete: false, card: null, orbState: "reconnecting" }).catch(() => {});
    this.release();
  }
  async finish(reason: string) {
    if (this.stopped) return;
    this.stopped = true; clearTimeout(this.idle); clearTimeout(this.deadline);
    this.trace?.event("finish", { reason });
    await this.cancel();
    this.send({ response_type: "response", response_id: ++this.responseId, content: "", content_complete: true, end_call: true });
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
