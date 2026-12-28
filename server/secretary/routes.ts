import type { Express, Request, Response } from "express";
import { authMiddleware } from "../auth";
import { verifySecretaryConfirmation, confirmedChatSource, confirmedIntakeOrigin } from "./confirmation";
import { bindChatSecretaryTask } from "../chat/results";
import { db } from "../db";
import { phoneNumbers } from "@shared/schema";
import { eq } from "drizzle-orm";
import { getClone, getCartesiaClone } from "../voiceLab/store";
import { requireReadyTranslatorClone } from "../translation/cloneSpeech";
import { selectedSecretaryVoiceProvider as secretaryVoiceProvider, requireSecretaryAudioModel } from "./voice";
import { SecretaryPreDialError } from "./dialErrors";
import {
  cancelSecretaryTask,
  createLiveSecretaryTask,
  createSecretaryTask,
  attachSecretaryCall,
  getLiveSecretaryTaskByClientRequest,
  validateSecretaryClientRequestId,
  getSecretaryTaskById,
  listSecretaryTasks,
  markSecretaryPreDialFailed,
  retrySecretaryTask,
  startSecretaryWorker,
  toSecretaryTaskReport,
  validateSecretaryTranslationLanguage,
  type SecretaryWorkerDependencies,
} from "./tasks";
import { hangupSecretaryCall, secretaryCallbackOrigin } from "./dialer";
import { publishSecretaryFeedEvent } from "./feed";
import {
  DEFAULT_TIMEOUT_REPLY_EN,
  registerOwnerWhisper,
  resolveOwnerQuestion,
} from "./ownerLiveAssist";
import OpenAI from "openai";

async function transcribeOwnerWhisperAudio(audioBase64: string, mimeType?: string): Promise<string> {
  if (!process.env.OPENAI_API_KEY) {
    throw Object.assign(new Error("Speech transcription is not configured."), { status: 503 });
  }
  const clean = audioBase64.replace(/^data:[^;]+;base64,/, "").trim();
  const buf = Buffer.from(clean, "base64");
  if (!buf.length || buf.length > 2 * 1024 * 1024) {
    throw Object.assign(new Error("Audio clip must be between 1 byte and 2 MB."), { status: 400 });
  }
  const safeMime = mimeType && /^audio\/[a-z0-9.+-]+$/i.test(mimeType) ? mimeType : "audio/m4a";
  const ext = safeMime.includes("wav") ? "wav" : safeMime.includes("webm") ? "webm" : safeMime.includes("mp3") || safeMime.includes("mpeg") ? "mp3" : "m4a";
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 15_000, maxRetries: 0 });
  const file = new File([buf], `whisper.${ext}`, { type: safeMime });
  const response = await client.audio.transcriptions.create({
    model: "gpt-4o-transcribe",
    file,
  });
  return String((response as any)?.text || "").trim();
}
import { prepareOutgoingContext, assertOutgoingRetryLine } from "./personalities/outgoing";
import { outgoingDefault } from "./personalities/defaults";
import { registerSecretaryIvrRoutes } from "./ivrRoutes";

function ownerId(req: Request): string | undefined {
  return (req as any).user?.id as string | undefined;
}

function sendError(res: Response, error: unknown, fallback: string): void {
  const status = Number((error as any)?.status);
  const code = String((error as any)?.code ?? "");
  const message = typeof (error as any)?.message === "string" ? (error as any).message : fallback;
  if (code === "23505") {
    res.status(409).json({ error: "A Secretary call is already active, or this task cannot be started again yet." });
    return;
  }
  if (code === "SECRETARY_COOLDOWN") {
    const retryAfterSeconds = Math.max(1, Number((error as any)?.retryAfterSeconds) || 1);
    res.set("Retry-After", String(retryAfterSeconds)).status(429).json({
      error: message, code, retryAfterSeconds,
    });
    return;
  }
  res.status(status >= 400 && status < 500 ? status : 503).json({ error: status ? message : fallback });
}

