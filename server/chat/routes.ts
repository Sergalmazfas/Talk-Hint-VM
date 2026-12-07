import { Router, type Express, type Request, type RequestHandler } from "express";
import { ChatError, createConversation, sendMessage, uploadAttachment, requestId, publicAttachment } from "./contracts";
import type { ChatService } from "./service";
import { z } from "zod";
import { phoneContextSchema } from "./context";
import { voicePhoneContexts } from "../assistants/phoneContext";
import { isBenchmarkAdmin } from "../benchmark/adminGate";
import { ChatResults } from "./results";
import { ChatSpeech, isChatVoiceOwner, speechInput, readAloudInput, latencyInput } from "./speech";
import { requireChatVoiceOwner } from "./voiceAccess";
import { explicitVoiceApproval } from "./voicePlan";
import { AgataRuntime, configureAgataLoader } from "./agata/runtime";
import { VoiceMonthlyMonitor } from "./voiceMonthlyMonitor";
import { batchInput, documentControlInput, selectTypeInput } from "../documents/contracts";
import { mountTableRoutes } from "../tables/routes";
import { HintFoxRuntime } from "./hintfox/runtime";
import { configureHintFox } from "./hintfox/upgrade";
import { hintFoxEnvironment, voiceContract } from "./hintfox/policy";

