import { randomUUID } from "node:crypto";
import { Client } from "@replit/object-storage";
import { ChatError, attachmentBytes, safeName, hash, publicAttachment,
  type AttachmentInput, type MessageInput } from "./contracts";
import { type ChatRepository } from "./repository";
import { CHAT_MODEL, type ChatProvider, type LoadedAttachment } from "./provider";
import { nativePlanBackend, type ChatPlanBackend, type ChatPlanAction } from "./plans";
import { PlanValidationError, planFailureText, type PlanValidation } from "./planValidation";
import { GooglePlacesSearch } from "./places";
import type { PhoneContext } from "./context";
import type { ChatResults } from "./results";
import type { ChatSpeech } from "./speech";
import { chatVoiceAvailable, requireChatVoiceOwner } from "./voiceAccess";
import { voicePlanReadback } from "./voicePlan";
import type { AgataRuntime } from "./agata/runtime";
import type { HintFoxRuntime } from "./hintfox/runtime";
import type { ChatRoundMeter } from "./roundMeter";
import { ChatModelResponseError, modelFailure, recoverableVoiceFailure, voiceFailureNotice, type ModelFailure } from "./modelFailure";
import { memoryWritesEnabled, type MemoryAction } from "./memory/contracts";
import type { SavedToolDiagnostic } from "./memory/toolPolicy";
import type { DocumentService } from "../documents/service";
import { batchInput, documentError, documentRecognitionEnabled } from "../documents/contracts";
import type { Tables } from "../tables/service";
import { TABLE_MIMES, TABLE_LIMITS } from "../tables/contracts";
import { tablesEnabled } from "../tables/limits";
import { readableAnswersEnabled } from "./answerPresentation";
import { defaultDocumentSummaryRequest } from "../documents/presentation";
import { documentRemindersEnabled } from "./documentReminders";
import { VehicleSearch } from "./vehicles";

export type VoiceStreamEvent =
  | { type: "delta"; text: string }
  | { type: "complete"; text: string; action?: ChatPlanAction; messageId: string }
  | { type: "failed"; code: string }
  | { type: "interrupted" };