/** Mount authenticated owner-scoped APIs and start the bounded persistent worker. */
export function registerSecretaryRoutes(app: Express, deps: SecretaryWorkerDependencies): void {
  registerSecretaryIvrRoutes(app);
  app.get("/api/secretary/tasks", authMiddleware, async (req, res) => {
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    try {
      const tasks = await listSecretaryTasks(userId);
      res.json({ tasks: tasks.map(toSecretaryTaskReport) });
    } catch (error) {
      sendError(res, error, "Could not load Secretary tasks.");
    }
  });

  app.post("/api/secretary/prepare-card", authMiddleware, async (req, res) => {
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    const phoneNumber = typeof req.body?.phoneNumber === "string" ? req.body.phoneNumber.trim() : "";
    const rawInstruction = typeof req.body?.instruction === "string" ? req.body.instruction.trim() : "";
    if (!/^\+1\d{10}$/.test(phoneNumber)) {
      return res.status(422).json({ code: "SECRETARY_PHONE_REQUIRED", error: "Укажите номер США в формате +1XXXXXXXXXX." });
    }
    if (!rawInstruction) {
      return res.status(422).json({ code: "SECRETARY_INSTRUCTION_REQUIRED", error: "Опишите, что нужно сделать Кате." });
    }
    try {
      const { manualSecretaryPlan } = await import("../callPlans/manualSecretary");
      const { secretaryInstruction } = await import("../../shared/callPlan");
      const { planHash } = await import("../callPlans/store");
      const { signSecretaryConfirmation } = await import("./confirmation");
      const plan = manualSecretaryPlan(rawInstruction, phoneNumber);
      const instruction = secretaryInstruction(plan);
      const confirmationToken = signSecretaryConfirmation(userId, instruction);
      return res.status(200).json({
        plan,
        planHash: planHash(plan),
        phoneNumber,
        instruction,
        confirmationToken,
      });
    } catch (error) {
      sendError(res, error, "Could not prepare Secretary card.");
    }
  });

  app.post("/api/secretary/tasks", authMiddleware, async (req, res) => {
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    const live = req.body?.live === true;
    let translationLanguage: "ru" | "es" = "ru";
    if (live) {
      try {
        validateSecretaryClientRequestId(req.body?.clientRequestId);
        translationLanguage = validateSecretaryTranslationLanguage(req.body?.translationLanguage);
        const existing = await getLiveSecretaryTaskByClientRequest(
          userId,
          req.body?.clientRequestId,
          req.body?.phoneNumber,
          req.body?.instruction,
        );
        if (existing) {
          assertOutgoingRetryLine(existing.outgoingContext, req.body?.secretaryNumberId);
          return res.status(200).json({ task: toSecretaryTaskReport(existing) });
        }
      } catch (error) {
        sendError(res, error, "Could not recover the Secretary task.");
        return;
      }
    }
    if (!verifySecretaryConfirmation(req.body?.confirmationToken, userId, req.body?.instruction)) {
      return res.status(403).json({
        code: "SECRETARY_CONFIRMATION_REQUIRED",
        error: "Confirm this Secretary assignment in Prepare before starting the call.",
      });
    }
    try {
      const [number] = await db.select({ id: phoneNumbers.id }).from(phoneNumbers)
        .where(eq(phoneNumbers.userId, userId)).limit(1);
      if (!number) throw Object.assign(new Error("Assign a TalkHint phone number before starting Secretary."), { status: 409 });
      const provider = secretaryVoiceProvider(req.body?.voiceProvider);
      const savedDefault = provider === "retell" && !req.body?.secretaryNumberId ? await outgoingDefault(userId) : undefined;
      const outgoingContext = await prepareOutgoingContext(userId, req.body?.secretaryNumberId ?? savedDefault?.numberId, provider);
      if (provider === "openai") await requireSecretaryAudioModel();
      else if (provider === "retell")
        await (await import("./retellPhone")).requireRetellPhone(secretaryCallbackOrigin());
      else {
        const clone = await (provider === "cartesia" ? getCartesiaClone(userId) : getClone(userId));
        try {
        requireReadyTranslatorClone(
          provider, clone,
          provider === "cartesia" ? process.env.CARTESIA_API_KEY : process.env.ELEVENLABS_API_KEY,
        );
        } catch {
          throw Object.assign(new Error("Set up a ready voice clone before starting Secretary."), { status: 409 });
        }
      }
      if (!process.env.OPENAI_API_KEY) {
        throw Object.assign(new Error("Secretary conversation service is not configured."), { status: 503 });
      }
      if (live) {
        const result = await createLiveSecretaryTask(userId, {
          phoneNumber: req.body?.phoneNumber,
          instruction: req.body?.instruction,
          voiceProvider: provider,
          clientRequestId: req.body?.clientRequestId,
          translationLanguage,
          outgoingContext: { ...outgoingContext, intakeOrigin:
            req.body?.confirmationToken ? confirmedIntakeOrigin(req.body.confirmationToken, userId, req.body.instruction) : "direct_call" },
        });
        let task = result.task;
        try {
          await bindChatSecretaryTask(userId,
            confirmedChatSource(req.body?.confirmationToken, userId, req.body?.instruction), task);
        } catch (error) {
          if (result.created) await markSecretaryPreDialFailed(task.id);
          throw error; // Never dial after a rejected source binding.
        }
        if (!result.created) return res.status(200).json({ task: toSecretaryTaskReport(task) });
        try {
          // Live attempts are a single durable starting lease. Never send a
          // second create request, including after an ambiguous failure.
          const call = await deps.dial(task);
          if (!call?.sid || !/^CA[a-fA-F0-9]{32}$/.test(call.sid)) {
            throw new Error("Twilio did not return a valid CallSid.");
          }
          const attached = await attachSecretaryCall(task.id, call.sid, call.callId);
          if (!attached) throw new Error("CallSid could not be attached to the durable task.");
          task = attached;
          publishSecretaryFeedEvent(task.id, { type: "status", status: task.status });
        } catch (error: any) {
          if (error instanceof SecretaryPreDialError) {
            const failed = await markSecretaryPreDialFailed(task.id);
            if (failed) {
              return res.status(202).json({
                warning: "No call was placed. The Secretary calling service could not start.",
                task: toSecretaryTaskReport(failed),
              });
            }
          }
          task = await getSecretaryTaskById(task.id).catch(() => undefined) ?? task;
          return res.status(202).json({
            warning: "The live call outcome could not be confirmed. Monitor this task; it will not be dialed again automatically.",
            task: toSecretaryTaskReport(task),
          });
        }
        return res.status(201).json({ task: toSecretaryTaskReport(task) });
      }
      const task = await createSecretaryTask(userId, {
        phoneNumber: req.body?.phoneNumber,
        instruction: req.body?.instruction,
        outgoingContext,
        voiceProvider: provider,
      });
      res.status(201).json({ task: toSecretaryTaskReport(task) });
    } catch (error) {
      sendError(res, error, "Could not save the Secretary task.");
    }
  });

  app.post("/api/secretary/tasks/:id/cancel", authMiddleware, async (req, res) => {
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    try {
      const task = await cancelSecretaryTask(userId, req.params.id);
      if (task) return res.json({ task: toSecretaryTaskReport(task) });
      const existing = await listSecretaryTasks(userId);
      if (!existing.some((item) => item.id === req.params.id)) {
        return res.status(404).json({ error: "Secretary task not found." });
      }
      res.status(409).json({ error: "Only a queued Secretary task can be cancelled." });
    } catch (error) {
      sendError(res, error, "Could not cancel the Secretary task.");
    }
  });

  app.post("/api/secretary/tasks/:id/retry", authMiddleware, async (req, res) => {
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    try {
      const task = await retrySecretaryTask(userId, req.params.id);
      if (task) return res.json({ task: toSecretaryTaskReport(task) });
      const existing = await listSecretaryTasks(userId);
      if (!existing.some((item) => item.id === req.params.id)) {
        return res.status(404).json({ error: "Secretary task not found." });
      }
      res.status(409).json({ error: "This Secretary task is not eligible for another attempt." });
    } catch (error) {
      sendError(res, error, "Could not retry the Secretary task.");
    }
  });

  app.post("/api/secretary/tasks/:id/hangup", authMiddleware, async (req, res) => {
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    try {
      const task = await getSecretaryTaskById(req.params.id);
      if (!task || task.userId !== userId) return res.status(404).json({ error: "Secretary task not found." });
      if (task.mode === "live" && ["completed", "no_answer", "busy", "cancelled"].includes(task.status))
        return res.json({ task: toSecretaryTaskReport(task) });
      if (task.mode !== "live" || !task.callSid) {
        return res.status(409).json({ error: "Only an active live Secretary call can be ended." });
      }
      await hangupSecretaryCall(task.callSid);
      res.json({ task: toSecretaryTaskReport(await getSecretaryTaskById(task.id) ?? task) });
    } catch (error) {
      sendError(res, error, "Could not end the Secretary call.");
    }
  });

  app.post("/api/secretary/tasks/:id/whisper", authMiddleware, async (req, res) => {
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    try {
      const task = await getSecretaryTaskById(req.params.id);
      if (!task || task.userId !== userId) return res.status(404).json({ error: "Secretary task not found." });
      if (task.mode !== "live" || !["starting", "ringing", "connected"].includes(task.status)) {
        return res.status(409).json({ code: "CALL_ENDED", taskStatus: task.status,
          error: "Only an active live Secretary call accepts whispers." });
      }
      if (task.voiceProvider !== "retell") {
        return res.status(409).json({ error: "Live whisper requires Retell + TalkHint Engine." });
      }
      let text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
      if (!text && typeof req.body?.audioBase64 === "string" && req.body.audioBase64.trim()) {
        text = await transcribeOwnerWhisperAudio(req.body.audioBase64, req.body?.mimeType);
      }
      const registered = registerOwnerWhisper(task.id, text);
      if (!registered.ok) {
        return res.status(registered.code === "SENSITIVE_SECRET_BLOCKED" ? 422 : 400).json({
          code: registered.code,
          error: registered.error,
        });
      }
      const { retellPhoneRegistry } = await import("./retellPhone");
      const spokenNow = await retellPhoneRegistry.triggerOwnerFollowup(task.id);
      const status = spokenNow ? "spoken" : "queued";
      publishSecretaryFeedEvent(task.id, {
        type: "whisper_ack",
        whisperId: registered.whisper.id,
        maskedText: registered.whisper.maskedText,
        status,
      });
      res.status(200).json({
        ok: true,
        whisperId: registered.whisper.id,
        maskedText: registered.whisper.maskedText,
        status,
      });
    } catch (error) {
      sendError(res, error, "Could not deliver whisper to Katya.");
    }
  });

  app.post("/api/secretary/tasks/:id/owner-reply", authMiddleware, async (req, res) => {
    const userId = ownerId(req);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    try {
      const task = await getSecretaryTaskById(req.params.id);
      if (!task || task.userId !== userId) return res.status(404).json({ error: "Secretary task not found." });
      if (task.mode !== "live" || !["starting", "ringing", "connected"].includes(task.status)) {
        return res.status(409).json({ error: "Only an active live Secretary call accepts owner replies." });
      }
      const questionId = typeof req.body?.questionId === "string" ? req.body.questionId.trim() : "";
      if (!questionId) return res.status(400).json({ error: "questionId is required." });
      const skip = req.body?.action === "skip";
      let text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
      if (!skip && !text && typeof req.body?.audioBase64 === "string" && req.body.audioBase64.trim()) {
        text = await transcribeOwnerWhisperAudio(req.body.audioBase64, req.body?.mimeType);
      }
      const resolved = resolveOwnerQuestion(task.id, questionId, { text, skip });
      if (!resolved.ok) {
        const httpStatus = resolved.code === "SENSITIVE_SECRET_BLOCKED" ? 422 :
          resolved.code === "QUESTION_NOT_FOUND" ? 409 : 400;
        return res.status(httpStatus).json({ code: resolved.code, error: resolved.error });
      }
      publishSecretaryFeedEvent(task.id, {
        type: "owner_question_resolved",
        questionId,
        outcome: resolved.outcome,
        ...(resolved.maskedText ? { maskedText: resolved.maskedText } : {}),
      });
      const { retellPhoneRegistry } = await import("./retellPhone");
      const spokenNow = await retellPhoneRegistry.triggerOwnerFollowup(
        task.id,
        resolved.outcome === "skipped" ? DEFAULT_TIMEOUT_REPLY_EN : undefined,
      );
      res.status(200).json({
        ok: true,
        questionId,
        outcome: resolved.outcome,
        ...(resolved.maskedText ? { maskedText: resolved.maskedText } : {}),
        status: spokenNow ? "spoken" : "queued",
      });
    } catch (error) {
      sendError(res, error, "Could not deliver reply to Katya.");
    }
  });

  startSecretaryWorker(deps);
}