function owner(req: Request): string {
  const user = req.user as any;
  const id = user?.id || user?.claims?.sub;
  if (typeof id !== "string" || !id || /^(chatgpt:|thcg\.|thmobile\.|productcrew:|thpc\.)/.test(id))
    throw new ChatError("UNAUTHORIZED", 401);
  return id;
}
export function chatRouter(auth: RequestHandler, service: () => Promise<ChatService>) {
  const r = Router();
  r.use(auth);
  r.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const origin = req.get("origin");
    const expected = `${req.protocol}://${req.get("host")}`;
    if (origin && origin !== expected) return res.status(403).json({ error: "CHAT_ORIGIN_REJECTED" });
    if (!["GET", "HEAD"].includes(req.method)) {
      // Native Bearer credentials cannot be supplied automatically by a browser.
      // Cookie callers must be same-origin and send an explicit intent header.
      const bearer = /^Bearer [^\s]+$/.test(req.headers.authorization || "");
      if (!bearer && (!origin || req.get("x-talkhint-chat") !== "1"))
        return res.status(403).json({ error: "CHAT_ORIGIN_REJECTED" });
    }
    next();
  });
  const handle = (fn: (req: Request, svc: ChatService, user: string, res: any) => Promise<any>): RequestHandler =>
    async (req, res) => {
      try { const user = owner(req); return await fn(req, await service(), user, res); }
      catch (e: any) {
        if (res.headersSent || res.destroyed) { if (!res.destroyed) res.destroy(); return; }
        if (e?.name === "ZodError") return res.status(400).json({ error: "INVALID_REQUEST" });
        if (e instanceof ChatError) return res.status(e.status).json({ error: e.code,
          ...(e.code === "MEMORY_EXPIRED" ? { message: "Срок предложения истёк. Подготовьте изменение заново." }
            : e.code === "MEMORY_STALE" ? { message: "Память изменилась. Подготовьте новую карточку." } : {}) });
        console.error("[Chat1A] database/storage operation failed", { code: e?.code });
        return res.status(503).json({ error: "CHAT_STORAGE_UNAVAILABLE" });
      }
    };
  mountTableRoutes(r, handle);
  r.get("/capabilities", handle(async (req, svc, user, res) => {
    const ownsVoice = isChatVoiceOwner((req.user as any)?.email);
    res.json({ ...await svc.capabilities(ownsVoice),
      hintFoxVoice: svc.hintfox ? await svc.hintfox.capability(ownsVoice, user) : { available: false, contractVersion: 1 } });
  }));
  const voiceOwner = (req: Request) => {
    requireChatVoiceOwner(isChatVoiceOwner((req.user as any)?.email));
  };
  const hintFox = (req: Request, svc: ChatService) => {
    // Recovery/budget stay available to the owner even after a pilot switch is OFF.
    hintFoxEnvironment();
    if (!isChatVoiceOwner((req.user as any)?.email)) throw new ChatError("OWNER_ONLY", 403);
    if (!svc.hintfox) throw new ChatError("HINTFOX_DISABLED", 503);
    return svc.hintfox;
  };
  r.get("/voice-sessions/budget", handle(async (req, svc, user, res) => {
    res.json(await hintFox(req, svc).store.refreshBudget(user));
  }));
  r.post("/voice-sessions/latency", handle(async (req, svc, user, res) => {
    res.json(await hintFox(req, svc).store.latency(user, req.body));
  }));
  r.post("/conversations/:id/hintfox/sessions", handle(async (req, svc, user, res) => {
    const runtime = hintFox(req, svc);
    if (req.get("x-talkhint-voice-revision") !== String(voiceContract().clientRevisionRequired))
      throw new ChatError("CLIENT_UPGRADE_REQUIRED", 426);
    await runtime.requireAvailable(true);
    res.status(201).json(await runtime.create(user, requestId.parse(req.params.id), req.body));
  }));
  r.get("/hintfox/sessions/:id", handle(async (req, svc, user, res) => {
    res.json(await hintFox(req, svc).status(user, requestId.parse(req.params.id)));
  }));
  r.post("/hintfox/sessions/:id/context", handle(async (req, svc, user, res) => {
    const runtime = hintFox(req, svc), row = await runtime.store.own(user, requestId.parse(req.params.id));
    if (!["admitting", "active"].includes(row.state)) throw new ChatError("VOICE_SESSION_INACTIVE", 409);
    voicePhoneContexts.put(user, row.conversation_id, row.id, phoneContextSchema.parse(req.body));
    res.json({ received: true });
  }));
  for (const operation of ["stop", "reconcile"] as const)
    r.post(`/hintfox/sessions/:id/${operation}`, handle(async (req, svc, user, res) => {
      z.object({}).strict().parse(req.body);
      res.json(await hintFox(req, svc)[operation](user, requestId.parse(req.params.id)));
    }));
  r.post("/agata/setup", handle(async (req, svc, _user, res) => {
    voiceOwner(req);
    if (!isBenchmarkAdmin((req.user as any)?.email) || process.env.NODE_ENV !== "development")
      throw new ChatError("NOT_FOUND", 404);
    z.object({}).strict().parse(req.body);
    if (!svc.agata) throw new ChatError("AGATA_UNAVAILABLE", 503);
    res.json(await svc.agata.provider.setup(svc.agata.store, `${req.protocol}://${req.get("host")}`));
  }));
  r.post("/conversations/:id/agata", handle(async (req, svc, user, res) => {
    voiceOwner(req);
    if (!svc.agata) throw new ChatError("AGATA_UNAVAILABLE", 503);
    res.status(201).json(await svc.agata.create(user, requestId.parse(req.params.id),
      `${req.protocol}://${req.get("host")}`, req.body));
  }));
  r.post("/agata/recovery", handle(async (req, svc, user, res) => {
    voiceOwner(req);
    z.object({}).strict().parse(req.body);
    if (!svc.agata) throw new ChatError("AGATA_UNAVAILABLE", 503);
    res.json(await svc.agata.recover(user));
  }));
  r.get("/agata/:sessionId", handle(async (req, svc, user, res) => {
    voiceOwner(req);
    if (!svc.agata) throw new ChatError("AGATA_UNAVAILABLE", 503);
    res.json(await svc.agata.status(user, requestId.parse(req.params.sessionId)));
  }));
  r.post("/agata/:sessionId/confirm", handle(async (req, svc, user, res) => {
    voiceOwner(req);
    if (!svc.agata) throw new ChatError("AGATA_UNAVAILABLE", 503);
    const body = z.object({ conversationId: requestId, messageId: requestId,
      planHash: z.string().regex(/^[a-f0-9]{64}$/), mode: z.enum(["voice", "tap"]) }).strict().parse(req.body);
    res.json(await svc.confirmPlan(user, body.conversationId, body.messageId, body.planHash, undefined,
      { sessionId: requestId.parse(req.params.sessionId), mode: body.mode }));
  }));
  for (const operation of ["joined", "stop", "reconcile"] as const) {
    r.post(`/agata/:sessionId/${operation}`, handle(async (req, svc, user, res) => {
      voiceOwner(req);
      z.object({}).strict().parse(req.body);
      if (!svc.agata) throw new ChatError("AGATA_UNAVAILABLE", 503);
      const result = await svc.agata[operation](user, requestId.parse(req.params.sessionId));
      res.json(result ?? { saved: true });
    }));
  }
  r.get("/voice-budget", handle(async (req, svc, user, res) => {
    voiceOwner(req);
    if (!svc.speech) throw new ChatError("CHAT_SPEECH_UNAVAILABLE", 503);
    res.json(await svc.speech.budget.status(user));
  }));
  r.get("/conversations", handle(async (req, svc, user, res) => {
    const cursor = req.query.cursor ? requestId.parse(req.query.cursor) : undefined;
    res.json(await svc.repo.list(user, cursor));
  }));
  r.post("/conversations", handle(async (req, svc, user, res) => {
    const body = createConversation.parse(req.body);
    res.json({ conversation: await svc.repo.create(user, body.clientRequestId, body.title) });
  }));
  r.get("/conversations/:id/messages", handle(async (req, svc, user, res) => {
    const id = requestId.parse(req.params.id);
    const before = req.query.beforeSequence === undefined ? undefined : Number(req.query.beforeSequence);
    if (before !== undefined && (!Number.isSafeInteger(before) || before <= 0)) throw new ChatError("INVALID_CURSOR", 400);
    const admin = isBenchmarkAdmin((req.user as any)?.email);
    await svc.results?.sync(user, id, admin);
    await svc.syncDocumentReminders?.(user, id);
    res.json(await svc.repo.messages(user, id, before, admin));
  }));
  r.get("/conversations/:id/messages/:messageId", handle(async (req, svc, user, res) => {
    res.json({ message: await svc.repo.one(user, requestId.parse(req.params.id), requestId.parse(req.params.messageId),
      isBenchmarkAdmin((req.user as any)?.email)) });
  }));
  r.post("/conversations/:id/messages", handle(async (req, svc, user, res) => {
    const input = sendMessage.parse(req.body);
    if (input.mode === "voice") voiceOwner(req);
    const result = await svc.send(user, requestId.parse(req.params.id), input,
      isBenchmarkAdmin((req.user as any)?.email), isChatVoiceOwner((req.user as any)?.email));
    res.status(result.created ? 202 : 200).json({ message: result.message, reply: result.reply });
  }));
  r.post("/conversations/:id/messages/:messageId/cancel-voice", handle(async (req, svc, user, res) => {
    voiceOwner(req);
    z.object({}).strict().parse(req.body);
    res.json(await svc.cancelVoice(user, requestId.parse(req.params.id), requestId.parse(req.params.messageId), true));
  }));
  r.post("/conversations/:id/messages/:messageId/retry-answer", handle(async (req, svc, user, res) => {
    const body = z.object({ clientRequestId: requestId, language: z.string().max(24).default("en") }).strict().parse(req.body);
    const result = await svc.retryAnswer(user, requestId.parse(req.params.id),
      requestId.parse(req.params.messageId), body.clientRequestId, body.language);
    res.status(result.created ? 202 : 200).json(result);
  }));
  r.post("/conversations/:id/messages/:messageId/speech", handle(async (req, svc, user, res) => {
    voiceOwner(req);
    if (!svc.speech) throw new ChatError("CHAT_SPEECH_UNAVAILABLE", 503);
    await svc.speech.stream(user, (req.user as any).email, requestId.parse(req.params.id),
      requestId.parse(req.params.messageId), speechInput.parse(req.body), res);
  }));
  r.get("/conversations/:id/messages/:messageId/read-aloud", handle(async (req, svc, user, res) => {
    voiceOwner(req);
    if (!svc.speech) throw new ChatError("CHAT_SPEECH_UNAVAILABLE", 503);
    res.json(await svc.speech.readAloudManifest(user, (req.user as any).email,
      requestId.parse(req.params.id), requestId.parse(req.params.messageId)));
  }));
  r.post("/conversations/:id/messages/:messageId/read-aloud", handle(async (req, svc, user, res) => {
    voiceOwner(req);
    if (!svc.speech) throw new ChatError("CHAT_SPEECH_UNAVAILABLE", 503);
    await svc.speech.stream(user, (req.user as any).email, requestId.parse(req.params.id),
      requestId.parse(req.params.messageId), readAloudInput.parse(req.body), res, "read_aloud");
  }));
  r.post("/conversations/:id/voice-latency", handle(async (req, svc, user, res) => {
    voiceOwner(req);
    const input = latencyInput.parse(req.body);
    await svc.repo.one(user, requestId.parse(req.params.id), input.messageId);
    if (!svc.speech) throw new ChatError("CHAT_SPEECH_UNAVAILABLE", 503);
    await svc.speech.saveLatency(user, input);
    res.json({ saved: true, source: "native_device_report" });
  }));
  r.get("/conversations/:id/crew-results/:taskId", handle(async (req, svc, user, res) => {
    if (!isBenchmarkAdmin((req.user as any)?.email)) throw new ChatError("NOT_FOUND", 404);
    if (!svc.results) throw new ChatError("CHAT_STORAGE_UNAVAILABLE", 503);
    res.json(await svc.results.crewDetails(user, requestId.parse(req.params.id), requestId.parse(req.params.taskId)));
  }));
  r.post("/conversations/:id/followups", handle(async (req, svc, user, res) => {
    const body = z.object({ taskId: requestId, text: z.string().trim().min(1).max(1000) }).strict().parse(req.body);
    if (!svc.results) throw new ChatError("CHAT_STORAGE_UNAVAILABLE", 503);
    await svc.results.followup(user, requestId.parse(req.params.id), body.taskId, body.text);
    res.json({ saved: true, calendarCreated: false });
  }));
  r.post("/conversations/:id/messages/:messageId/confirm-plan", handle(async (req, svc, user, res) => {
    const body = z.object({ planHash: z.string().regex(/^[a-f0-9]{64}$/),
      approvalText: z.string().max(32).refine(explicitVoiceApproval).optional() }).strict().parse(req.body);
    if (body.approvalText !== undefined) voiceOwner(req);
    res.json(await svc.confirmPlan(user, requestId.parse(req.params.id), requestId.parse(req.params.messageId),
      body.planHash, body.approvalText));
  }));
  for (const operation of ["save", "cancel"] as const) {
    r.post(`/conversations/:id/messages/:messageId/memory/${operation}`, handle(async (req, svc, user, res) => {
      const body = z.object({ memoryHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(req.body);
      res.json(await svc.repo.decideMemory(user, requestId.parse(req.params.id), requestId.parse(req.params.messageId),
        body.memoryHash, operation));
    }));
  }
  r.post("/conversations/:id/documents", handle(async (req, svc, user, res) => {
    const body = batchInput.extend({ clientRequestId: requestId }).parse(req.body);
    res.status(202).json(await svc.startDocuments(user, requestId.parse(req.params.id), body));
  }));
  r.get("/conversations/:id/documents", handle(async (req, svc, user, res) => {
    if (!svc.documents) throw new ChatError("DOCUMENT_UNAVAILABLE", 503);
    const offset = z.coerce.number().int().min(0).max(10000).parse(req.query.offset ?? 0);
    res.json(await svc.documents.list(user, requestId.parse(req.params.id), offset, req.query.includeHidden === "1"));
  }));
  r.get("/conversations/:id/documents/:documentId", handle(async (req, svc, user, res) => {
    if (!svc.documents) throw new ChatError("DOCUMENT_UNAVAILABLE", 503);
    res.json(await svc.documents.read(user, requestId.parse(req.params.id), requestId.parse(req.params.documentId)));
  }));
  r.post("/conversations/:id/documents/:documentId/type", handle(async (req, svc, user, res) => {
    if (!svc.documents) throw new ChatError("DOCUMENT_UNAVAILABLE", 503);
    const input = selectTypeInput.parse({ documentId: req.params.documentId, ...z.object({ typeId: z.string().max(80) }).strict().parse(req.body) });
    // Explicit native type tap is trusted, unlike a model's guessed classification.
    const conversation = requestId.parse(req.params.id);
    // Verify ownership before accepting, then don't tie paid work to a mobile HTTP socket.
    await svc.documents.read(user, conversation, input.documentId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 100_000); timer.unref();
    void svc.documents.select(user, conversation, input, controller.signal)
      .catch(() => console.warn("[Documents] manual type operation failed; inspect own document status"))
      .finally(() => clearTimeout(timer));
    res.status(202).json({ accepted: true, documentId: input.documentId });
  }));
  r.post("/conversations/:id/documents/:documentId/control", handle(async (req, svc, user, res) => {
    if (!svc.documents) throw new ChatError("DOCUMENT_UNAVAILABLE", 503);
    const { operation } = documentControlInput.parse(req.body);
    res.json(await svc.documents.control(user, requestId.parse(req.params.id), requestId.parse(req.params.documentId), operation));
  }));
  r.post("/conversations/:id/documents/:documentId/rollback", handle(async (req, svc, user, res) => {
    if (!svc.documents) throw new ChatError("DOCUMENT_UNAVAILABLE", 503);
    const { versionId } = z.object({ versionId: requestId }).strict().parse(req.body);
    res.json(await svc.documents.rollback(user, requestId.parse(req.params.id), requestId.parse(req.params.documentId), versionId));
  }));
  r.post("/conversations/:id/documents/:documentId/proposal", handle(async (req, svc, user, res) => {
    if (!svc.documents) throw new ChatError("DOCUMENT_UNAVAILABLE", 503);
    z.object({}).strict().parse(req.body);
    res.json(await svc.documents.renewProposal(user, requestId.parse(req.params.id), requestId.parse(req.params.documentId)));
  }));
  r.post("/attachments", handle(async (req, svc, user, res) => res.json(await svc.upload(user, uploadAttachment.parse(req.body)))));
  r.get("/attachments/:id/info", handle(async (req, svc, user, res) => {
    res.json({ attachment: publicAttachment(await svc.repo.attachment(user, requestId.parse(req.params.id))) });
  }));
  r.get("/attachments/:id", handle(async (req, svc, user, res) => {
    const { attachment, bytes } = await svc.download(user, requestId.parse(req.params.id));
    res.setHeader("Content-Type", attachment.mimeType);
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(attachment.name)}`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(bytes);
  }));
  return r;
}
export function registerChat1A(app: Express, auth: RequestHandler) {
  let runtime: Promise<ChatService> | undefined;
  const load = async () => {
    const { pool, dbReady } = await import("../db");
    await dbReady;
    if (!pool) throw new ChatError("CHAT_STORAGE_UNAVAILABLE", 503);
    const [{ ChatRepository }, { ChatService }, { ResponsesChatProvider }] = await Promise.all([
      import("./repository"), import("./service"), import("./provider"),
    ]);
    const service = new ChatService(new ChatRepository(pool), new ResponsesChatProvider());
    service.results = new ChatResults(pool);
    service.speech = new ChatSpeech(pool);
    service.agata = new AgataRuntime(pool, service);
    service.hintfox = new HintFoxRuntime(pool);
    service.assistants = service.hintfox.assistants;
    const { documentRuntime } = await import("../documents/runtime");
    service.documents = documentRuntime(pool);
    const { tableRuntime } = await import("../tables/service");
    service.tables = tableRuntime(pool);
    if (process.env.NODE_ENV !== "test") {
      const monitor = new VoiceMonthlyMonitor(pool, (persona, user, id) =>
        persona === "agata" ? service.agata!.stop(user, id) : service.hintfox!.stop(user, id));
      const check = () => void monitor.tick().catch(() => console.warn("[ChatVoiceMonthly] maintenance unavailable"));
      const voiceTimer = setInterval(check, 5_000); voiceTimer.unref();
      check();
    }
    return service;
  };
  const get = () => runtime ??= load().catch(e => { runtime = undefined; throw e; });
  configureAgataLoader(async () => (await get()).agata!);
  configureHintFox(async () => (await get()).hintfox!, async token => {
    const { getSessionUserId } = await import("../auth");
    const { storage } = await import("../storage");
    const id = await getSessionUserId(token);
    if (!id) return undefined;
    const user = await storage.getUser(id);
    return user ? { id, owner: isChatVoiceOwner(user.email) } : undefined;
  });
  app.use("/api/chat-v1", chatRouter(auth, get));
  // Orphan cleanup must resume after a reboot even if nobody has reopened the chat.
  if (process.env.NODE_ENV !== "test") {
    const warmVoice = setTimeout(() => void get().catch(() =>
      console.warn("[ChatVoiceMonthly] startup maintenance unavailable")), 1_000);
    warmVoice.unref();
  }
  // Only retention housekeeping, no model calls or DDL. Serialized and idempotent.
  let cleaning = false;
  const sweep = async () => {
    if (cleaning) return;
    cleaning = true;
    try { await (await get()).documents!.cleanup(); }
    catch { console.warn("[Documents] retention sweep unavailable; will retry next scheduled sweep"); }
    finally { cleaning = false; }
  };
  const timer = setInterval(() => void sweep(), 60 * 60_000); timer.unref();
}