export class ChatService {
  assistants?: import("../assistants/runtime").AssistantsRuntime;
  hintfox?: HintFoxRuntime;
  vehicles = new VehicleSearch(async id => (await import("../storage")).storage.getUser(id));
  results?: ChatResults;
  speech?: ChatSpeech;
  agata?: AgataRuntime;
  documents?: DocumentService;
  tables?: Tables;
  async syncDocumentReminders(user: string, conversation: string) { await this.repo.syncDocumentReminders?.(user, conversation); }
  private voiceRuns = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private voiceListeners = new Map<string, (event: VoiceStreamEvent) => void>();
  subscribeVoice(clientRequestId: string, listener: (event: VoiceStreamEvent) => void): () => void {
    this.voiceListeners.set(clientRequestId, listener);
    return () => {
      if (this.voiceListeners.get(clientRequestId) === listener) this.voiceListeners.delete(clientRequestId);
    };
  }
  constructor(public repo: ChatRepository, public provider: ChatProvider, private objects = new Client(),
    private planBackend: ChatPlanBackend = nativePlanBackend) {}
  async confirmPlan(user: string, conversation: string, messageId: string, planHash: string, approvalText?: string,
    agata?: { sessionId: string; mode: "voice" | "tap" }) {
    // Only the current card's explicit button can authorize a plan. Legacy
    // native clients must not turn an armed transcript "yes" into a call.
    if (approvalText !== undefined || agata?.mode === "voice")
      throw new ChatError("PLAN_BUTTON_REQUIRED", 409);
    if (agata && !this.agata) throw new ChatError("AGATA_UNAVAILABLE", 503);
    if (approvalText !== undefined) await this.agata?.store.voiceApproval(user, conversation, messageId);
    const message = await this.repo.confirmPlan(user, conversation, messageId, planHash, async action => {
      return action.plan.executor === "hint"
        ? await this.planBackend.saveHint(user, messageId, action.plan)
        : { status: "ready_for_review" };
    }, approvalText, agata ? (db, action) => this.agata!.store.authorizeCard(
      db, user, conversation, agata.sessionId, messageId, action.planHash, agata.mode) : undefined);
    const action = message.action!;
    // Capability is generated only for this explicit click; never stored in messages/history.
    const review = action.plan.executor === "secretary"
      ? await this.planBackend.reviewSecretary(user, action.plan, { conversationId: conversation, messageId }) : undefined;
    return { message, dialed: false, ...(review ? { review } : {}) };
  }
  async storageReady() {
    try { return (await this.objects.list({ prefix: "talkhint-chat/", maxResults: 1 })).ok; }
    catch { return false; }
  }
  async capabilities(voiceOwner = false) {
    return { voiceRevision: 2, answerRetry: { revision: 1, responseOnly: true },
      ai: { available: this.provider.available(), model: CHAT_MODEL },
      memory: { revision: 1, proposalAvailable: memoryWritesEnabled(), buttonConfirmationRequired: true, ttlHours: 24 },
      documents: { available: !!this.documents && documentRecognitionEnabled(), maxFiles: 10,
        maxBytes: 2 * 1024 * 1024, singleSavePerDocument: true },
      tables: { available: !!this.tables && await this.tables.available(), revision: 1, limits: TABLE_LIMITS,
        confirmationButtons: false, cargoIngestion: false },
      places: { available: new GooglePlacesSearch().available(), provider: "Google Maps", pricesVerified: false },
      voice: { available: !!process.env.OPENAI_API_KEY },
      readAloud: this.speech?.readAloudCapabilities?.(voiceOwner) ?? { available: false },
      documentReminders: { available:documentRemindersEnabled(),delivery: "in_chat_when_open", backgroundPush: false, requiresExactTimeAndZone: true },
      voiceMode: { available: chatVoiceAvailable(voiceOwner) && this.provider.available(),
        speech: voiceOwner ? this.speech?.capabilities() ?? { available: false, reason: "VOICE_NOT_SELECTED" }
          : { available: false, reason: "VOICE_OWNER_ONLY" } },
      attachments: { available: await this.storageReady(), maxBytes: 2 * 1024 * 1024,
        tableMaxBytes: TABLE_LIMITS.bytes,
        mimeTypes: ["text/plain", "image/png", "image/jpeg", "application/pdf", ...TABLE_MIMES] } };
  }
  async upload(user: string, input: AttachmentInput) {
    const bytes = attachmentBytes(input);
    if (!await this.storageReady()) throw new ChatError("ATTACHMENTS_UNAVAILABLE", 503);
    const intent = await this.repo.attachmentIntent(user, input.clientRequestId, {
      name: safeName(input.name), mimeType: input.mimeType, size: bytes.length,
      storageKey: `talkhint-chat/${hash([user])}/${randomUUID()}`,
      inputHash: hash([input.name, input.mimeType, bytes.toString("base64")]),
    });
    const a = intent.attachment;
    if (!intent.created) {
      if (a.status.startsWith("document_")) throw new ChatError("DOCUMENT_FILE_UNAVAILABLE", 410);
      if (a.status === "ready") return { attachment: publicAttachment(a) };
      // Retry the SAME deterministic object write (not any model call).
    }
    try {
      const stored = await this.objects.uploadFromBytes(a.storageKey, bytes);
      if (!stored.ok) throw new ChatError("ATTACHMENTS_UNAVAILABLE", 503);
      await this.repo.attachmentStatus(user, a.id, "ready");
      return { attachment: publicAttachment({ ...a, status: "ready" }) };
    } catch {
      await this.repo.attachmentStatus(user, a.id, "failed");
      throw new ChatError("ATTACHMENTS_UNAVAILABLE", 503);
    }
  }
  async download(user: string, id: string) {
    const attachment = await this.repo.attachment(user, id);
    if (attachment.status !== "ready") throw new ChatError("ATTACHMENT_NOT_READY", 409);
    const result = await this.objects.downloadAsBytes(attachment.storageKey);
    if (!result.ok) throw new ChatError("ATTACHMENTS_UNAVAILABLE", 503);
    if ((await this.repo.attachment(user, id)).status !== "ready") throw new ChatError("ATTACHMENT_NOT_READY", 409);
    return { attachment, bytes: result.value[0] };
  }
  async startDocuments(user: string, conversation: string, input: { clientRequestId: string; attachmentIds: string[] }) {
    if (!this.documents) throw new ChatError("DOCUMENT_UNAVAILABLE", 503);
    if (!documentRecognitionEnabled()) throw new ChatError("DOCUMENT_RECOGNITION_PAUSED", 503);
    if (!process.env.OPENAI_API_KEY) throw new ChatError("DOCUMENT_MODEL_UNAVAILABLE", 503);
    batchInput.parse({ attachmentIds: input.attachmentIds });
    const pair = await this.repo.accept(user, conversation, {
      clientRequestId: input.clientRequestId, attachmentIds: input.attachmentIds, language: "ru",
      text: "Распознать документы: грузовые/прочие сохранить в архив со сводкой; личная память — только карточка Save.",
    }, !!process.env.OPENAI_API_KEY);
    if (pair.created && pair.reply.status === "queued") {
      void (async () => {
        if (!await this.repo.claim(user, pair.reply.id)) return;
        await this.repo.documentLease(user, pair.reply.id);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 29 * 60_000); timer.unref();
        try {
          const result = await this.documents!.batch(user, conversation, pair.message.id, { attachmentIds: input.attachmentIds }, controller.signal);
          const summary = result.results.map(r => `${readableAnswersEnabled() ? "" : `${r.documentId ?? r.attachmentId}: `}${
            r.error ?? r.summary ?? (r.duplicate ? "Точный дубль, без нового распознавания." : r.status === "needs_type"
              ? "Нужно выбрать тип в разделе «Документы»." : "Карточка в чате. Нажмите «Сохранить».")}`).join("\n");
          await this.repo.save(user, pair.reply.id, summary, "complete", null,
            { documentIds: result.results.flatMap(r => r.documentId ? [r.documentId] : []) });
        } catch (e) { await this.repo.save(user, pair.reply.id, "Документы не обработаны: " + documentError(e), "failed", documentError(e)); }
        finally { clearTimeout(timer); }
      })().catch(() => console.warn("[Documents] batch persistence failed; no automatic paid retry"));
    }
    return pair;
  }
  async send(user: string, conversation: string, input: MessageInput, admin = false, voiceOwner = false, meter?: ChatRoundMeter,
    agataCards = false, assistantSession?: string) {
    if (input.mode === "voice") requireChatVoiceOwner(voiceOwner);
    if(meter&&input.mode!=="voice")throw new ChatError("AGATA_METER_SCOPE_REJECTED",403);
    const result = await this.repo.accept(user, conversation, input, this.provider.available());
    if (result.created && result.reply.status === "queued") {
      // Independent of the HTTP socket: losing connection does NOT cancel or duplicate work.
      const abort = new AbortController();
      const key = `${user}:${conversation}:${result.reply.id}`;
      const onVoiceEvent = input.mode === "voice"
        ? (ev: VoiceStreamEvent) => this.voiceListeners.get(input.clientRequestId)?.(ev)
        : undefined;
      const done = this.run(user, conversation, result.reply.id, result.message.sequence,
        input.attachmentIds, input.context, admin, input.mode === "voice", abort, input.language, meter, agataCards, false, assistantSession, voiceOwner, onVoiceEvent)
        .catch(() => console.error("[Chat1A] background persistence unavailable; lease will expire"))
        .finally(() => this.voiceRuns.delete(key));
      if (input.mode === "voice") this.voiceRuns.set(key, { abort, done });
    }
    return result;
  }
  async cancelVoice(user: string, conversation: string, reply: string, voiceOwner = false) {
    requireChatVoiceOwner(voiceOwner);
    // Always check ownership, including completed, missing and cross-process runs.
    const message = await this.repo.one(user, conversation, reply);
    const running = this.voiceRuns.get(`${user}:${conversation}:${reply}`);
    if (running) {
      running.abort.abort();
      await running.done;
    } else if (["queued", "generating"].includes(message.status)) {
      throw new ChatError("VOICE_CANCEL_NOT_AVAILABLE", 409);
    }
    return { message: await this.repo.one(user, conversation, reply) };
  }
  async retryAnswer(user: string, conversation: string, original: string, request: string, language: string) {
    const result = await this.repo.retryAnswer(user, conversation, original, request, this.provider.available());
    if (result.created) void this.run(user, conversation, result.reply.id, result.reply.sequence,
      [], undefined, false, false, new AbortController(), language, undefined, false, true)
      .catch(() => console.error("[Chat1A] answer-only persistence unavailable; no automatic retry"));
    return result;
  }
  private async run(user: string, conversation: string, reply: string, userSequence: number, ids: string[], context?: PhoneContext, admin = false,
    voice = false, abort = new AbortController(), language = "en", meter?: ChatRoundMeter, agataCards = false, answerOnly = false,
    assistantSession?: string, sharedOwner = false, onVoiceEvent?: (event: VoiceStreamEvent) => void) {
    if (!await this.repo.claim(user, reply)) return;
    let deadline = setTimeout(() => abort.abort(), 85_000);
    deadline.unref();
    let text = "", complete = false, lastSave = 0;
    const evidence: { model: string; documentIds?: string[]; requestId?: string; usage?: unknown; action?: ChatPlanAction; memoryAction?: MemoryAction; validation?: PlanValidation[]; modelFailure?: ModelFailure; toolDiagnostics?: SavedToolDiagnostic[] } = { model: CHAT_MODEL };
    try {
      // Admin access to the separate crew screen is not permission to inject
      // internal reviews into ordinary chat/Agata model context.
      const history = (await this.repo.messages(user, conversation, undefined, false)).messages.filter(m => m.sequence <= userSequence);
      const session = assistantSession ?? `chat:${conversation}`;
      // The sole owner is also a benchmark admin; admin must not turn off
      // their shared text front. Non-owners retain their previous chat path.
      const assistantFront = this.assistants && sharedOwner && !answerOnly
        ? await this.assistants.front(user, conversation, session, reply, history) : undefined;
      if (assistantFront && context) {
        const { voicePhoneContexts } = await import("../assistants/phoneContext");
        voicePhoneContexts.put(user, conversation, session, context);
      }
      const loaded: LoadedAttachment[] = [];
      if (!assistantFront) for (const id of ids) loaded.push(await this.download(user, id));
      abort.signal.throwIfAborted();
      const documents = loaded.filter(a => a.attachment.mimeType === "application/pdf" || a.attachment.mimeType.startsWith("image/"));
      if (this.documents && documents.length && !meter) {
        if (!documentRecognitionEnabled()) {
          await this.repo.save(user, reply, "Распознавание документов временно отключено. Файл не отправлялся модели; сохранённые документы доступны в разделе «Документы».",
            "failed", "DOCUMENT_RECOGNITION_PAUSED");
          return;
        }
        clearTimeout(deadline);
        deadline = setTimeout(() => abort.abort(), 29 * 60_000); deadline.unref();
        await this.repo.documentLease(user, reply);
        const source = history.find(m => m.sequence === userSequence);
        if (!source) throw new ChatError("DOCUMENT_SOURCE_INVALID", 422);
        const recognized = await this.documents.batch(user, conversation, source.id,
          { attachmentIds: documents.map(a => a.attachment.id) }, abort.signal);
        evidence.documentIds = recognized.results.flatMap(r => r.documentId ? [r.documentId] : []);
        const summaries = recognized.results.map(r => r.error
          ? `Документ не обработан: ${r.error}` : r.hidden ? "Документ скрыт; повторная загрузка его не восстановила."
          : r.summary ?? `Документ: ${r.status}. Повторных платных запросов нет.`).join("\n\n");
        const defaultSummary = defaultDocumentSummaryRequest(source.text);
        text = readableAnswersEnabled() && !defaultSummary ? "" : summaries + "\n\n";
        await this.repo.save(user, reply, text, "generating", null, evidence);
        // Feed the one persisted extraction to the chat, never the PDF/images for a second paid reading.
        source.text += `\n\nServer document processing result DATA (already processed; do not repeat recognition):\n${summaries}`;
        source.text += `\nDocument references DATA for read_user_document: ${JSON.stringify(
          recognized.results.flatMap(r => r.documentId ? [{documentId:r.documentId,status:r.status}] : []))}`;
        for (let i = loaded.length - 1; i >= 0; i--) if (documents.includes(loaded[i])) loaded.splice(i, 1);
        if (readableAnswersEnabled() && defaultSummary && loaded.length === 0) {
          // Attaching a document alone asks for its short saved-data summary, not another model reply.
          await this.repo.save(user, reply, text.trim(), "complete", null, evidence);
          return;
        }
      }
      const professionCard = await this.repo.professionCard?.(user);
      const professionScenario = readableAnswersEnabled() ? await this.repo.professionScenario?.(user) : undefined;
      for await (const event of this.provider.generate(history, loaded, abort.signal, context, undefined, voice,
        { language, professionCard, professionScenario, answerOnly, assistantFront,
          vehicleSearch: !voice && !answerOnly && await this.vehicles.allowed(user)
            ? (args, signal) => this.vehicles.search(user, args, signal) : undefined,
          documentTools: !answerOnly && !!this.documents, tableTools: !answerOnly && !!this.tables && tablesEnabled(),
          personalHistory: this.repo.personalHistory?.(user, conversation, reply,
          history.find(m => m.sequence === userSequence)?.id, voice ? "agata" : "chat"),
          onDocumentStart: async () => {
            clearTimeout(deadline);
            deadline = setTimeout(() => abort.abort(), 29 * 60_000); deadline.unref();
            await this.repo.documentLease(user, reply);
          },
          onToolDiagnostic: diagnostic => {
            (evidence.toolDiagnostics ??= []).push(diagnostic);
            console.info("[Chat1A] saved tool", { conversationId: conversation, messageId: reply, ...diagnostic });
          } }, meter)) {
        abort.signal.throwIfAborted();
        if (event.requestId) evidence.requestId = event.requestId;
        if (event.validation) {
          (evidence.validation ??= []).push(event.validation);
          console.warn("[Chat1A] plan validation", { requestId: evidence.requestId, messageId: reply,
            conversationId: conversation, validation: event.validation });
        }
        if (event.usage) {
          // Multiple tool rounds are separately billable; retain all usage, not just the last round.
          const usage = event.usage as any;
          const totals: any = evidence.usage ?? { input_tokens: 0, output_tokens: 0, total_tokens: 0, rounds: [] };
          for (const field of ["input_tokens", "output_tokens", "total_tokens"])
            totals[field] += typeof usage[field] === "number" ? usage[field] : 0;
          totals.rounds.push({ requestId: evidence.requestId, usage });
          evidence.usage = totals;
        }
        if (answerOnly && (event.action || event.memoryAction)) throw new ChatError("ANSWER_ONLY_ACTION_REJECTED");
        if (event.action) {
          evidence.action = event.action;
          if (voice && meter && agataCards) evidence.action.voiceTransport = "agata";
        }
        if (event.memoryAction) evidence.memoryAction = event.memoryAction;
        if (event.text) {
          text += event.text;
          if (!evidence.action) onVoiceEvent?.({ type: "delta", text: event.text });
        }
        if (text.length > 20_000) throw new ChatError("MODEL_RESPONSE_TOO_LARGE", 502);
        if (event.complete) complete = true;
        if (Date.now() - lastSave > 150 || complete) {
          await this.repo.save(user, reply, text, "generating", null, evidence);
          lastSave = Date.now();
        }
      }
      abort.signal.throwIfAborted();
      if (!complete || !text.trim()) throw new ChatModelResponseError(modelFailure(
        complete ? "completed_without_text" : "stream_eof"));
      if (voice && evidence.action) {
        const readback = voicePlanReadback(evidence.action, language);
        text += "\n";
        evidence.action.voiceReadback = { offset: text.length, length: readback.length };
        text += readback;
      }
      if (evidence.memoryAction) {
        // Deterministic safe instruction, including old clients which have no button renderer yet.
        const memNote = voice ? (language === "ru" ? "\nКарточка в чате, нажми Сохранить."
          : language === "es" ? "\nLa tarjeta está en el chat. Pulsa Guardar." : "\nThe card is in chat. Tap Save.")
          : "\nПамять: было → станет. Изменение ещё не сохранено. Используйте кнопки карточки; если их нет — требуется обновление приложения.";
        text += memNote;
        if (!evidence.action) onVoiceEvent?.({ type: "delta", text: memNote });
      }
      await this.repo.save(user, reply, text, "complete", null, evidence);
      onVoiceEvent?.({ type: "complete", text, action: evidence.action, messageId: reply });
    } catch (e: any) {
      const wasAborted = abort.signal.aborted;
      abort.abort();
      const code = e instanceof ChatError ? e.code : wasAborted ? "GENERATION_INTERRUPTED" : "MODEL_REQUEST_FAILED";
      if (e instanceof ChatModelResponseError) {
        evidence.modelFailure = e.failure;
        if (e.request_id) evidence.requestId = e.request_id;
      }
      if(code==="AGATA_DAILY_BUDGET_REACHED"){
        const notice=language==="ru"?"Достигнут дневной лимит голосового чата. Продолжайте текстом.":
          language==="es"?"Se alcanzó el límite diario del chat de voz. Puedes continuar por texto.":
          "The daily voice-chat limit has been reached. You can continue by text.";
        text+=`${text?"\n\n":""}${notice}`;
      }
      // No provider bodies, keys, private text or attachments in logs.
      console.warn("[Chat1A] response stopped", { code, status: typeof e?.status === "number" ? e.status : undefined,
        requestId: typeof e?.request_id === "string" ? e.request_id : evidence.requestId,
        ...(evidence.modelFailure ? {modelFailure: evidence.modelFailure} : {}),
        ...(e instanceof PlanValidationError ? { messageId: reply, conversationId: conversation, validation: e.validation } : {}) });
      const rejectedPlan = e instanceof PlanValidationError ? e.validation : evidence.validation?.at(-1);
      if (rejectedPlan && !evidence.action) {
        if (e instanceof PlanValidationError && evidence.validation?.at(-1) !== e.validation)
          (evidence.validation ??= []).push(e.validation);
        // Keep the real failure state/code; a legacy client can still display this text.
        text += `${text ? "\n\n" : ""}${planFailureText(language, rejectedPlan, code)}`;
        await this.repo.save(user, reply, text, "failed", code, evidence);
        onVoiceEvent?.({ type: "failed", code });
        return;
      }
      const status = text ? "interrupted" : "failed";
      if (voice && !wasAborted && recoverableVoiceFailure(code))
        text += `${text ? "\n\n" : ""}${voiceFailureNotice(language)}`;
      await this.repo.save(user, reply, text, status, code, evidence);
      if (code === "GENERATION_INTERRUPTED") onVoiceEvent?.({ type: "interrupted" });
      else onVoiceEvent?.({ type: "failed", code });
    } finally { clearTimeout(deadline); }
  }
}
