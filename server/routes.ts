import { copilotEnabled, COPILOT_DISABLED, COPILOT_UNAVAILABLE } from "./copilotFreeze";
import { codeVersion } from "./codeVersion";
import { SECRETARY_CALL_LIMIT_SECONDS } from "./secretary/limits";
import type { Express } from "express";
import { registerCallProfileRoutes } from "./callProfiles/routes";
import { registerCallLabRoutes } from "./callLab/routes";
import { registerCrewRoutes } from "./aiCrew/routes";
import { registerLiveHintModeRoutes } from "./liveHintModeRoutes";
import { registerLiveHintRoutes } from "./liveHint/runtime";
import { registerIncomingRoutes } from "./incomingSecretary/routes";
import { registerPersonalityRoutes } from "./secretary/personalities/routes";
import { tryIncomingSecretary, stopIncomingCard } from "./incomingSecretary/runtime";
import { defaultCallingNumber, validCardScope } from "./callProfiles/policy";
import { inspectExistingVoiceNumber } from "./twilioService";
import { createServer, type Server } from "http";
import { storage, getContactMemoryHealth, getWriteHealth, checkSchemaDrift } from "./storage";
import { setupWebSocket, TALKHINT_GOLDEN_PROMPT, PREP_PROMPT, LANGUAGE_NAMES, setCallOwner, clearCallOwner, getHintFallbackStats } from "./websocket";
import { getAlertChannelStatus, getWriteHealthAlertState } from "./writeHealthAlerter";
import { HEALTH_STATUS_PAGE_HTML, HEALTH_TOKEN_PROMPT_HTML } from "./healthStatusPage";
import { LIVE_ANTI_LOOP_RULES, buildLiveChatSystemPrompt } from "@shared/prompts";
import { withActionResults } from "./hintActionResults";
import { z } from "zod";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import fs from "fs";
import twilio from "twilio";
import crypto from "crypto";
import { handleTranslatorGuestStatus } from "./translation/twilioBridge";
import { registerUser, loginUser, createSession, authMiddleware, deleteSession, getSessionUserId } from "./auth";
import { stripeService } from "./stripeService";
import { getStripePublishableKey } from "./stripeClient";
import { searchAvailableNumbers, purchasePhoneNumber, configureVoiceWebhook, configureAllPoolWebhooks, configureWebhookByPhone } from "./twilioService";
import { saveSubscription, sendIncomingCallPush, getVapidPublicKey } from "./pushService";
import { startTrainingSession, processTrainingTurn, resetTrainingSession, generateTTS } from "./training";
import { recordingPermitted, sendSmsSafely } from "./communications/safety";
import { deriveOtherPartyPhone, formatStaticCards } from "./contactMemory";
import { pendingCalls, users, phoneNumbers, deviceTokens, DIALOGUE_ENTRY_TYPES } from "@shared/schema";
import type { DialogueEntry, DialogueEntryType } from "@shared/schema";
import { GOAL_REQUIREMENTS, SLOT_KEYS } from "@shared/goalTypes";
import type { GoalType } from "@shared/goalTypes";
import { generateDialogueLibrary, MIN_DIALOGUE_ENTRIES } from "./dialogueLibraryGenerator";
import { validateUserWebhookUrl, parseTranscriptText } from "./airatomaWebhook";
import { deliverCallToAirAtoma } from "./airatomaRetryWorker";
import { db } from "./db";
import { eq, and } from "drizzle-orm";
import { registerTutorRoutes } from "./tutorRoutes";
import { isBenchmarkAdmin } from "./benchmark/adminGate";
import { registerAdminWebBoundary } from "./adminWeb";
import { registerMeetingPreflight } from "./meeting/routes";
import { registerMeetingApi } from "./meeting/api";
import { registerProjectModel } from "./projectModel/routes";
import { configureTranslatorDialer, registerTranslatorCall, getTranslatorCall, resolveTranslatorVoices, resolveTranslatorPlayback, sendTranslatorDtmf, speakTranslatorDigits, setTranslatorPassthrough } from "./translation/twilioBridge";
import { getClone, getCartesiaClone } from "./voiceLab/store";
import { requireReadyTranslatorClone, resolveTranslatorCloneProvider } from "./translation/cloneSpeech";
import { registerSecretaryRoutes } from "./secretary/routes";
import { registerMobileSecretary } from "./mobileSecretary/routes";
import { registerLegacyTestCallRoute } from "./secretary/legacyRoute";
import { registerChatGPTIntegration } from "./chatgpt/routes";
import { registerDevProductCrew, registerProductionProductCrew } from "./productCrew/bootstrap";
import { mcpReleaseConfiguration } from "./chatgpt/releaseConfig";
import { integrationStore } from "./chatgpt/store";
import { secretaryBackend } from "./chatgpt/secretary";
import { dialSecretaryTask, secretaryCallbackOrigin } from "./secretary/dialer";
import { notifySecretaryResult } from "./secretary/notifications";
import { bindSecretaryCall, finishSecretaryAttempt, getSecretaryTaskById, getSecretaryTaskForCall } from "./secretary/tasks";
import { signSecretaryStream } from "./secretary/streamAuth";
import { registerRetellPhone, endRetellPhone } from "./secretary/retellPhone";
import { publishSecretaryFeedEvent } from "./secretary/feed";
import {
  isDiagnosticRecordingUser,
  stampRecordingPolicy,
  scheduleAutoBenchmark,
} from "./benchmark/diagnosticRecording";

const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_PHONE_NUMBER = process.env.TWILIO_PHONE_NUMBER;
const TWILIO_TWIML_APP_SID = process.env.TWILIO_TWIML_APP_SID;
const TWILIO_API_KEY = process.env.TWILIO_API_KEY;
const TWILIO_API_SECRET = process.env.TWILIO_API_SECRET;
// Security: the /twilio/voice conference-join trust boundary relies on Twilio
// setting From=client:user-{id} on the signed request. That trust collapses if
// signature verification is off, so we NEVER honor the disable flag in production
// — it can only relax the check in non-production (local dev) environments.
const IS_PRODUCTION = process.env.NODE_ENV === "production";
const SIGNATURE_CHECK_DISABLE_REQUESTED = process.env.DISABLE_TWILIO_SIGNATURE_CHECK === "true";
const DISABLE_TWILIO_SIGNATURE_CHECK = SIGNATURE_CHECK_DISABLE_REQUESTED && !IS_PRODUCTION;
if (SIGNATURE_CHECK_DISABLE_REQUESTED && IS_PRODUCTION) {
  console.warn(
    "[Twilio Sig] DISABLE_TWILIO_SIGNATURE_CHECK is set but IGNORED in production — " +
    "signature verification stays ENABLED to protect the conference-join trust boundary."
  );
}

/** Conference routing is shared by normal iOS and no-Hint Copilot calls. */
export function isIosConferenceClientType(clientType: string | null | undefined): boolean {
  return clientType === "ios" || clientType === "ios_copilot";
}

// Call timeout in seconds - prevents early disconnect during silence/pauses
const CALL_TIMEOUT = parseInt(process.env.TALKHINT_CALL_TIMEOUT || "90", 10);
// Maximum call duration in seconds - safety limit to prevent runaway charges
// Default: 30 minutes (1800 seconds) - can be overridden with env var
// (raised from 10 min after real conversations were getting cut off)
const CALL_TIME_LIMIT = parseInt(process.env.TALKHINT_CALL_TIME_LIMIT || "1800", 10);

// Log Twilio config at startup for debugging
console.log("[Twilio Config] Startup diagnostics:");
console.log("  ACCOUNT_SID:", TWILIO_ACCOUNT_SID ? TWILIO_ACCOUNT_SID.substring(0, 10) + "..." : "NOT SET");
console.log("  AUTH_TOKEN:", TWILIO_AUTH_TOKEN ? "SET (hidden)" : "NOT SET");
console.log("  API_KEY:", TWILIO_API_KEY ? TWILIO_API_KEY.substring(0, 10) + "..." : "NOT SET");
console.log("  API_SECRET:", TWILIO_API_SECRET ? "SET (hidden)" : "NOT SET");
console.log("  TWIML_APP_SID:", TWILIO_TWIML_APP_SID ? TWILIO_TWIML_APP_SID.substring(0, 10) + "..." : "NOT SET");
console.log("  CALLER_ID:", TWILIO_PHONE_NUMBER || "NOT SET");
console.log("  Signature check:", DISABLE_TWILIO_SIGNATURE_CHECK ? "DISABLED" : "ENABLED");
console.log("  CALL_TIMEOUT:", CALL_TIMEOUT + "s");
console.log("  CALL_TIME_LIMIT:", CALL_TIME_LIMIT + "s (max duration)");

// Line token mapping: TH_NUM_X_TOKEN → lineId → phone number
// Maps environment variable tokens to line numbers (1-7)
const LINE_TOKENS: Record<string, number> = {};
for (let i = 1; i <= 7; i++) {
  const token = process.env[`TH_NUM_${i}_TOKEN`];
  if (token) {
    LINE_TOKENS[token] = i;
  }
}

// Line sessions: lineId → session token (simple in-memory for now)
const lineSessions: Map<string, { lineId: number; expiresAt: number }> = new Map();

// Validate Twilio signature middleware
function validateTwilioSignature(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (DISABLE_TWILIO_SIGNATURE_CHECK) {
    console.log("[Twilio Sig] Signature check DISABLED");
    return next();
  }
  
  if (!TWILIO_AUTH_TOKEN) {
    console.error("[Twilio Sig] No AUTH_TOKEN configured!");
    return res.status(500).send("Server misconfigured");
  }
  
  const signature = req.headers["x-twilio-signature"] as string;
  const url = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  
  const isValid = twilio.validateRequest(
    TWILIO_AUTH_TOKEN,
    signature,
    url,
    req.body
  );
  
  if (!isValid) {
    console.error("[Twilio Sig] INVALID signature for:", url);
    return res.status(403).send("Forbidden");
  }
  
  console.log("[Twilio Sig] Valid signature for:", url);
  next();
}

// ---------------------------------------------------------------------------
// Save-health status access gate.
//
// /health (the human page) and /api/health (its JSON data source) expose
// operational internals — table names, save-failure counts, schema-drift
// errors. They contain no secrets or user data, but they should not be public
// in production. The gate is *secure by default in production*: access is
// DENIED unless the requester proves they belong, via either
//   (1) a valid shared on-call token (HEALTH_STATUS_TOKEN), supplied as
//       ?token=, an x-health-token header, or a Bearer header (constant-time
//       compared), or
//   (2) a valid authenticated app session (the same Bearer session token the
//       /app UI uses).
// Outside production the page stays fully open so local/dev is frictionless.
// Env is read live (not at module load) so it can be toggled per request/test.
// ---------------------------------------------------------------------------
function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

async function healthAccessAllowed(req: express.Request): Promise<boolean> {
  if (isBenchmarkAdmin((req.user as any)?.email)) return true;
  // Frictionless outside production.
  if (process.env.NODE_ENV !== "production") return true;

  const authHeader = req.headers.authorization;
  const bearer = authHeader?.startsWith("Bearer ") ? authHeader.substring(7) : "";

  // (1) Shared on-call token.
  const expected = process.env.HEALTH_STATUS_TOKEN;
  if (expected) {
    const provided =
      (typeof req.query.token === "string" ? req.query.token : "") ||
      (typeof req.headers["x-health-token"] === "string" ? (req.headers["x-health-token"] as string) : "") ||
      bearer;
    if (provided && timingSafeEqualStr(provided, expected)) return true;
  }

  // (2) Authenticated app session (same Bearer session token the /app UI uses).
  if (bearer) {
    try {
      const userId = await getSessionUserId(bearer);
      if (userId) return true;
    } catch {
      // Treat a session-lookup failure as no access; never throw from the gate.
    }
  }

  // Secure by default: deny in production when neither check passes.
  return false;
}

// Handle both ESM (development) and CommonJS (production bundle)
let __dirnameResolved: string;
try {
  __dirnameResolved = path.dirname(fileURLToPath(import.meta.url));
} catch {
  // Fallback for CommonJS production build
  __dirnameResolved = process.cwd();
}

// Backstop for the AirAtoma delivery, driven by the /twilio/status callback.
// The primary delivery is enqueued from the /twilio-stream WebSocket close
// handler; if the process crashed mid-teardown that never ran. Here we recover
// it from the transcript persisted on the call record, but ONLY when no delivery
// row exists yet for this callId — so under normal operation (close handler ran)
// this is a no-op and never double-sends. Re-sends are safe anyway (AirAtoma
// dedupes on callId + the queue upserts on callId), so even a rare race with the
// close handler at worst causes one extra POST. Never throws.
async function recoverAirAtomaDeliveryIfMissing(
  callSid: string,
  durationSecsHint?: number,
): Promise<void> {
  const existing = await storage.getAirAtomaDeliveryByCallId(callSid);
  if (existing) return; // the WebSocket-close path already handled this call

  const call = await storage.getCallByCallSid(callSid);
  if (!call || !call.userId) return;
  // Copilot calls intentionally have no transcript/CRM delivery. Their call
  // record still receives normal status and duration updates.
  if ((call.metadata as any)?.mode === "copilot") return;
  // Incoming Copilot acceptance persists its mode on pendingCalls in the same
  // update that marks it accepted. Consult that durable gate as a fail-closed
  // fallback if the separate history metadata write was interrupted.
  const [pending] = await db.select({ clientType: pendingCalls.clientType })
    .from(pendingCalls)
    .where(eq(pendingCalls.callSid, callSid))
    .limit(1);
  if (pending?.clientType === "ios_copilot") return;

  // An empty transcript is fine: we still send a minimal record (caller name/number
  // + duration) so a sub-5s call or a Deepgram miss is never silently dropped.
  const transcriptText = (call.transcript || "").trim();

  // Other party = the caller on an incoming call, the dialed number otherwise.
  const otherPhone = call.direction === "incoming" ? call.fromNumber : call.toNumber;
  let callerName = otherPhone || "Unknown";
  if (otherPhone) {
    try {
      const mem = await storage.getContactMemory(call.userId, otherPhone);
      if (mem?.name && mem.name.trim()) callerName = mem.name.trim();
    } catch {
      // fall back to the phone number on lookup failure
    }
  }

  // Prefer Twilio's reported CallDuration; otherwise derive from the record.
  let durationSecs = durationSecsHint ?? 0;
  if (!durationSecs && call.endedAt && call.startedAt) {
    durationSecs = Math.max(
      0,
      (new Date(call.endedAt).getTime() - new Date(call.startedAt).getTime()) / 1000,
    );
  }

  // Send to the owner's personal AirAtoma URL. No server-wide fallback — if the
  // owner hasn't set one, deliverCallToAirAtoma skips it.
  let targetUrl: string | null = null;
  try {
    const owner = await storage.getUser(call.userId);
    if (owner?.airatomaWebhookUrl && owner.airatomaWebhookUrl.trim()) {
      targetUrl = owner.airatomaWebhookUrl.trim();
    }
  } catch {
    // on lookup failure, leave targetUrl null → delivery is skipped
  }

  console.log(`[Twilio Status] AirAtoma backstop recovering call ${callSid} (no delivery row found)`);
  await deliverCallToAirAtoma({
    callId: callSid,
    transcript: parseTranscriptText(transcriptText),
    callerName,
    durationSecs,
    targetUrl,
  });
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  registerAdminWebBoundary(app);
  registerMeetingPreflight(app);
  registerMeetingApi(app);
  registerProjectModel(app);
  registerDevProductCrew(app);
  registerProductionProductCrew(app);
  registerMobileSecretary(app);
  setupWebSocket(httpServer);
  registerChatGPTIntegration(app, mcpReleaseConfiguration(
    process.env, process.env.NODE_ENV === "production", () => process.env.SESSION_SECRET ?? "",
  ), integrationStore, secretaryBackend(dialSecretaryTask));
  registerChatGPTIntegration(app, {
    // Personal GPT Actions is a separate confidential OAuth client. Defaults OFF.
    enabled: process.env.CHATGPT_ACTIONS_ENABLED === "true",
    outboundEnabled: process.env.CHATGPT_ACTIONS_OUTBOUND_ENABLED === "true",
    origin: process.env.CHATGPT_ACTIONS_ORIGIN ?? "",
    clientId: "talkhint-personal-actions",
    redirectUri: process.env.CHATGPT_ACTIONS_REDIRECT_URI ?? "",
    signingKey: () => process.env.SESSION_SECRET ?? "",
    actions: { ownerId: process.env.CHATGPT_ACTIONS_OWNER_ID ?? "",
      clientSecret: () => process.env.CHATGPT_ACTIONS_CLIENT_SECRET ?? "" },
  }, integrationStore, secretaryBackend(dialSecretaryTask));
  registerSecretaryRoutes(app, {
    dial: dialSecretaryTask,
    notify: async (report) => {
      const task = await getSecretaryTaskById(report.id);
      if (!task) throw new Error("Secretary task disappeared before notification");
      await notifySecretaryResult(task.userId, task.id);
    },
  });
  // These callbacks are isolated from /twilio/voice and the owner-operated
  // Hint call path. Signed Twilio requests are the only authority for a
  // task/SID pair; the bidirectional stream checks the pair again on start.
  app.post("/twilio/secretary/voice", validateTwilioSignature, async (req, res) => {
    const taskId = String(req.query.taskId ?? "");
    const callSid = String(req.body.CallSid ?? "");
    try {
      // Dev's general Twilio validator may be disabled. This real telephone
      // pilot still requires a provider signature before binding or registering.
      if ((await getSecretaryTaskById(taskId))?.voiceProvider === "retell" &&
        (!TWILIO_AUTH_TOKEN || !twilio.validateRequest(TWILIO_AUTH_TOKEN,
          req.get("X-Twilio-Signature") ?? "",
          new URL(req.originalUrl, secretaryCallbackOrigin()).toString(), req.body))) {
        return res.status(403).send("Invalid Retell telephone callback signature");
      }
      const bound = await bindSecretaryCall(taskId, callSid);
      if (!bound) return res.status(403).send("Secretary task is not assigned to this call");
      // Twilio may request TwiML just before the originating worker has
      // attached the create response's SID to the durable task row.
      let task = await getSecretaryTaskForCall(taskId, callSid);
      for (let i = 0; !task && i < 8; i++) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        task = await getSecretaryTaskForCall(taskId, callSid);
      }
      if (!task) return res.status(403).send("Secretary task is not assigned to this call");
      const origin = secretaryCallbackOrigin();
      const twiml = new twilio.twiml.VoiceResponse();
      if (task.voiceProvider === "retell") {
        const sip = await registerRetellPhone(task.id, callSid, origin);
        const monitor = twiml.start().stream({
          url: new URL("/secretary-retell-monitor", origin).toString().replace(/^https:/, "wss:"),
          track: "both_tracks",
        });
        monitor.parameter({ name: "taskId", value: task.id });
        monitor.parameter({ name: "streamAuth", value: signSecretaryStream(task.id, callSid) });
        twiml.dial({ timeLimit: SECRETARY_CALL_LIMIT_SECONDS, timeout: 30 }).sip(sip);
        twiml.hangup();
        return res.type("text/xml").send(twiml.toString());
      }
      const stream = twiml.connect().stream({
        url: new URL("/secretary-stream", origin).toString().replace(/^https:/, "wss:"),
      });
      stream.parameter({ name: "taskId", value: task.id });
      stream.parameter({ name: "streamAuth", value: signSecretaryStream(task.id, callSid) });
      res.type("text/xml").send(twiml.toString());
    } catch (error: any) {
      console.error(`[Secretary] voice callback failed: ${error?.message ?? error}`);
      res.status(503).send("Secretary call unavailable");
    }
  });
  app.post("/twilio/secretary/status", validateTwilioSignature, async (req, res) => {
    const taskId = String(req.query.taskId ?? "");
    const callSid = String(req.body.CallSid ?? "");
    const status = String(req.body.CallStatus ?? "");
    try {
      if ((await getSecretaryTaskById(taskId))?.voiceProvider === "retell" &&
        (!TWILIO_AUTH_TOKEN || !twilio.validateRequest(TWILIO_AUTH_TOKEN,
          req.get("X-Twilio-Signature") ?? "",
          new URL(req.originalUrl, secretaryCallbackOrigin()).toString(), req.body))) {
        return res.status(403).send("Invalid Retell telephone callback signature");
      }
      const bound = await bindSecretaryCall(taskId, callSid);
      if (!bound) return res.status(403).send("Secretary task is not assigned to this call");
      if (["completed", "no-answer", "busy", "failed", "canceled"].includes(status)) {
        await endRetellPhone(taskId);
      }
      const task = await finishSecretaryAttempt(taskId, callSid, status);
      if (task) publishSecretaryFeedEvent(taskId, { type: "status", status: task.status });
      if (task && ["completed", "no-answer", "busy", "failed", "canceled"].includes(status)) {
        const call = await storage.getCallByCallSid(callSid);
        const { maskSensitiveText } = await import("./secretary/ownerLiveAssist");
        if (call) await storage.updateCall(call.id, {
          status, endedAt: new Date(), transcript: maskSensitiveText(task.transcript ?? ""),
        });
      }
      res.status(200).send("OK");
    } catch (error: any) {
      console.error(`[Secretary] status callback failed: ${error?.message ?? error}`);
      res.status(503).send("Status could not be saved");
    }
  });
  // The translator PSTN guest is deliberately originated server-side. Its
  // callback carries only a generated pairing id; it cannot enter normal
  // incoming/outgoing Hint routing.
  configureTranslatorDialer({
    async createGuestLeg(call) {
      if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN) throw new Error("Twilio credentials are not configured");
      const client = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);
      const url = new URL("/twilio/voice", call.baseUrl);
      url.searchParams.set("TranslatorCallId", call.id);
      url.searchParams.set("TranslatorLeg", "guest");
      const created = await client.calls.create({
        to: call.guestNumber, from: call.callerId, url: url.toString(), method: "POST",
        statusCallback: new URL("/twilio/status", call.baseUrl).toString(),
        statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
        statusCallbackMethod: "POST",
      });
      return { sid: created.sid };
    },
    async hangup(callSid) {
      await twilio(TWILIO_ACCOUNT_SID!, TWILIO_AUTH_TOKEN!).calls(callSid).update({ status: "completed" });
    },
  });

  // AI Tutor (external Tutor Engine) — practice sessions + Call Memory.
  registerTutorRoutes(app);

  // LIVE Ears & Brain Benchmark — admin-only measurement bench (separate
  // layer; never touches the production call path).
  const { registerBenchmarkRoutes } = await import("./benchmark/routes");
  registerBenchmarkRoutes(app);

  await import("./voiceLab/routes").then(({ registerVoiceLabRoutes }) => registerVoiceLabRoutes(app));
  const { registerSecretaryLabRoutes } = await import("./secretaryLab/routes");
  const { secretaryLab, secretaryLabReadiness } = await import("./secretaryLab/runtime");
  if (process.env.NODE_ENV === "development" && process.env.REPLIT_DEPLOYMENT !== "1") {
    const { registerChatLabRoutes } = await import("./chatLab/routes");
    registerChatLabRoutes(app);
    const { registerAgataVoiceLabRoutes } = await import("./agataVoiceLab/routes");
    registerAgataVoiceLabRoutes(app);
  }
  registerSecretaryLabRoutes(app, secretaryLab, secretaryLabReadiness);
  if (process.env.NODE_ENV === "development" && process.env.REPLIT_DEPLOYMENT !== "1") {
    const { liveEngineLab, liveEngineReadiness } = await import("./secretaryLab/liveEngine");
    registerSecretaryLabRoutes(app, liveEngineLab, liveEngineReadiness, "/api/admin/secretary-lab/live-engine");
  }
  await import("./secretaryLab/retellRoutes").then(({ registerRetellLabRoutes }) => registerRetellLabRoutes(app));
  const { retellEngineLab } = await import("./secretaryLab/retellEngine");
  const { registerRetellLabRoutes } = await import("./secretaryLab/retellRoutes");
  registerRetellLabRoutes(app, retellEngineLab, "/api/admin/secretary-lab/retell-engine");
  if (process.env.NODE_ENV === "development" && process.env.REPLIT_DEPLOYMENT !== "1") {
    const { registerRehearsalRoutes } = await import("./rehearsal/routes");
    registerRehearsalRoutes(app);
  }
  if (process.env.NODE_ENV === "development") {
    const { registerComparisonRoutes } = await import("./secretaryLab/comparisonRoutes");
    const { PgComparisonRepository } = await import("./secretaryLab/comparisonStore");
    const { retellSecretaryLab } = await import("./secretaryLab/retell");
    const { dbReady, pool } = await import("./db");
    await dbReady;
    // No in-memory fallback: a missing DB/schema must produce an honest 503.
    const store = new PgComparisonRepository({
      query: (...args: any[]) => {
        if (!pool) return Promise.reject(new Error("Comparison database unavailable"));
        return (pool.query as any)(...args);
      },
    });
    const { registerElevenEngineRoutes } = await import("./secretaryLab/elevenRoutes");
    const elevenLab = registerElevenEngineRoutes(app, store);
    registerComparisonRoutes(app, store, owner => [
      ...secretaryLab.reports(owner).map(report => ({ mode: "gpt" as const, report })),
      ...retellSecretaryLab.reports(owner).map(report => ({ mode: "retell" as const, report })),
      ...retellEngineLab.reports(owner).map(report => ({ mode: "retell-engine" as const, report })),
      ...elevenLab.history(owner).map(report => ({ mode: "eleven-engine" as const, report })),
    ]);
    const purge = () => store.purge().catch(() => console.error("[SecretaryLab] Comparison expiry cleanup failed"));
    void purge();
    setInterval(() => { void purge(); }, 3_600_000).unref();
  }
  await import("./copilotSpeech").then(({ registerCopilotSpeechRoute }) => registerCopilotSpeechRoute(app));

  // Translator Realtime Spike — dev-only test stand (404 in production).
  const { registerTranslatorSpike } = await import("./translation/spike");
  registerTranslatorSpike(app);

  // TalkHint UI - serve from dist/talkhint/ui (where bundled SDK is)
  // In production, use cwd-relative path; in dev, use __dirname-relative
  const talkhintUiPath = process.env.NODE_ENV === "production"
    ? path.join(process.cwd(), "dist/talkhint/ui")
    : path.join(__dirnameResolved, "../talkhint/ui");
  console.log("[TalkHint] Serving UI from:", talkhintUiPath);
  app.use("/admin/app", express.static(talkhintUiPath, {
    index: "index.html", setHeaders: res => res.setHeader("Cache-Control", "no-store"),
  }));

  app.get("/api/expo-url", (_req, res) => {
    let url = "";
    try { url = fs.readFileSync("/tmp/expo-tunnel-url.txt", "utf8").trim(); } catch (_) {}
    res.json({ url: url || null });
  });

  app.get("/expo", (_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Open TalkHint in Expo Go</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#0f0f14;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}
  .card{background:#1a1a24;border:1px solid #2a2a3a;border-radius:20px;padding:36px 28px;max-width:360px;width:100%;text-align:center}
  .logo{font-size:48px;margin-bottom:16px}
  h1{font-size:22px;font-weight:700;margin-bottom:8px}
  .sub{color:#8888aa;font-size:14px;margin-bottom:32px;line-height:1.5}
  .btn{display:block;background:#6366f1;color:#fff;text-decoration:none;border-radius:14px;padding:16px 24px;font-size:17px;font-weight:700;margin-bottom:16px;transition:opacity .15s}
  .btn:active{opacity:.8}
  .btn.disabled{background:#333;pointer-events:none}
  .url-box{background:#0f0f18;border:1px solid #2a2a3a;border-radius:10px;padding:12px 14px;font-size:11px;color:#6666aa;word-break:break-all;font-family:monospace;text-align:left;margin-bottom:20px;min-height:36px}
  .hint{font-size:12px;color:#55556a;line-height:1.6}
  .step{display:flex;align-items:flex-start;gap:10px;text-align:left;margin-bottom:10px}
  .step-num{background:#6366f1;color:#fff;font-size:11px;font-weight:700;width:20px;height:20px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:1px}
  .status{font-size:11px;color:#55aaa0;margin-bottom:8px}
</style>
</head>
<body>
<div class="card">
  <div class="logo">📱</div>
  <h1>Open in Expo Go</h1>
  <p class="sub">TalkHint mobile app — tap button on iPhone</p>
  <div class="status" id="status">Loading tunnel URL...</div>
  <a class="btn disabled" id="btn" href="#">Open TalkHint in Expo Go</a>
  <div class="url-box" id="urlbox">Waiting for tunnel...</div>
  <div class="hint">
    <div class="step"><div class="step-num">1</div><span>Expo Go — App Store</span></div>
    <div class="step"><div class="step-num">2</div><span>Нажмите кнопку выше или введите URL вручную в Expo Go</span></div>
    <div class="step"><div class="step-num">3</div><span>Settings → введите URL вашего TalkHint сервера</span></div>
  </div>
</div>
<script>
async function load() {
  try {
    const r = await fetch('/api/expo-url');
    const { url } = await r.json();
    if (url) {
      document.getElementById('btn').href = url;
      document.getElementById('btn').classList.remove('disabled');
      document.getElementById('urlbox').textContent = url;
      document.getElementById('status').textContent = '✅ Tunnel active';
      document.getElementById('status').style.color = '#55cc88';
    } else {
      document.getElementById('status').textContent = '⏳ Tunnel starting...';
      setTimeout(load, 3000);
    }
  } catch(e) {
    document.getElementById('status').textContent = '⚠️ Could not load URL';
    setTimeout(load, 5000);
  }
}
load();
</script>
</body>
</html>`);
  });

  const { registerPreparedHintPlans } = await import("./callPlans/routes");
  const { registerChat1A } = await import("./chat/routes");
  registerChat1A(app, authMiddleware);
  registerPreparedHintPlans(app, authMiddleware, async () => {
    const { callPlans } = await import("./callPlans/runtime");
    return callPlans();
  });

  app.get("/api/calls", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const calls = await storage.getUserCalls(user.id);
      // Attach the saved contact name (when one exists) so call history can show
      // a recognizable caller. Build a phone -> name map from the user's saved
      // contacts once, then look up each call's other-party number, instead of
      // querying per call.
      const memories = await storage.listContactMemories(user.id);
      const nameByPhone = new Map<string, string>();
      for (const m of memories) {
        if (m.name && m.name.trim()) nameByPhone.set(m.phoneNumber, m.name.trim());
      }
      const enriched = calls.map((call) => {
        const phone = deriveOtherPartyPhone(call);
        const contactName = phone ? nameByPhone.get(phone) ?? null : null;
        return { ...call, contactName };
      });
      res.json(enriched);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch calls" });
    }
  });

  app.get("/api/calls/:id", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const call = await storage.getCall(req.params.id);
      // Treat another user's call as not found: never expose it across users.
      if (!call || call.userId !== user.id) {
        return res.status(404).json({ message: "Call not found" });
      }
      const phone = deriveOtherPartyPhone(call);
      const mem = phone ? await storage.getContactMemory(user.id, phone) : undefined;
      const contactName = mem?.name && mem.name.trim() ? mem.name.trim() : null;
      res.json({ ...call, contactName });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch call" });
    }
  });

  app.get("/api/health", async (req, res) => {
    if (!(await healthAccessAllowed(req))) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    const schemaDrift = await checkSchemaDrift();
    const contactMemoryDrift = schemaDrift.tables.find((t) => t.table === "contact_memory");
    res.json({ 
      status: "ok", 
      timestamp: new Date().toISOString(),
      websocket: "ready",
      hintFallback: getHintFallbackStats(),
      contactMemory: {
        writes: getContactMemoryHealth(),
        drift: {
          checked: schemaDrift.checked,
          ok: contactMemoryDrift?.ok ?? true,
          table: "contact_memory",
          missingColumns: contactMemoryDrift?.missingColumns ?? [],
          ...(contactMemoryDrift?.error ? { error: contactMemoryDrift.error } : {}),
        },
      },
      schemaDrift,
      writes: getWriteHealth(),
      alertChannels: getAlertChannelStatus(),
      writeHealthAlerts: getWriteHealthAlertState(),
      airatomaDeliveries: await storage.getAirAtomaDeliveryStats(),
    });
  });

  // Human-readable DB save-health status page for on-call (renders /api/health).
  // In production, an unauthenticated visitor without a valid token gets a
  // token prompt (no internals) instead of the dashboard.
  app.get("/health", async (req, res) => {
    if (!(await healthAccessAllowed(req))) {
      return res.status(401).type("html").send(HEALTH_TOKEN_PROMPT_HTML);
    }
    res.type("html").send(HEALTH_STATUS_PAGE_HTML);
  });

  // Diagnostic endpoint to help debug domain/deployment issues
  app.get("/api/build", async (req, res) => {
    const { isDatabaseAvailable } = await import("./db");
    const { commit, dirty, sourceHash, builtAt } = codeVersion();
    res.set("Cache-Control", "no-store");
    res.json({
      commit, dirty, sourceHash, builtAt,
      host: req.hostname,
      env: process.env.NODE_ENV || "unknown",
      dbConnected: isDatabaseAvailable(),
      dbUrlPresent: !!process.env.DATABASE_URL,
      replId: process.env.REPL_ID?.substring(0, 8) || "unknown",
      timestamp: new Date().toISOString(),
      sessionType: "express-session",
      linesConfigured: Object.keys(LINE_TOKENS).length,
    });
  });

  // =============================================
  // LINE-BASED AUTHENTICATION (for contractors)
  // =============================================
  
  // Auth by line token: POST /auth/by-token
  // Input: { "token": "TH_NUM_X_TOKEN_VALUE" }
  // Output: { "ok": true, "lineId": 3, "session": "...", "twilioNumber": "+1..." }
  app.post("/auth/by-token", async (req, res) => {
    const { token } = req.body;
    
    if (!token || typeof token !== "string") {
      return res.status(400).json({ ok: false, error: "Token required" });
    }
    
    const lineId = LINE_TOKENS[token];
    if (!lineId) {
      console.log("[Auth Line] Invalid token attempt");
      return res.status(401).json({ ok: false, error: "Invalid token" });
    }
    
    // Find the phone number for this line from available_numbers
    // Lines are named TH-NUM-001, TH-NUM-002, etc
    const lineNum = String(lineId).padStart(3, "0");
    const lineName = `TH-NUM-${lineNum}`;
    
    try {
      const allNumbers = await storage.getAllAvailableNumbers();
      const lineNumber = allNumbers.find(n => n.subaccountName === lineName);
      
      if (!lineNumber) {
        console.log(`[Auth Line] No number found for line ${lineName}`);
        return res.status(404).json({ ok: false, error: "Line not configured" });
      }
      
      // Generate cryptographically secure session token
      const sessionToken = `line_${lineId}_${crypto.randomBytes(32).toString("hex")}`;
      const expiresAt = Date.now() + 24 * 60 * 60 * 1000; // 24 hours
      
      lineSessions.set(sessionToken, { lineId, expiresAt });
      
      console.log(`[Auth Line] Authorized line ${lineId} (${lineName}): ${lineNumber.twilioNumber}`);
      
      res.json({
        ok: true,
        lineId,
        lineName,
        twilioNumber: lineNumber.twilioNumber,
        session: sessionToken,
        expiresAt,
      });
    } catch (error: any) {
      console.error("[Auth Line] Error:", error.message);
      res.status(500).json({ ok: false, error: "Server error" });
    }
  });

  // Get Twilio Access Token for line-based auth
  // Requires: Authorization: Bearer <session_token>
  app.get("/twilio/access-token", async (req, res) => {
    const authHeader = req.headers.authorization;
    const sessionToken = authHeader?.replace("Bearer ", "");
    
    if (!sessionToken) {
      return res.status(401).json({ error: "Session token required" });
    }
    
    const session = lineSessions.get(sessionToken);
    if (!session || session.expiresAt < Date.now()) {
      lineSessions.delete(sessionToken);
      return res.status(401).json({ error: "Session expired or invalid" });
    }
    
    if (!TWILIO_ACCOUNT_SID || !process.env.TWILIO_API_KEY || !process.env.TWILIO_API_SECRET) {
      return res.status(500).json({ error: "Twilio credentials not configured" });
    }
    
    const { lineId } = session;
    const identity = `line_${lineId}`;
    
    // Find the phone number for this line
    const lineNum = String(lineId).padStart(3, "0");
    const lineName = `TH-NUM-${lineNum}`;
    const allNumbers = await storage.getAllAvailableNumbers();
    const lineNumber = allNumbers.find(n => n.subaccountName === lineName);
    
    const AccessToken = twilio.jwt.AccessToken;
    const VoiceGrant = AccessToken.VoiceGrant;

    const voiceGrant = new VoiceGrant({
      outgoingApplicationSid: TWILIO_TWIML_APP_SID,
      incomingAllow: true,
    });

    const token = new AccessToken(
      TWILIO_ACCOUNT_SID,
      process.env.TWILIO_API_KEY,
      process.env.TWILIO_API_SECRET,
      { identity }
    );

    token.addGrant(voiceGrant);

    console.log(`[Token] Generated access token for line: ${lineId}, identity: ${identity}`);
    res.json({
      token: token.toJwt(),
      identity,
      lineId,
      twilioNumber: lineNumber?.twilioNumber,
    });
  });

  // Admin endpoint: Configure webhooks for all numbers in the pool
  app.post("/api/admin/configure-webhooks", async (req, res) => {
    try {
      const adminKey = req.headers["x-admin-key"];
      if (adminKey !== process.env.ADMIN_SECRET_KEY) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      
      const allNumbers = await storage.getAllAvailableNumbers();
      const baseUrl = req.body.baseUrl || `https://${req.hostname}`;
      
      const result = await configureAllPoolWebhooks(
        allNumbers.map(n => ({
          twilioSid: n.twilioSid,
          subaccountSid: n.subaccountSid || undefined,
          subaccountToken: n.subaccountToken || undefined,
          twilioNumber: n.twilioNumber,
        })),
        baseUrl
      );
      
      res.json({
        message: "Webhook configuration complete",
        baseUrl,
        ...result,
      });
    } catch (error: any) {
      console.error("[Admin] Configure webhooks error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Admin endpoint: Configure webhook for a single number
  app.post("/api/admin/configure-webhook/:numberSid", async (req, res) => {
    try {
      const adminKey = req.headers["x-admin-key"];
      if (adminKey !== process.env.ADMIN_SECRET_KEY) {
        return res.status(401).json({ error: "Unauthorized" });
      }
      
      const { numberSid } = req.params;
      const { subaccountSid, subaccountToken } = req.body;
      const baseUrl = req.body.baseUrl || `https://${req.hostname}`;
      const webhookUrl = `${baseUrl}/twilio/voice`;
      
      const result = await configureVoiceWebhook(
        numberSid,
        webhookUrl,
        subaccountSid,
        subaccountToken
      );
      
      res.json(result);
    } catch (error: any) {
      console.error("[Admin] Configure single webhook error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Admin endpoint: Configure webhook by phone number (not SID) 
  app.post("/api/admin/configure-webhook-by-phone", async (req, res) => {
    try {
      const { phoneNumber, baseUrl } = req.body;
      
      if (!phoneNumber) {
        return res.status(400).json({ error: "phoneNumber required" });
      }
      
      const webhookBaseUrl = baseUrl || `https://${req.hostname}`;
      const webhookUrl = `${webhookBaseUrl}/twilio/voice`;
      
      console.log(`[Admin] Configuring webhook for ${phoneNumber} -> ${webhookUrl}`);
      
      const result = await configureWebhookByPhone(phoneNumber, webhookUrl);
      
      // If successful, update the database with the SID
      if (result.success && result.sid) {
        try {
          await db.execute(
            `UPDATE phone_numbers SET twilio_number_sid = '${result.sid}' WHERE twilio_number = '${phoneNumber}'`
          );
          console.log(`[Admin] Updated phone_numbers with SID: ${result.sid}`);
        } catch (dbError: any) {
          console.error("[Admin] Failed to update DB:", dbError.message);
        }
      }
      
      res.json({
        ...result,
        webhookUrl,
      });
    } catch (error: any) {
      console.error("[Admin] Configure webhook by phone error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // ElevenLabs Text-to-Speech endpoint
  app.post("/api/speak", async (req, res) => {
    const { text } = req.body;
    
    if (!text) {
      return res.status(400).json({ error: "Text is required" });
    }

    const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
    
    if (!ELEVENLABS_API_KEY) {
      console.log("[TTS] ElevenLabs not configured, using fallback");
      return res.status(503).json({ error: "TTS not configured" });
    }

    try {
      const voiceId = "21m00Tcm4TlvDq8ikWAM"; // Rachel - default voice
      
      const response = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "xi-api-key": ELEVENLABS_API_KEY,
          },
          body: JSON.stringify({
            text,
            model_id: "eleven_monolingual_v1",
            voice_settings: {
              stability: 0.5,
              similarity_boost: 0.75,
            },
          }),
        }
      );

      if (!response.ok) {
        throw new Error(`ElevenLabs API error: ${response.status}`);
      }

      const audioBuffer = await response.arrayBuffer();
      res.set("Content-Type", "audio/mpeg");
      res.send(Buffer.from(audioBuffer));
      
    } catch (error: any) {
      console.error("[TTS] Error:", error.message);
      res.status(500).json({ error: "TTS generation failed" });
    }
  });

  // Generate initial hint based on goal (LIVE mode)
  app.post("/api/generate-initial-hint", async (req, res) => {
    const { goal, language } = req.body;
    
    if (!goal) {
      return res.status(400).json({ error: "Goal is required" });
    }
    
    const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
    if (!OPENAI_API_KEY) {
      return res.status(503).json({ error: "AI not configured" });
    }
    
    const langName = LANGUAGE_NAMES[language] || "Russian";
    
    try {
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${OPENAI_API_KEY}`
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [
            {
              role: "system",
              content: `You are TalkHint. Generate the FIRST phrase user should say when they call to achieve their goal.

IMPORTANT: The phrase MUST be in ENGLISH because user is calling an English-speaking person.

${LIVE_ANTI_LOOP_RULES}

Return JSON: {"en": "phrase IN ENGLISH 5-10 words", "translation": "same phrase translated to ${langName}"}`
            },
            {
              role: "user",
              content: `Goal: ${goal}\n\nWhat should user say FIRST when they call?`
            }
          ],
          temperature: 0.5,
          max_tokens: 100
        })
      });
      
      if (!response.ok) {
        throw new Error(`OpenAI API error: ${response.status}`);
      }
      
      const data = await response.json();
      const content = data.choices?.[0]?.message?.content || "";
      
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return res.json({ en: parsed.en, translation: parsed.translation });
      }
      
      return res.json({ en: "Hello, I am calling about...", translation: "Здравствуйте, я звоню по поводу..." });
    } catch (error: any) {
      console.error("[InitialHint] Error:", error.message);
      return res.json({ en: "Hello, I am calling about...", translation: "Здравствуйте, я звоню по поводу..." });
    }
  });

  // Push notification endpoints
  app.get("/api/push/vapid-key", (req, res) => {
    const publicKey = getVapidPublicKey();
    if (!publicKey) {
      return res.status(500).json({ error: "Push notifications not configured" });
    }
    res.json({ publicKey });
  });

  app.post("/api/push/subscribe", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const { subscription } = req.body;
      if (!subscription || !subscription.endpoint || !subscription.keys) {
        return res.status(400).json({ error: "Invalid subscription data" });
      }

      await saveSubscription(user.id, subscription);
      res.json({ success: true, message: "Subscription saved" });
    } catch (error: any) {
      console.error("[Push] Subscribe error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Generic device token registration (platform-agnostic)
  // Used by iOS app, future Android app, etc.
  app.post("/api/devices/register", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const { platform, token, bundleId, appVersion, deviceModel, environment } = req.body;

      if (!platform || !token) {
        return res.status(400).json({ error: "platform and token required" });
      }

      // Standard alert APNs tokens and PushKit VoIP tokens have different APNs
      // topics and must never be substituted for one another.
      const allowedPlatforms = ["ios", "ios_alert", "android"];
      if (!allowedPlatforms.includes(platform)) {
        return res.status(400).json({ error: `platform must be one of: ${allowedPlatforms.join(", ")}` });
      }

      await db.insert(deviceTokens).values({
        userId: user.id,
        platform,
        token,
        bundleId: bundleId || null,
        appVersion: appVersion || null,
        deviceModel: deviceModel || null,
        environment: environment || "production",
        isActive: true,
      }).onConflictDoUpdate({
        target: [deviceTokens.token, deviceTokens.platform],
        set: {
          userId: user.id,
          bundleId: bundleId || null,
          appVersion: appVersion || null,
          deviceModel: deviceModel || null,
          environment: environment || "production",
          isActive: true,
          lastUsedAt: new Date(),
        },
      });

      console.log(`[Devices] Registered ${platform} device for user ${user.id}`);
      res.json({ success: true });
    } catch (error: any) {
      console.error("[Devices] Register error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/devices/unregister", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) {
        return res.status(401).json({ error: "Not authenticated" });
      }

      const { token, platform } = req.body;
      if (!token || !platform) {
        return res.status(400).json({ error: "token and platform required" });
      }

      await db.delete(deviceTokens).where(
        and(
          eq(deviceTokens.userId, user.id),
          eq(deviceTokens.token, token),
          eq(deviceTokens.platform, platform)
        )
      );

      console.log(`[Devices] Unregistered ${platform} device for user ${user.id}`);
      res.json({ success: true });
    } catch (error: any) {
      console.error("[Devices] Unregister error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Call accept/reject endpoints for push notification flow
  app.post("/api/call/accept", authMiddleware, async (req, res) => {
    if (!copilotEnabled() && req.body?.clientType === "ios_copilot") {
      return res.status(410).json({ error: COPILOT_DISABLED, message: COPILOT_UNAVAILABLE });
    }
    try {
      const user = (req as any).user;
      const { callSid } = req.body;
      // clientType tells the hold loop how to bridge: "browser" (default) ->
      // <Dial><Client>, "ios"/"ios_copilot" -> conference joining.
      // Never accept arbitrary client types.
      const clientType: "browser" | "ios" | "ios_copilot" =
        req.body.clientType === "ios_copilot"
          ? "ios_copilot"
          : req.body.clientType === "ios"
            ? "ios"
            : "browser";

      if (!callSid) {
        return res.status(400).json({ error: "callSid required" });
      }

      // Ownership check: only the user who owns this pending call may accept it.
      const updated = await db.update(pendingCalls)
        .set({ status: "accepted", clientType })
        .where(and(eq(pendingCalls.callSid, callSid), eq(pendingCalls.userId, user.id)))
        .returning({ id: pendingCalls.id });

      if (updated.length === 0) {
        console.warn(`[Call] Accept denied - no pending call ${callSid} owned by user ${user.id}`);
        return res.status(404).json({ error: "Pending call not found" });
      }

      // Bind this call to its owner so the Twilio media stream routes live
      // transcripts/hints only to this user's UI clients.
      setCallOwner(callSid, user.id);
      if (clientType === "ios_copilot") {
        const call = await storage.getCallByCallSid(callSid);
        if (call) {
          await storage.updateCall(call.id, {
            metadata: { ...((call.metadata as any) || {}), mode: "copilot" },
          });
        }
      }

      const timestamp = new Date().toISOString();
      console.log(`[Call] ${callSid} @ ${timestamp} - Accept received (clientType=${clientType}), status changed to 'accepted'`);
      
      // Return conference name so the client can join (iOS uses it for outbound connect)
      const conferenceRoom = `call-${callSid}`;
      res.json({ success: true, status: "accepted", clientType, conference: conferenceRoom });
    } catch (error: any) {
      console.error("[Call] Accept error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/call/reject", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { callSid } = req.body;

      if (!callSid) {
        return res.status(400).json({ error: "callSid required" });
      }

      // Ownership check: only the user who owns this pending call may reject it.
      const updated = await db.update(pendingCalls)
        .set({ status: "rejected" })
        .where(and(eq(pendingCalls.callSid, callSid), eq(pendingCalls.userId, user.id)))
        .returning({ id: pendingCalls.id });

      if (updated.length === 0) {
        console.warn(`[Call] Reject denied - no pending call ${callSid} owned by user ${user.id}`);
        return res.status(404).json({ error: "Pending call not found" });
      }

      // Call is over before it began — drop any owner binding.
      clearCallOwner(callSid);

      // Hangup the call
      const client = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);
      await client.calls(callSid).update({ status: "completed" });

      const timestamp = new Date().toISOString();
      console.log(`[Call] ${callSid} @ ${timestamp} - Rejected, call terminated`);
      res.json({ success: true, status: "rejected" });
    } catch (error: any) {
      console.error("[Call] Reject error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Twilio HOLD loop endpoint - keeps caller on hold until accept/reject/timeout
  app.post("/api/twilio/hold", async (req, res) => {
    const callSid = req.query.callSid as string;
    const userId = req.query.userId as string;
    
    const timestamp = new Date().toISOString();
    console.log(`[Hold] ${callSid} @ ${timestamp} - checking status`);
    
    const VoiceResponse = twilio.twiml.VoiceResponse;
    const twimlResponse = new VoiceResponse();
    
    try {
      // Get pending call status from database
      const [pendingCall] = await db.select()
        .from(pendingCalls)
        .where(eq(pendingCalls.callSid, callSid));
      
      if (!pendingCall) {
        console.log(`[Hold] Call ${callSid} not found, hanging up`);
        twimlResponse.say("Sorry, this call could not be connected. Goodbye.");
        twimlResponse.hangup();
        return res.type("text/xml").send(twimlResponse.toString());
      }
      
      const now = new Date();
      const isExpired = pendingCall.expiresAt && new Date(pendingCall.expiresAt) < now;
      
      console.log(`[Hold] Call ${callSid} status: ${pendingCall.status}, expired: ${isExpired}`);
      
      if (pendingCall.status === "accepted") {
        if (!copilotEnabled() && pendingCall.clientType === "ios_copilot") {
          twimlResponse.say("Copilot is unavailable. Please use the updated application.");
          twimlResponse.hangup();
          return res.type("text/xml").send(twimlResponse.toString());
        }
        const host = req.get("host") || "talkhint.app";
        const streamUrl = `wss://${host}/twilio-stream`;
        const copilotCall = pendingCall.clientType === "ios_copilot";
        
        // Start media stream for transcription. The caller leg with both_tracks
        // captures the caller's audio plus whatever is played to the caller (the
        // bridged agent), so transcription works for both client and conference paths.
        if (!copilotCall) {
          const start = twimlResponse.start();
          start.stream({
            url: streamUrl,
            track: "both_tracks"
          }).parameter({ name: "callType", value: "incoming_answered" });
        }
        
        // Diagnostic recording (Task #173): incoming calls answered by a
        // diagnostic-flagged owner are recorded via native Twilio recording.
        // Fail-closed helper — any error means "don't record"; a recording
        // failure can never stop or degrade the call.
        const diagRecording = !copilotCall &&
          recordingPermitted(isIosConferenceClientType(pendingCall.clientType) ? "incoming_conference" : "incoming_browser") &&
          await isDiagnosticRecordingUser(pendingCall.userId);
        if (diagRecording) {
          void stampRecordingPolicy(callSid);
        }
        const recordingCallbackUrl = `https://${host}/twilio/recording-status`;

        twimlResponse.say({ voice: "alice" }, "Connecting you now.");
        
        if (isIosConferenceClientType(pendingCall.clientType)) {
          // iOS path: caller joins a per-call conference and waits. The iOS app
          // connects into the same conference via an outbound Twilio connect()
          // (handled in /twilio/voice), bridging the two legs.
          const conferenceRoom = `call-${callSid}`;
          console.log(`[Hold] ${callSid} ACCEPTED - route=IOS, caller joining conference: ${conferenceRoom}`);
          
          const dial = twimlResponse.dial({
            callerId: pendingCall.fromNumber || "",
            timeLimit: CALL_TIME_LIMIT
          });
          dial.conference({
            startConferenceOnEnter: false, // caller waits until the iOS agent joins
            endConferenceOnExit: true,     // end the call when the caller hangs up
            beep: "false",
            // Conference recording is mixed (dual-channel is not supported for
            // conferences) — still captured for diagnostic users.
            ...(diagRecording ? {
              record: "record-from-start" as const,
              recordingStatusCallback: recordingCallbackUrl,
              recordingStatusCallbackMethod: "POST" as const,
            } : {}),
          }, conferenceRoom);
          
          console.log(`[Hold] ${callSid} CONFERENCE bridge ready: ${conferenceRoom} | streamUrl: ${streamUrl}`);
          
        } else {
          // Browser path (unchanged): dial the user's browser client directly.
          const callUserId = pendingCall.userId || userId;
          const clientIdentity = `user-${callUserId}`;
          console.log(`[Hold] ${callSid} ACCEPTED - route=BROWSER, connecting to client:${clientIdentity}`);
          
          const dial = twimlResponse.dial({
            callerId: pendingCall.fromNumber || "",
            answerOnBridge: true,
            timeout: CALL_TIMEOUT,
            timeLimit: CALL_TIME_LIMIT,
            ...(diagRecording ? {
              record: "record-from-answer-dual" as const,
              recordingStatusCallback: recordingCallbackUrl,
              recordingStatusCallbackMethod: "POST" as const,
            } : {}),
          });
          dial.client(clientIdentity);
          
          console.log(`[Hold] ${callSid} DIALING browser client: ${clientIdentity} | streamUrl: ${streamUrl}`);
        }
        
      } else if (pendingCall.status === "rejected" || isExpired) {
        // User rejected or timeout
        console.log(`[Hold] Call ${callSid} ${pendingCall.status === "rejected" ? "REJECTED" : "EXPIRED"} - hanging up`);
        twimlResponse.say("The person you are calling is unavailable. Please try again later. Goodbye.");
        twimlResponse.hangup();
        
        // Update status to rejected if expired
        if (isExpired && pendingCall.status === "ringing") {
          await db.update(pendingCalls)
            .set({ status: "expired" })
            .where(eq(pendingCalls.callSid, callSid));
        }
        
      } else {
        // Still ringing - continue hold loop (silent, no annoying sounds)
        console.log(`[Hold] Call ${callSid} still RINGING - continuing hold`);
        
        const host = req.get("host") || "talkhint.app";
        const protocol = req.get("x-forwarded-proto") || "https";
        const holdUrl = `${protocol}://${host}/api/twilio/hold?callSid=${callSid}&userId=${userId}`;
        
        // Silent pause and loop back
        twimlResponse.pause({ length: 8 });
        twimlResponse.redirect({ method: "POST" }, holdUrl);
      }
      
    } catch (error: any) {
      console.error(`[Hold] Error for call ${callSid}:`, error.message);
      twimlResponse.say("An error occurred. Please try again later.");
      twimlResponse.hangup();
    }
    
    res.type("text/xml").send(twimlResponse.toString());
  });

  // Get pending call status (for PWA to check on open)
  app.get("/api/call/pending", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const [call] = await db.select()
        .from(pendingCalls)
        .where(eq(pendingCalls.userId, user.id))
        .orderBy(pendingCalls.createdAt);

      if (call && call.status === "ringing") {
        res.json({ hasPendingCall: true, call });
      } else {
        res.json({ hasPendingCall: false });
      }
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Generate Twilio Access Token for browser-based calling (user-based auth)
  app.get("/api/token", authMiddleware, async (req, res) => {
    const apiKey = process.env.TWILIO_API_KEY;
    const apiSecret = process.env.TWILIO_API_SECRET;
    
    if (!TWILIO_ACCOUNT_SID || !apiKey || !apiSecret) {
      console.error("[Token] Missing credentials:", {
        hasAccountSid: !!TWILIO_ACCOUNT_SID,
        hasApiKey: !!apiKey,
        hasApiSecret: !!apiSecret,
      });
      return res.status(500).json({ error: "Twilio API credentials not configured" });
    }

    // Use user-specific identity for incoming calls
    const user = (req as any).user;
    const identity = user ? `user-${user.id}` : "browser-user";
    
    const AccessToken = twilio.jwt.AccessToken;
    const VoiceGrant = AccessToken.VoiceGrant;

    const voiceGrant = new VoiceGrant({
      outgoingApplicationSid: TWILIO_TWIML_APP_SID,
      incomingAllow: true,
    });

    const token = new AccessToken(
      TWILIO_ACCOUNT_SID,
      apiKey,
      apiSecret,
      { identity }
    );

    token.addGrant(voiceGrant);

    console.log("[Token] Generated access token:");
    console.log("  identity:", identity);
    console.log("  accountSid:", TWILIO_ACCOUNT_SID?.substring(0, 10) + "...");
    console.log("  apiKey:", apiKey?.substring(0, 10) + "...");
    console.log("  twimlApp:", TWILIO_TWIML_APP_SID?.substring(0, 10) + "...");
    console.log("  callerId:", TWILIO_PHONE_NUMBER || "NOT SET");

    // Fire-and-forget pre-warm: kills 500-1500ms OpenAI cold-start tax on the
    // first hint. Runs during the 3-10s PSTN ringing window so it's free latency.
    if (process.env.OPENAI_API_KEY) {
      fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          max_tokens: 1,
          messages: [{ role: "user", content: "hi" }],
        }),
        signal: AbortSignal.timeout(3000),
      })
        .then((r) => console.log(r.ok ? "[prewarm] OpenAI warmed" : `[prewarm] OpenAI warm-up non-2xx: ${r.status}`))
        .catch((e: any) => console.warn("[prewarm] OpenAI warm-up failed (non-critical):", e.message));
    }

    res.json({ token: token.toJwt(), identity });
  });

  // TwiML webhook for browser-initiated calls AND incoming calls
  // Note: validateTwilioSignature middleware can be enabled in production
  app.post("/twilio/voice", validateTwilioSignature, async (req, res) => {
    const toNumber = req.body.To || req.body.to || req.query.To || req.query.to;
    const fromNumber = req.body.From || req.body.from;
    // Custom CallerId param from browser device.connect() (From is overwritten by Twilio with client identity)
    const customCallerId = req.body.CallerId;
    const callSid = req.body.CallSid;
    const direction = req.body.Direction || "unknown";
    // Custom param from a client outbound connect() to join a call conference (iOS path)
    const joinConferenceRoom = req.body.conferenceRoom as string | undefined;
    // Translator calls are opt-in only through explicit iOS Twilio params.
    // These values are available only after Twilio signature validation.
    const translatorMode = String(req.body.TranslatorMode || req.query.TranslatorMode || "");
    const translatorVoice = String(req.body.TranslatorVoice || req.query.TranslatorVoice || "");
    const translatorPlayback = String(req.body.TranslatorPlayback || req.query.TranslatorPlayback || "");
    const translatorCallId = String(req.body.TranslatorCallId || req.query.TranslatorCallId || "");
    const translatorLeg = String(req.body.TranslatorLeg || req.query.TranslatorLeg || "");
    // Copilot is enabled only by this explicit, signed Twilio app parameter.
    // The client identity is checked again below; arbitrary caller legs cannot
    // select this routing mode.
    const copilotParam = String(req.body.CopilotMode || req.query.CopilotMode || "");
    const copilotRequested = copilotParam.length > 0;
    if (!copilotEnabled() && copilotRequested) {
      const unavailable = new twilio.twiml.VoiceResponse();
      unavailable.say("Copilot is unavailable. No outgoing call was placed.");
      unavailable.hangup();
      return res.type("text/xml").send(unavailable.toString());
    }
    
    const timestamp = new Date().toISOString();
    console.log(`[TwiML Voice] ===== CALL ${callSid} @ ${timestamp} =====`);
    console.log(`[TwiML Voice] Direction: ${direction} | To: ${toNumber} | From: ${fromNumber} | CallerId: ${customCallerId}`);
    console.log(`[TwiML Voice] Body params:`, JSON.stringify(req.body));

    const host = req.get("host") || "talkhint.app";
    const streamUrl = `wss://${host}/twilio-stream`;

    const VoiceResponse = twilio.twiml.VoiceResponse;
    const twimlResponse = new VoiceResponse();

    if (translatorLeg === "guest") {
      const paired = getTranslatorCall(translatorCallId);
      if (!paired) {
        twimlResponse.hangup();
        return res.type("text/xml").send(twimlResponse.toString());
      }
      const connect = twimlResponse.connect();
      const stream = connect.stream({ url: `wss://${host}/translator-twilio-stream` });
      stream.parameter({ name: "translatorCallId", value: paired.id });
      stream.parameter({ name: "translatorLeg", value: "guest" });
      return res.type("text/xml").send(twimlResponse.toString());
    }

    if (translatorMode === "ru_en") {
      // Only an authenticated iOS/device owner identity may originate this
      // mode. A PSTN request with these fields is never treated as translator.
      const ownerMatch = /^client:user-([A-Za-z0-9-]+)$/.exec(String(fromNumber || ""));
      const guestTo = String(req.body.GuestTo || req.body.guestTo || "");
      if (!ownerMatch || !/^\+[1-9]\d{7,14}$/.test(guestTo)) {
        twimlResponse.hangup();
        return res.type("text/xml").send(twimlResponse.toString());
      }
      const ownerId = ownerMatch[1];
      // Provider is an allowlisted, signed Twilio parameter from the
      // authenticated owner call. Unknown values preserve the ElevenLabs
      // default; the client never supplies a voice ID.
      const cloneProvider = resolveTranslatorCloneProvider(req.body.TranslatorProvider);
      // Owner→English is spoken exclusively with this account's ready clone.
      // Validate clone ownership and its provider key before creating any paid
      // guest leg. Never silently fall back to another provider.
      const ownerClone = await (cloneProvider === "cartesia" ? getCartesiaClone(ownerId) : getClone(ownerId))
        .catch(() => null);
      let cloneVoiceId: string;
      try {
        const apiKey = cloneProvider === "cartesia" ? process.env.CARTESIA_API_KEY : process.env.ELEVENLABS_API_KEY;
        cloneVoiceId = requireReadyTranslatorClone(cloneProvider, ownerClone, apiKey);
      } catch {
        const providerName = cloneProvider === "cartesia" ? "Cartesia" : "ElevenLabs";
        twimlResponse.say(`Translator is unavailable: your ${providerName} voice clone is not ready or voice synthesis is not configured.`);
        twimlResponse.hangup();
        return res.type("text/xml").send(twimlResponse.toString());
      }
      const ownerCallId = crypto.randomUUID();
      const resolvedVoice = resolveTranslatorVoices(translatorVoice);
      const resolvedPlayback = resolveTranslatorPlayback(translatorPlayback);
      let callerId = TWILIO_PHONE_NUMBER || "";
      try {
        const numbers = await db.select().from(phoneNumbers).where(eq(phoneNumbers.userId, ownerId)).limit(100);
        callerId = defaultCallingNumber(numbers)?.twilioNumber || callerId;
      } catch { /* no caller id is a closed failure below */ }
      if (!callerId) {
        twimlResponse.hangup();
        return res.type("text/xml").send(twimlResponse.toString());
      }
      const protocol = req.get("x-forwarded-proto") || "https";
      registerTranslatorCall({
        id: ownerCallId, ownerId, ownerCallSid: callSid, guestNumber: guestTo,
        callerId, baseUrl: `${protocol}://${host}`,
        cloneVoiceId,
        cloneProvider,
        voicePreference: resolvedVoice.preference, voices: resolvedVoice.voices,
        playbackPreference: resolvedPlayback,
      });
      setCallOwner(callSid, ownerId);
      try {
        if (!(await storage.getCallByCallSid(callSid))) {
          await storage.createCall({ userId: ownerId, callSid, fromNumber: callerId, toNumber: guestTo, direction: "outgoing", status: "active",
            metadata: { mode: "translator", direction: "ru_en_bidirectional", provider: "openai-realtime", model: process.env.TRANSLATOR_SPIKE_MODEL || "gpt-realtime", translatorCallId: ownerCallId, translatorPlayback: resolvedPlayback, translatorTurns: [] } });
        }
      } catch (error: any) {
        // Do not establish paid PSTN work without an auditable owner record.
        twimlResponse.hangup();
        return res.type("text/xml").send(twimlResponse.toString());
      }
      const connect = twimlResponse.connect();
      const stream = connect.stream({ url: `wss://${host}/translator-twilio-stream` });
      stream.parameter({ name: "translatorCallId", value: ownerCallId });
      stream.parameter({ name: "translatorLeg", value: "owner" });
      return res.type("text/xml").send(twimlResponse.toString());
    }

    // Check if this is an INCOMING call (someone calling our Twilio number)
    // When incoming: To = our Twilio number, From = external caller (NOT a client: identity)
    // Browser outbound calls have From = "client:user-{userId}"
    const isFromBrowser = fromNumber && fromNumber.startsWith("client:");
    const isIncomingToTwilioNumber = !isFromBrowser && toNumber && toNumber.startsWith("+");
    
    console.log(`[TwiML Voice] isFromBrowser: ${isFromBrowser}, isIncomingToTwilioNumber: ${isIncomingToTwilioNumber}`);
    
    // Look up if toNumber is one of our phone numbers
    // Try phoneNumbers table first (user-assigned), then available_numbers (line pool)
    let ownerUserId: string | null = null;
    let ownerPhoneNumberId: string | null = null;
    let ownerPhoneNumberType: string | null = null;
    let lineId: number | null = null;
    let lineName: string | null = null;
    
    if (isIncomingToTwilioNumber) {
      try {
        // First try: user-assigned phone numbers
        const phoneNumber = await storage.getPhoneNumberByTwilio(toNumber);
        if (phoneNumber) {
          ownerUserId = phoneNumber.userId;
          ownerPhoneNumberId = phoneNumber.id;
          ownerPhoneNumberType = phoneNumber.type;
          console.log("[TwiML Voice] INCOMING: Found owner userId:", ownerUserId);
        } else {
          // Second try: available_numbers pool (line-based)
          const allNumbers = await storage.getAllAvailableNumbers();
          const lineNumber = allNumbers.find(n => n.twilioNumber === toNumber);
          if (lineNumber && lineNumber.subaccountName) {
            // Extract lineId from name like "TH-NUM-001"
            const match = lineNumber.subaccountName.match(/TH-NUM-(\d+)/);
            if (match) {
              lineId = parseInt(match[1], 10);
              lineName = lineNumber.subaccountName;
              console.log(`[TwiML Voice] INCOMING: Found line ${lineId} (${lineName})`);
            }
          }
        }
      } catch (e) {
        console.error("[TwiML Voice] Error looking up phone owner:", e);
      }
    }

    if (isFromBrowser && joinConferenceRoom) {
      // CLIENT CONFERENCE JOIN (iOS path): the app's outbound connect() joins the
      // per-call conference. The held PSTN caller is placed into the same conference
      // by the hold loop, bridging the two legs without dialing the client directly.
      //
      // Authorization: `fromNumber` is the Twilio client identity ("client:user-{id}"),
      // which Twilio derives from the signed access token and cannot be spoofed by the
      // client. We verify the conference's owning pending call belongs to that same user,
      // is accepted, and is an iOS call before allowing the join — this blocks a user
      // from joining (eavesdropping/hijacking) another user's call by guessing a callSid.
      let joinAuthorized = false;
      const identity = fromNumber.replace(/^client:/, ""); // e.g. "user-123"
      const roomCallSid = joinConferenceRoom.startsWith("call-")
        ? joinConferenceRoom.slice("call-".length)
        : null;

      if (roomCallSid && identity.startsWith("user-")) {
        const joiningUserId = identity.slice("user-".length);
        try {
          const [pending] = await db.select()
            .from(pendingCalls)
            .where(eq(pendingCalls.callSid, roomCallSid))
            .limit(1);
          joinAuthorized = !!pending
            && pending.userId === joiningUserId
            && pending.status === "accepted"
            && isIosConferenceClientType(pending.clientType);
          if (!joinAuthorized) {
            console.warn(`[TwiML Voice] CONFERENCE JOIN denied for ${fromNumber} -> ${joinConferenceRoom} (pending owner/status/type mismatch)`);
          }
        } catch (e) {
          console.error("[TwiML Voice] Error validating conference join:", e);
        }
      } else {
        console.warn(`[TwiML Voice] CONFERENCE JOIN denied - malformed identity/room: ${fromNumber} / ${joinConferenceRoom}`);
      }

      if (joinAuthorized) {
        console.log(`[TwiML Voice] CONFERENCE JOIN from ${fromNumber} -> ${joinConferenceRoom}`);
        const dial = twimlResponse.dial({});
        dial.conference({
          startConferenceOnEnter: true, // the agent joining starts the conference
          endConferenceOnExit: true,    // end the call when the agent hangs up
          beep: "false",
        }, joinConferenceRoom);
        console.log("[TwiML Voice] Returning CONFERENCE JOIN TwiML for", joinConferenceRoom);
      } else {
        twimlResponse.say({ voice: "alice" }, "This call is no longer available. Goodbye.");
        twimlResponse.hangup();
      }
    } else if (ownerUserId) {
      // Opt-in AI Work handling must return BEFORE legacy push/SMS/hold logic.
      if (await tryIncomingSecretary(req, res, ownerUserId, ownerPhoneNumberId, ownerPhoneNumberType, callSid)) return;
      // INCOMING CALL: Send push notification and HOLD the call
      console.log("[TwiML Voice] INCOMING CALL from", fromNumber, "to", toNumber);
      
      // Save pending call to database with 120 second expiry
      try {
        const expiresAt = new Date(Date.now() + 120000); // 120 seconds
        await db.insert(pendingCalls).values({
          userId: ownerUserId,
          callSid,
          fromNumber,
          toNumber,
          status: "ringing",
          expiresAt,
        }).onConflictDoUpdate({
          target: pendingCalls.callSid,
          set: { status: "ringing", expiresAt },
        });
        console.log("[TwiML Voice] Saved pending call:", callSid);
      } catch (e: any) {
        console.error("[TwiML Voice] Failed to save pending call:", e.message);
      }

      // Record this incoming call in history (scoped to the number's owner).
      // Final status/endedAt are filled in later by the /twilio/status callback.
      try {
        const existing = await storage.getCallByCallSid(callSid);
        if (!existing) {
          await storage.createCall({
            userId: ownerUserId,
            phoneNumberId: ownerPhoneNumberId,
            callSid,
            fromNumber,
            toNumber,
            direction: "incoming",
            status: "ringing",
          });
          console.log("[TwiML Voice] Created incoming call record:", callSid);
        }
      } catch (e: any) {
        console.error("[TwiML Voice] Failed to create incoming call record:", e.message);
      }
      
      // Send push notification (async, don't wait)
      sendIncomingCallPush(ownerUserId, fromNumber, callSid).catch(err => {
        console.error("[TwiML Voice] Push notification failed:", err.message);
      });
      
      // Send SMS notification to user's forwarding phone (async, don't wait)
      (async () => {
        try {
          const [user] = await db.select().from(users).where(eq(users.id, ownerUserId));
          if (user?.forwardingPhone && TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN) {
            const recipient = user.forwardingPhone;
            const protocol = req.get("x-forwarded-proto") || "https";
            const appUrl = `${protocol}://${host}/app`;
            await sendSmsSafely("incoming_call_notification", () => twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN).messages.create({
              body: `📞 Incoming call from ${fromNumber}. Answer in app: ${appUrl}`,
              from: toNumber, // Use the Twilio number that received the call
              to: recipient
            }));
          } else {
            console.log("[TwiML Voice] No forwarding phone for SMS notification");
          }
        } catch (smsErr: any) {
          console.error("[TwiML Voice] SMS notification failed:", smsErr.message);
        }
      })();
      
      // Return HOLD TwiML - caller hears message while we wait for accept (no annoying sounds)
      const protocol = req.get("x-forwarded-proto") || "https";
      const holdUrl = `${protocol}://${host}/api/twilio/hold?callSid=${callSid}&userId=${ownerUserId}`;
      
      twimlResponse.say({ voice: "alice", language: "en-US" }, "Please hold while we connect your call.");
      twimlResponse.pause({ length: 8 });
      twimlResponse.redirect({ method: "POST" }, holdUrl);
      
      console.log("[TwiML Voice] Returning HOLD TwiML, redirect to:", holdUrl);
    } else if (lineId) {
      // INCOMING CALL to a LINE (not assigned to a user, but in the pool)
      // For now, just answer with a message - line owner should connect via web
      console.log(`[TwiML Voice] INCOMING CALL to line ${lineId} (${lineName}) from ${fromNumber}`);
      
      // TODO: Could broadcast to line's web clients via WebSocket
      // For now, just play a message
      twimlResponse.say({ voice: "alice", language: "en-US" }, 
        `Thank you for calling. This line is currently not attended. Please try again later.`
      );
      twimlResponse.hangup();
      
      console.log("[TwiML Voice] Line incoming call - not attended, hanging up");
    } else if (toNumber && toNumber.startsWith("+")) {
      // OUTBOUND CALL: Browser calling an external number
      // Try to get caller ID based on client identity
      let userCallerId = TWILIO_PHONE_NUMBER;
      let outboundLineId: number | null = null;
      const userIdentity = /^client:user-([A-Za-z0-9-]+)$/.exec(String(fromNumber || ""));
      const validE164 = /^\+[1-9]\d{7,14}$/.test(String(toNumber));
      if (copilotRequested && (!userIdentity || copilotParam !== "v1" || !validE164)) {
        console.warn(`[TwiML Voice] Rejecting invalid Copilot request from ${fromNumber} to ${toNumber}`);
        twimlResponse.hangup();
        return res.type("text/xml").send(twimlResponse.toString());
      }
      const copilotMode = copilotParam === "v1" && !!userIdentity && validE164;
      
      // Support both formats:
      // - Line-based: "client:line_X" (from /twilio/access-token with line auth)
      // - User-based: "client:user-{userId}" (from /api/token with user auth)
      if (fromNumber && fromNumber.startsWith("client:line_")) {
        // Line-based identity: lookup from available_numbers
        const lineIdStr = fromNumber.replace("client:line_", "");
        outboundLineId = parseInt(lineIdStr, 10);
        const outboundLineNum = String(outboundLineId).padStart(3, "0");
        const outboundLineName = `TH-NUM-${outboundLineNum}`;
        console.log(`[TwiML Voice] Looking up number for line: ${outboundLineId} (${outboundLineName})`);
        
        try {
          const allNumbers = await storage.getAllAvailableNumbers();
          const lineNumber = allNumbers.find(n => n.subaccountName === outboundLineName);
          if (lineNumber) {
            userCallerId = lineNumber.twilioNumber;
            console.log(`[TwiML Voice] Found line number: ${userCallerId}`);
          } else {
            console.log(`[TwiML Voice] No number found for line ${lineName}, using default`);
          }
        } catch (e: any) {
          console.error(`[TwiML Voice] Line lookup failed, using default:`, e.message);
        }
      } else if (userIdentity) {
        // User-based identity: lookup from phoneNumbers
        const userId = fromNumber.replace("client:user-", "");
        // Register this outbound call's owner so its live transcripts/hints are
        // routed to that user's /ui socket. Without this the media stream has no
        // owner and sendToUser drops everything fail-closed (no hints on screen).
        setCallOwner(callSid, userId);
        console.log(`[TwiML Voice] Registered call owner ${userId} for ${callSid}`);
        console.log(`[TwiML Voice] Looking up number for user: ${userId}`);
        try {
          const userNumbers = await db.select().from(phoneNumbers).where(eq(phoneNumbers.userId, userId)).limit(100);
          const defaultNumber = defaultCallingNumber(userNumbers);
          if (defaultNumber) {
            userCallerId = defaultNumber.twilioNumber;
            console.log(`[TwiML Voice] Found user number: ${userCallerId}`);
          } else {
            console.log(`[TwiML Voice] No numbers found for user ${userId}, using default`);
          }
        } catch (e: any) {
          console.error(`[TwiML Voice] DB lookup failed, using default:`, e.message);
        }
      } else {
        console.log(`[TwiML Voice] No client identity, using default callerId`);
      }
      
      console.log(`[TwiML Voice] OUTBOUND CALL to ${toNumber} from ${userCallerId}`);

      // Record this outbound call in history, scoped to the placing user. Only
      // user-based outbound calls have a known owner; line-based calls don't, so
      // we skip those. Final status/endedAt come later via /twilio/status.
      if (userIdentity) {
        const placingUserId = fromNumber.replace("client:user-", "");
        try {
          const existing = await storage.getCallByCallSid(callSid);
          if (!existing) {
            await storage.createCall({
              userId: placingUserId,
              callSid,
              fromNumber: String(userCallerId ?? ""),
              toNumber: String(toNumber),
              direction: "outgoing",
              status: "active",
              ...(copilotMode ? { metadata: { mode: "copilot" } } : {}),
            });
            console.log("[TwiML Voice] Created outgoing call record:", callSid);
          }
          if (!copilotMode) {
            const { callPlans } = await import("./callPlans/runtime");
            await (await callPlans()).bind(placingUserId, callSid, {
              preflight: req.body.HintPrepared === "1",
              ...(typeof req.body.HintPlanId === "string" ? { planId: req.body.HintPlanId } : {}),
              ...(typeof req.body.HintPlanHash === "string" ? { planHash: req.body.HintPlanHash } : {}),
              ...(typeof req.body.HintGoal === "string" ? { goal: req.body.HintGoal } : {}),
              ...(typeof req.body.HintOpening === "string" ? { opening: req.body.HintOpening } : {}),
              ...(typeof req.body.HintOpeningTranslation === "string" ? { translation: req.body.HintOpeningTranslation } : {}),
            });
          }
        } catch (e: any) {
          console.error("[TwiML Voice] Failed to create outgoing call record:", e.message);
          // An explicitly selected plan must not degrade to a different plan or
          // a call without its approved purpose. No callee is dialed on failure.
          if (req.body.HintPlanId || req.body.HintPlanHash || req.body.HintGoal) {
            return res.status(503).type("text/xml").send("<Response><Hangup/></Response>");
          }
        }
      }
      
      // Copilot is normal voice only: preserve the Dial and call history, but
      // do not start Hint media processing.
      if (!copilotMode) {
        const start = twimlResponse.start();
        start.stream({
          url: streamUrl,
          track: "both_tracks"
        });
      }
      
      // action fires when the <Dial> completes, on the PARENT (client) leg, so its
      // CallSid matches the record created above and DialCallStatus gives the final
      // outcome. The phone-number-level statusCallback does NOT fire for these
      // TwiML-app-originated outbound legs, so this is how we capture call end.
      const dialStatusUrl = `https://${host}/twilio/dial-status`;
       // Diagnostic recording (default OFF): record dual-channel only when
       // the placing user is explicitly flagged diagnostic_recording_enabled
       // (Task #173). Fail-closed: any error means "don't record"; recording
       // never alters call routing, streaming, or hints in any way.
      let diagnosticTestRecording = false;
      if (fromNumber && fromNumber.startsWith("client:user-") && recordingPermitted("outgoing_browser")) {
        diagnosticTestRecording = await isDiagnosticRecordingUser(
          fromNumber.replace("client:user-", ""),
        );
      }
      // Capability is necessary, never consent. The independent safety gate
      // above denies unverified participant consent, including for admins.
      const shouldRecord = !copilotMode && diagnosticTestRecording;
      if (shouldRecord) {
        // The admin-enabled diagnostic profile records silently regardless of
        // the counterpart number. No global or line-based switch can enable it.
        void stampRecordingPolicy(callSid);
      }
      const dial = twimlResponse.dial({ 
        callerId: userCallerId,
        answerOnBridge: true,
        timeout: CALL_TIMEOUT,
        timeLimit: CALL_TIME_LIMIT,
        action: dialStatusUrl,
        method: "POST",
        ...(shouldRecord ? {
          record: "record-from-answer-dual" as const,
          recordingStatusCallback: `https://${host}/twilio/recording-status`,
          recordingStatusCallbackMethod: "POST" as const,
        } : {}),
      });
      dial.number(toNumber);
      console.log("[TwiML Voice] Dialing:", toNumber, "with stream:", streamUrl);
    } else {
      twimlResponse.say("Sorry, this call cannot be connected.");
      console.log("[TwiML Voice] Could not route call - To:", toNumber, "From:", fromNumber);
    }

    const twimlXml = twimlResponse.toString();
    console.log("[TwiML Voice] Generated TwiML:", twimlXml);
    res.type("text/xml").send(twimlXml);
  });

  // Stores the native Twilio recording (URL/SID/duration/channels) in call
  // metadata when a diagnostic or benchmark recording completes, then queues
  // the automatic benchmark intake for diagnostic users. Never fails the
  // callback — recording bookkeeping must not affect telephony.
  app.post("/twilio/recording-status", validateTwilioSignature, async (req, res) => {
    try {
      const callSid = req.body.CallSid;
      const recordingUrl = req.body.RecordingUrl;
      const recordingStatus = req.body.RecordingStatus;
      if (callSid && recordingUrl && recordingStatus === "completed") {
        const call = await storage.getCallByCallSid(callSid);
        if (call) {
          const metadata = {
            ...(call.metadata as any ?? {}),
            benchmarkRecordingUrl: recordingUrl,
            benchmarkRecordingChannels: req.body.RecordingChannels,
            recordingSid: req.body.RecordingSid,
            recordingStatus,
            recordingDurationSecs: Number(req.body.RecordingDuration) || undefined,
            recordingCompletedAt: new Date().toISOString(),
          };
          await storage.updateCall(call.id, { metadata });
          console.log(`[Recording] Stored recording metadata for ${callSid}`);
          // Every diagnostic user's call is a test: auto-send to the benchmark.
          if (call.userId && recordingPermitted("recording_callback") && await isDiagnosticRecordingUser(call.userId)) {
            scheduleAutoBenchmark(callSid);
          }
        }
      }
    } catch (e: any) {
      console.error("[Recording] Failed to store recording metadata:", e.message);
    }
    res.status(200).send("OK");
  });

  // Twilio status callback endpoint - receives call status updates
  app.post("/twilio/status", validateTwilioSignature, async (req, res) => {
    const callSid = req.body.CallSid;
    const callStatus = req.body.CallStatus;
    const timestamp = new Date().toISOString();
    
    console.log(`[Twilio Status] ${callSid} @ ${timestamp} - Status: ${callStatus}`);
    console.log(`[Twilio Status] Full body:`, JSON.stringify(req.body));

    // Reflect the call's latest status in history. Terminal statuses also stamp
    // endedAt so the History tab shows when the call finished.
    if (callSid && callStatus) {
      const terminal = ["completed", "busy", "failed", "no-answer", "canceled"];
      handleTranslatorGuestStatus(callSid, callStatus);
      try {
        const call = await storage.getCallByCallSid(callSid);
        if (call) {
          const updates: Partial<typeof call> = { status: callStatus };
          if (terminal.includes(callStatus)) {
            updates.endedAt = new Date();
          }
          await storage.updateCall(call.id, updates);
        }
      } catch (e: any) {
        console.error(`[Twilio Status] Failed to update call record for ${callSid}:`, e.message);
      }

      // Backstop: the primary AirAtoma delivery is enqueued from the /twilio-stream
      // WebSocket close handler. If the server crashed mid-teardown that enqueue
      // never ran and the call would be lost forever. On a terminal status, recover
      // it here from the transcript persisted on the call record — but ONLY when no
      // delivery row exists yet, so we never double-send alongside the normal path.
      if (terminal.includes(callStatus)) {
        const callDurationSecs = Number(req.body.CallDuration) || undefined;
        void recoverAirAtomaDeliveryIfMissing(callSid, callDurationSecs).catch((e: any) =>
          console.error(`[Twilio Status] AirAtoma backstop failed for ${callSid}:`, e?.message ?? e),
        );
      }
    }
    
    res.status(200).send("OK");
  });

  // Dial action callback - fires when an outbound <Dial> completes.
  // Unlike the phone-number-level statusCallback (which only fires reliably for
  // INBOUND calls), this is requested on the PARENT/client leg of a browser- or
  // iOS-originated outbound call, so req.body.CallSid matches the record created
  // in /twilio/voice. DialCallStatus carries the final outcome of the dialed leg
  // (completed/busy/no-answer/failed/canceled). We stamp the record's final
  // status and endedAt here so outbound calls don't stay stuck "active".
  app.post("/twilio/dial-status", validateTwilioSignature, async (req, res) => {
    const callSid = req.body.CallSid;
    const dialCallStatus = req.body.DialCallStatus;
    const timestamp = new Date().toISOString();

    console.log(`[Twilio DialStatus] ${callSid} @ ${timestamp} - DialCallStatus: ${dialCallStatus}`);
    console.log(`[Twilio DialStatus] Full body:`, JSON.stringify(req.body));

    if (callSid && dialCallStatus) {
      // DialCallStatus is always terminal for the dialed leg. Map "answered" (the
      // call connected and later ended normally) to our "completed" status; the
      // rest already match our terminal vocabulary.
      const terminal = ["completed", "answered", "busy", "failed", "no-answer", "canceled"];
      try {
        const call = await storage.getCallByCallSid(callSid);
        if (call) {
          // Don't clobber a terminal status already set by /twilio/status.
          const alreadyEnded = !!call.endedAt;
          if (!alreadyEnded) {
            const mappedStatus = dialCallStatus === "answered" ? "completed" : dialCallStatus;
            const updates: Partial<typeof call> = { status: mappedStatus };
            if (terminal.includes(dialCallStatus)) {
              updates.endedAt = new Date();
            }
            await storage.updateCall(call.id, updates);
            console.log(`[Twilio DialStatus] Updated call ${callSid} -> status=${mappedStatus}`);
          }
        } else {
          console.log(`[Twilio DialStatus] No call record found for ${callSid}`);
        }
      } catch (e: any) {
        console.error(`[Twilio DialStatus] Failed to update call record for ${callSid}:`, e.message);
      }
    }

    // Empty TwiML: the dial is over, so let the parent leg hang up (same behavior
    // as before, when the TwiML document simply ended after <Dial>).
    res.type("text/xml").send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  });

  // Twilio outbound webhook - returns TwiML for basic voice call
  // Simple <Dial> only - no streaming for now
  app.post("/twilio/outbound", (req, res) => {
    // Target number passed via query param from /start-call
    const targetNumber = req.query.target as string;
    
    console.log("[TwiML] ===== OUTBOUND CALL =====");
    console.log("[TwiML] Target:", targetNumber);
    console.log("[TwiML] Body:", JSON.stringify(req.body));
    
    if (!targetNumber) {
      console.error("[TwiML] No target number provided!");
      return res.status(400).send("Missing target number");
    }
    
    // Simple TwiML: Say greeting, then Dial the target
    const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say>Connecting your call.</Say>
  <Dial answerOnBridge="true" callerId="${TWILIO_PHONE_NUMBER}" timeout="${CALL_TIMEOUT}" timeLimit="${CALL_TIME_LIMIT}">
    <Number timeout="${CALL_TIMEOUT}">${targetNumber}</Number>
  </Dial>
</Response>`;

    console.log("[TwiML] Returning simple Dial TwiML");
    res.type("text/xml").send(twiml);
  });

  // GET for testing
  app.get("/twilio/outbound", (req, res) => {
    const targetNumber = req.query.target as string || "+15551234567";
    
    const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say>Test call.</Say>
  <Dial answerOnBridge="true" timeout="${CALL_TIMEOUT}" timeLimit="${CALL_TIME_LIMIT}">
    <Number timeout="${CALL_TIMEOUT}">${targetNumber}</Number>
  </Dial>
</Response>`;

    res.type("text/xml").send(twiml);
  });

  registerLegacyTestCallRoute(app);
  const clients: Set<any> = new Set();

  app.get("/api/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    
    clients.add(res);
    
    res.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`);

    req.on("close", () => {
      clients.delete(res);
    });
  });

  // PREP MODE Chat endpoint - for rehearsal before calls
  app.post("/api/chat", async (req, res) => {
    try {
      const { message, language = "ru", isLiveCall = false, goal = "" } = req.body;
      
      if (!message) {
        return res.status(400).json({ error: "Message is required" });
      }
      
      const langName = LANGUAGE_NAMES[language] || "Russian";
      
      // FROZEN: Always use base prompt (TALKHINT_GOLDEN_PROMPT)
      // Custom prompts (activePromptId from phone_numbers) are NOT used for Basic plan
      // This is intentional - all users get the same base AI assistant behavior
      // LIVE branch bypasses buildLiveSystemPrompt, so the grounding layer is
      // included via buildLiveChatSystemPrompt (assembled + tested in shared/prompts).
      const systemPrompt = isLiveCall 
        ? withActionResults(buildLiveChatSystemPrompt({ goal, language }))
        : `${PREP_PROMPT}

${TALKHINT_GOLDEN_PROMPT}

USER'S GOAL: ${goal || "Unknown - ask what they want to accomplish"}
USER'S NATIVE LANGUAGE: ${langName}`;

      console.log("[Chat] Mode:", isLiveCall ? "LIVE" : "PREP", "Language:", language);
      
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: message }
          ],
          temperature: 0.7,
          max_tokens: 500,
        }),
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        console.error("[Chat] OpenAI error:", errorText);
        return res.status(500).json({ error: "AI service error" });
      }
      
      const data = await response.json();
      const reply = data.choices?.[0]?.message?.content || "";
      
      console.log("[Chat] Response:", reply.substring(0, 100) + "...");
      
      res.json({ 
        reply,
        mode: isLiveCall ? "live" : "prep"
      });
      
    } catch (error: any) {
      console.error("[Chat] Error:", error.message);
      res.status(500).json({ error: "Failed to process chat" });
    }
  });

  // ==================== V2 API ENDPOINTS ====================

  // Auth endpoints
  app.post("/api/auth/register", async (req, res) => {
    try {
      const { email, password, language } = req.body;
      if (!email || !password) {
        return res.status(400).json({ error: "Email and password required" });
      }
      
      const user = await registerUser(email, password, language);
      const token = await createSession(user.id);
      
      res.json({ 
        user: { id: user.id, email: user.email, language: user.language, plan: user.plan, isAdmin: isBenchmarkAdmin(user.email) },
        token 
      });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  app.post("/api/auth/login", async (req, res) => {
    try {
      const { email, password } = req.body;
      if (!email || !password) {
        return res.status(400).json({ error: "Email and password required" });
      }
      
      const user = await loginUser(email, password);
      const token = await createSession(user.id);
      
      res.json({ 
        user: { id: user.id, email: user.email, language: user.language, plan: user.plan, isAdmin: isBenchmarkAdmin(user.email) },
        token 
      });
    } catch (error: any) {
      res.status(401).json({ error: error.message });
    }
  });

  app.post("/api/auth/logout", async (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith("Bearer ")) {
      await deleteSession(authHeader.substring(7));
    }
    // Web access now uses the existing Passport session as well as the app
    // token. Signing out must close both; native clients keep the same reply.
    if (typeof req.logout === "function") {
      return req.logout(() => {
        if (req.session) return req.session.destroy(() => {
          res.clearCookie("connect.sid");
          res.json({ success: true });
        });
        res.json({ success: true });
      });
    }
    res.json({ success: true });
  });

  app.get("/api/auth/me", authMiddleware, (req, res) => {
    // isAdmin lets the web client show the "Админ" button; actual access to
    // admin APIs is still enforced server-side by requireBenchmarkAdmin.
    const user = req.user as any;
    res.json({ user: { ...user, isAdmin: isBenchmarkAdmin(user?.email) } });
  });

  // Forwarding settings endpoints
  app.get("/api/settings/forwarding", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const [dbUser] = await db.select().from(users).where(eq(users.id, user.id));
      res.json({ forwardingPhone: dbUser?.forwardingPhone || null });
    } catch (error: any) {
      console.error("[Settings] Forwarding get error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/settings/forwarding", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { forwardingPhone } = req.body;
      
      // Validate E.164 format (optional, allow empty to clear)
      if (forwardingPhone && !/^\+?[1-9]\d{6,14}$/.test(forwardingPhone.replace(/[\s\-\(\)]/g, ""))) {
        return res.status(400).json({ error: "Invalid phone number format" });
      }
      
      // Normalize to E.164
      const normalized = forwardingPhone ? forwardingPhone.replace(/[\s\-\(\)]/g, "") : null;
      
      await db.update(users)
        .set({ forwardingPhone: normalized })
        .where(eq(users.id, user.id));
      
      console.log(`[Settings] User ${user.id} updated forwarding phone to: ${normalized}`);
      res.json({ success: true, forwardingPhone: normalized });
    } catch (error: any) {
      console.error("[Settings] Forwarding update error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Per-user AirAtoma webhook URL. Each user points their finished-call
  // transcripts at their own AirAtoma CRM endpoint. Empty value clears it, which
  // simply turns delivery off for that user — there is no server-wide fallback.
  app.get("/api/settings/airatoma", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const [dbUser] = await db.select().from(users).where(eq(users.id, user.id));
      res.json({ airatomaWebhookUrl: dbUser?.airatomaWebhookUrl || null });
    } catch (error: any) {
      console.error("[Settings] AirAtoma get error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/settings/airatoma", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { airatomaWebhookUrl } = req.body;

      const trimmed = typeof airatomaWebhookUrl === "string" ? airatomaWebhookUrl.trim() : "";
      // Allow empty to clear; otherwise require a safe public http(s) URL (blocks
      // SSRF-prone destinations: loopback/private/link-local/metadata, credentials).
      if (trimmed) {
        const err = validateUserWebhookUrl(trimmed);
        if (err === "private_host") {
          return res.status(400).json({ error: "Этот адрес недоступен. Укажите публичный URL вашего AirAtoma." });
        }
        if (err) {
          return res.status(400).json({ error: "Введите корректный URL, начинающийся с http:// или https://" });
        }
      }

      const normalized = trimmed || null;
      await db.update(users)
        .set({ airatomaWebhookUrl: normalized })
        .where(eq(users.id, user.id));

      console.log(`[Settings] User ${user.id} updated AirAtoma webhook URL (${normalized ? "set" : "cleared"})`);
      res.json({ success: true, airatomaWebhookUrl: normalized });
    } catch (error: any) {
      console.error("[Settings] AirAtoma update error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Per-user live-call feature toggles: Live Hints + Translation (both default ON).
  // Respected during live calls in server/websocket.ts. Disabling hints stops all
  // GPT/Gemini calls during the call; transcription, transcript saving, post-call
  // summary, and AirAtoma CRM delivery are unaffected (they run independently).
  app.get("/api/settings/hints", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const settings = await storage.getUserCallSettings(user.id);
      res.json(settings);
    } catch (error: any) {
      console.error("[Settings] Hints get error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  registerLiveHintRoutes(app, authMiddleware);

  app.post("/api/settings/hints", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { liveHintsEnabled, translationEnabled } = req.body ?? {};
      if (liveHintsEnabled !== undefined && typeof liveHintsEnabled !== "boolean") {
        return res.status(400).json({ error: "liveHintsEnabled must be a boolean" });
      }
      if (translationEnabled !== undefined && typeof translationEnabled !== "boolean") {
        return res.status(400).json({ error: "translationEnabled must be a boolean" });
      }
      const settings = await storage.setUserCallSettings(user.id, { liveHintsEnabled, translationEnabled });
      console.log(`[Settings] User ${user.id} updated call features: liveHints=${settings.liveHintsEnabled} translation=${settings.translationEnabled}`);
      res.json({ success: true, ...settings });
    } catch (error: any) {
      console.error("[Settings] Hints update error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Personal Context ("My Context") — free-text injected into every live hint.
  app.get("/api/user/context", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const context = await storage.getUserContext(user.id);
      res.json({ context });
    } catch (error: any) {
      console.error("[Context] Get error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/user/context", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { context } = req.body;
      if (context !== undefined && context !== null && typeof context !== "string") {
        return res.status(400).json({ error: "context must be a string" });
      }
      if (typeof context === "string" && context.length > 4000)
        return res.status(400).json({ error: "Описание себя — не более 4000 символов." });
      const saved = await storage.setUserContext(user.id, context ?? "");
      console.log(`[Context] User ${user.id} updated context (${saved.length} chars)`);
      res.json({ success: true, context: saved });
    } catch (error: any) {
      console.error("[Context] Update error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Contact Memory ("Contacts") — per-caller AI memory the user can view/edit/delete.
  app.get("/api/contacts", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const contacts = await storage.listContactMemories(user.id);
      res.json({ contacts });
    } catch (error: any) {
      console.error("[Contacts] List error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.put("/api/contacts/:id", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { id } = req.params;
      const { name, summary, notes, importance } = req.body ?? {};
      for (const [key, value] of Object.entries({ name, summary, notes, importance })) {
        if (value !== undefined && value !== null && typeof value !== "string") {
          return res.status(400).json({ error: `${key} must be a string` });
        }
      }
      // Empty/whitespace name clears it back to null.
      const normalizedName =
        name === undefined ? undefined : (typeof name === "string" && name.trim() ? name.trim() : null);
      const updated = await storage.updateContactMemoryById(user.id, id, {
        ...(normalizedName !== undefined ? { name: normalizedName } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(notes !== undefined ? { notes } : {}),
        ...(importance !== undefined ? { importance } : {}),
      });
      if (!updated) {
        return res.status(404).json({ error: "Contact not found" });
      }
      console.log(`[Contacts] User ${user.id} updated contact ${id}`);
      res.json({ success: true, contact: updated });
    } catch (error: any) {
      console.error("[Contacts] Update error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.delete("/api/contacts/:id", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { id } = req.params;
      const deleted = await storage.deleteContactMemoryById(user.id, id);
      if (!deleted) {
        return res.status(404).json({ error: "Contact not found" });
      }
      console.log(`[Contacts] User ${user.id} deleted contact ${id}`);
      res.json({ success: true });
    } catch (error: any) {
      console.error("[Contacts] Delete error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  registerIncomingRoutes(app, authMiddleware);
  registerPersonalityRoutes(app);
  registerCallLabRoutes(app);
  registerCrewRoutes(app);
  registerLiveHintModeRoutes(app);
  registerCallProfileRoutes(app, authMiddleware, {
    numbers: owner => storage.getUserPhoneNumbers(owner),
    pool: () => storage.getAllAvailableNumbers(),
    user: owner => storage.getUser(owner),
    connect: async (owner, choice, selected, name) => {
      const { pool, dbReady } = await import("./db");
      await dbReady;
      if (!pool) throw new Error("Database unavailable");
      const { assignProfiles } = await import("./callProfiles/assign");
      return assignProfiles(pool, owner, choice, inspectExistingVoiceNumber, selected, name);
    },
  });

  // Knowledge Cards ("Static Context") — per-user reusable project & company/
  // services facts injected into every live hint. Scoped to the owning user.
  const CARD_TYPES = ["project", "company"];
  const MAX_CARD_TITLE = 120;
  const MAX_CARD_BODY = 600;

  app.get("/api/cards", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const cards = await storage.listKnowledgeCards(user.id);
      const profile = req.query.profile ?? "personal";
      if (!validCardScope(profile)) return res.status(400).json({ error: "Invalid card profile" });
      res.json({ cards: cards.filter(c => (c.profileScope ?? "personal") === profile) });
    } catch (error: any) {
      console.error("[Cards] List error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/cards", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { cardType, title, body, sortOrder } = req.body ?? {};
      const profileScope = req.body?.profileScope ?? "personal";
      if (!validCardScope(profileScope)) return res.status(400).json({ error: "Invalid card profile" });
      if (!CARD_TYPES.includes(cardType)) {
        return res.status(400).json({ error: "cardType must be 'project' or 'company'" });
      }
      if (typeof title !== "string" || !title.trim()) {
        return res.status(400).json({ error: "title is required" });
      }
      if (typeof body !== "string" || !body.trim()) {
        return res.status(400).json({ error: "body is required" });
      }
      if (title.trim().length > MAX_CARD_TITLE || body.trim().length > MAX_CARD_BODY)
        return res.status(400).json({ error: "Название — до 120 символов, описание — до 600." });
      if (sortOrder !== undefined && !Number.isInteger(sortOrder)) {
        return res.status(400).json({ error: "sortOrder must be an integer" });
      }
      const created = await storage.createKnowledgeCard({
        profileScope,
        userId: user.id,
        cardType,
        title: title.trim(),
        body: body.trim(),
        sortOrder: Number.isInteger(sortOrder) ? sortOrder : 0,
      });
      if (!created) {
        return res.status(500).json({ error: "Failed to create card" });
      }
      console.log(`[Cards] User ${user.id} created ${cardType} card ${created.id}`);
      res.json({ success: true, card: created });
    } catch (error: any) {
      console.error("[Cards] Create error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.put("/api/cards/:id", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { id } = req.params;
      const { cardType, title, body, sortOrder } = req.body ?? {};
      if (req.body?.profileScope !== undefined && !validCardScope(req.body.profileScope))
        return res.status(400).json({ error: "Invalid card profile" });
      if (cardType !== undefined && !CARD_TYPES.includes(cardType)) {
        return res.status(400).json({ error: "cardType must be 'project' or 'company'" });
      }
      if (title !== undefined && (typeof title !== "string" || !title.trim())) {
        return res.status(400).json({ error: "title must be a non-empty string" });
      }
      if (body !== undefined && (typeof body !== "string" || !body.trim())) {
        return res.status(400).json({ error: "body must be a non-empty string" });
      }
      if (typeof title === "string" && title.trim().length > MAX_CARD_TITLE ||
          typeof body === "string" && body.trim().length > MAX_CARD_BODY)
        return res.status(400).json({ error: "Название — до 120 символов, описание — до 600." });
      if (sortOrder !== undefined && !Number.isInteger(sortOrder)) {
        return res.status(400).json({ error: "sortOrder must be an integer" });
      }
      const updated = await storage.updateKnowledgeCardById(user.id, id, {
        ...(req.body?.profileScope !== undefined ? { profileScope: req.body.profileScope } : {}),
        ...(cardType !== undefined ? { cardType } : {}),
        ...(title !== undefined ? { title: title.trim() } : {}),
        ...(body !== undefined ? { body: body.trim() } : {}),
        ...(sortOrder !== undefined ? { sortOrder } : {}),
      });
      if (!updated) {
        return res.status(404).json({ error: "Card not found" });
      }
      stopIncomingCard(user.id,id);
      console.log(`[Cards] User ${user.id} updated card ${id}`);
      res.json({ success: true, card: updated });
    } catch (error: any) {
      console.error("[Cards] Update error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.delete("/api/cards/:id", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { id } = req.params;
      const deleted = await storage.deleteKnowledgeCardById(user.id, id);
      if(deleted)stopIncomingCard(user.id,id);
      if (!deleted) {
        return res.status(404).json({ error: "Card not found" });
      }
      console.log(`[Cards] User ${user.id} deleted card ${id}`);
      res.json({ success: true });
    } catch (error: any) {
      console.error("[Cards] Delete error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // ===== Dialogue libraries (auto-built per-user, per-goal call answer library) =====
  const GOAL_TYPES = Object.keys(GOAL_REQUIREMENTS) as GoalType[];
  const DIALOGUE_TYPE_SET = new Set<string>(DIALOGUE_ENTRY_TYPES as readonly string[]);
  const SLOT_SET = new Set<string>(SLOT_KEYS as string[]);
  const MAX_DIALOGUE_ENTRIES = 300;

  // Coerce arbitrary client input into a clean DialogueEntry[]. Anything
  // malformed is dropped so a bad edit can't corrupt the stored library.
  function sanitizeDialogueEntries(input: any): DialogueEntry[] {
    if (!Array.isArray(input)) return [];
    const out: DialogueEntry[] = [];
    input.slice(0, MAX_DIALOGUE_ENTRIES).forEach((item: any, i: number) => {
      if (!item || typeof item !== "object") return;
      const answer = typeof item.answer === "string" ? item.answer.trim() : "";
      if (!answer) return;
      const type = (typeof item.type === "string" && DIALOGUE_TYPE_SET.has(item.type)
        ? item.type
        : "typical") as DialogueEntryType;
      const variants = Array.isArray(item.variants)
        ? item.variants.filter((v: any) => typeof v === "string" && v.trim()).map((v: string) => v.trim().slice(0, 300))
        : [];
      out.push({
        id: typeof item.id === "string" && item.id ? item.id : crypto.randomUUID(),
        type,
        trigger: typeof item.trigger === "string" ? item.trigger.trim().slice(0, 300) : "",
        variants,
        answer: answer.slice(0, 600),
        translation: typeof item.translation === "string" ? item.translation.trim().slice(0, 600) : "",
        slot: typeof item.slot === "string" && SLOT_SET.has(item.slot) ? item.slot : null,
        sortOrder: Number.isInteger(item.sortOrder) ? item.sortOrder : i,
      });
    });
    return out;
  }

  app.get("/api/dialogue-libraries", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const libraries = await storage.listDialogueLibraries(user.id);
      res.json({ libraries });
    } catch (error: any) {
      console.error("[Dialogue] List error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Auto-generate a library for ONE goal from the user's goal + personal context
  // + knowledge cards. If `id` is supplied it regenerates (replaces) that goal's
  // library; otherwise it creates a NEW goal library. Keyed per user + goal (by
  // the library's own id), so several goals of the same goalType coexist.
  app.post("/api/dialogue-libraries/generate", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { id, goalType, goalText, language } = req.body ?? {};
      if (!GOAL_TYPES.includes(goalType as GoalType)) {
        return res.status(400).json({ error: "goalType is required and must be a valid goal type" });
      }
      const goalTextStr = typeof goalText === "string" ? goalText.trim() : "";
      const lang = typeof language === "string" && language ? language : "ru";
      // Regeneration targets an existing goal owned by this user.
      let existing: Awaited<ReturnType<typeof storage.getDialogueLibrary>> | undefined;
      if (typeof id === "string" && id) {
        existing = await storage.getDialogueLibrary(user.id, id);
        if (!existing) return res.status(404).json({ error: "Library not found" });
      }
      const [userContext, cards] = await Promise.all([
        storage.getUserContext(user.id),
        storage.listKnowledgeCards(user.id),
      ]);
      const entries = await generateDialogueLibrary({
        goalType: goalType as GoalType,
        goalText: goalTextStr,
        userContext,
        cards: formatStaticCards(cards),
        language: lang,
      });
      if (!entries.length) {
        return res.status(502).json({ error: "Generation returned no entries, please try again" });
      }
      const library = existing
        ? await storage.updateDialogueLibrary(user.id, existing.id, { goalType, goalText: goalTextStr, entries })
        : await storage.createDialogueLibrary(user.id, goalType, goalTextStr, entries);
      if (!library) return res.status(500).json({ error: "Failed to save library" });
      console.log(`[Dialogue] User ${user.id} generated ${entries.length} entries for goal ${library.id} (${goalType})`);
      // Warn (don't block — "не запрещаем, предупреждаем") if the library came out
      // smaller than the useful floor even after top-up passes, so the user knows
      // to regenerate or add lines rather than silently getting a thin library.
      const warning =
        entries.length < MIN_DIALOGUE_ENTRIES
          ? `Собрано только ${entries.length} реплик (цель — 80–100). Библиотека сохранена, но лучше нажать «Собрать заново» или дополнить вручную.`
          : undefined;
      res.json({ success: true, library, warning });
    } catch (error: any) {
      console.error("[Dialogue] Generate error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Create an empty library for a new goal (manual authoring path).
  app.post("/api/dialogue-libraries", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { goalType, goalText, entries } = req.body ?? {};
      if (!GOAL_TYPES.includes(goalType as GoalType)) {
        return res.status(400).json({ error: "goalType is required and must be a valid goal type" });
      }
      const goalTextStr = typeof goalText === "string" ? goalText.trim() : "";
      const clean = sanitizeDialogueEntries(entries);
      const library = await storage.createDialogueLibrary(user.id, goalType, goalTextStr, clean);
      if (!library) return res.status(500).json({ error: "Failed to create library" });
      console.log(`[Dialogue] User ${user.id} created library ${library.id} (${goalType})`);
      res.json({ success: true, library });
    } catch (error: any) {
      console.error("[Dialogue] Create error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/dialogue-libraries/:id", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const library = await storage.getDialogueLibrary(user.id, req.params.id);
      if (!library) return res.status(404).json({ error: "Library not found" });
      res.json({ library });
    } catch (error: any) {
      console.error("[Dialogue] Get error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Replace the whole library for one goal (by id) — the management UI sends the
  // full edited entries array (edit/add/delete/reorder are all just array edits).
  app.put("/api/dialogue-libraries/:id", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const { id } = req.params;
      const { entries, goalText, goalType } = req.body ?? {};
      if (!Array.isArray(entries)) {
        return res.status(400).json({ error: "entries array is required" });
      }
      if (goalType !== undefined && !GOAL_TYPES.includes(goalType as GoalType)) {
        return res.status(400).json({ error: "Invalid goalType" });
      }
      const existing = await storage.getDialogueLibrary(user.id, id);
      if (!existing) return res.status(404).json({ error: "Library not found" });
      const clean = sanitizeDialogueEntries(entries);
      const library = await storage.updateDialogueLibrary(user.id, id, {
        goalType: goalType !== undefined ? goalType : undefined,
        goalText: typeof goalText === "string" ? goalText.trim() : undefined,
        entries: clean,
      });
      if (!library) return res.status(500).json({ error: "Failed to save library" });
      console.log(`[Dialogue] User ${user.id} saved ${clean.length} entries for goal ${id}`);
      res.json({ success: true, library });
    } catch (error: any) {
      console.error("[Dialogue] Update error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.delete("/api/dialogue-libraries/:id", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const deleted = await storage.deleteDialogueLibrary(user.id, req.params.id);
      if (!deleted) return res.status(404).json({ error: "Library not found" });
      console.log(`[Dialogue] User ${user.id} deleted library ${req.params.id}`);
      res.json({ success: true });
    } catch (error: any) {
      console.error("[Dialogue] Delete error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Stripe endpoints
  app.get("/api/stripe/config", async (req, res) => {
    try {
      const publishableKey = await getStripePublishableKey();
      res.json({ publishableKey });
    } catch (error: any) {
      res.status(500).json({ error: "Stripe not configured" });
    }
  });

  app.get("/api/products", async (req, res) => {
    try {
      const products = await storage.listProductsWithPrices();
      
      const productsMap = new Map();
      for (const row of products) {
        if (!productsMap.has(row.product_id)) {
          productsMap.set(row.product_id, {
            id: row.product_id,
            name: row.product_name,
            description: row.product_description,
            metadata: row.product_metadata,
            prices: []
          });
        }
        if (row.price_id) {
          productsMap.get(row.product_id).prices.push({
            id: row.price_id,
            unit_amount: row.unit_amount,
            currency: row.currency,
            recurring: row.recurring,
          });
        }
      }
      
      res.json({ products: Array.from(productsMap.values()) });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Bootstrap Stripe products - creates TalkHint Basic if it doesn't exist
  app.all("/api/stripe/bootstrap", async (req, res) => {
    try {
      const { getUncachableStripeClient } = await import("./stripeClient");
      const stripe = await getUncachableStripeClient();
      
      if (!stripe) {
        return res.status(500).json({ error: "Stripe not configured" });
      }
      
      // Check existing products
      const existingProducts = await stripe.products.list({ active: true, limit: 100 });
      console.log("[Bootstrap] Found", existingProducts.data.length, "existing products");
      
      const basicProduct = existingProducts.data.find(p => 
        p.name === "TalkHint Basic" || p.metadata?.plan_type === "basic"
      );
      
      if (basicProduct) {
        // Check if has price
        const prices = await stripe.prices.list({ product: basicProduct.id, active: true });
        console.log("[Bootstrap] TalkHint Basic exists with", prices.data.length, "prices");
        return res.json({ 
          status: "exists", 
          product: basicProduct,
          prices: prices.data 
        });
      }
      
      // Create TalkHint Basic product
      console.log("[Bootstrap] Creating TalkHint Basic product...");
      const product = await stripe.products.create({
        name: "TalkHint Basic",
        description: "AI-powered voice assistant for phone calls",
        metadata: {
          plan_type: "basic",
          features: "1 personal phone number, live calls, training calls, learning/flashcards, notifications"
        }
      });
      
      // Create $15/month price
      const price = await stripe.prices.create({
        product: product.id,
        unit_amount: 1500,
        currency: "usd",
        recurring: { interval: "month" }
      });
      
      console.log("[Bootstrap] Created product:", product.id, "with price:", price.id);
      
      res.json({ 
        status: "created", 
        product,
        price 
      });
    } catch (error: any) {
      console.error("[Bootstrap] Error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Fix subscription - find Stripe customer by email and sync to user
  app.all("/api/stripe/fix-subscription", async (req, res) => {
    try {
      const email = req.query.email as string;
      if (!email) {
        return res.status(400).json({ error: "Email required as query param" });
      }
      
      const { getUncachableStripeClient } = await import("./stripeClient");
      const stripe = await getUncachableStripeClient();
      
      if (!stripe) {
        return res.status(500).json({ error: "Stripe not configured" });
      }
      
      // Find user in DB
      const user = await storage.getUserByEmail(email);
      if (!user) {
        return res.status(404).json({ error: "User not found in database" });
      }
      
      // Search for customer in Stripe by email
      const customers = await stripe.customers.list({ email, limit: 1 });
      if (customers.data.length === 0) {
        return res.status(404).json({ error: "No Stripe customer found for this email" });
      }
      
      const customer = customers.data[0];
      console.log("[Fix] Found Stripe customer:", customer.id);
      
      // Get active subscriptions
      const subscriptions = await stripe.subscriptions.list({ 
        customer: customer.id, 
        status: 'active',
        limit: 1 
      });
      
      let plan = 'free';
      let subscriptionId = null;
      
      if (subscriptions.data.length > 0) {
        plan = 'basic';
        subscriptionId = subscriptions.data[0].id;
        console.log("[Fix] Found active subscription:", subscriptionId);
      }
      
      // Update user
      await storage.updateUser(user.id, {
        stripeCustomerId: customer.id,
        stripeSubscriptionId: subscriptionId,
        plan: plan
      });
      
      console.log("[Fix] Updated user", user.id, "- plan:", plan, "customerId:", customer.id);
      
      res.json({
        status: "fixed",
        userId: user.id,
        stripeCustomerId: customer.id,
        stripeSubscriptionId: subscriptionId,
        plan: plan
      });
    } catch (error: any) {
      console.error("[Fix] Error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/checkout", authMiddleware, async (req, res) => {
    try {
      const { priceId } = req.body;
      if (!priceId) {
        return res.status(400).json({ error: "Price ID required" });
      }
      
      const user = await storage.getUser(req.user!.id);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }
      
      let customerId = user.stripeCustomerId;
      if (!customerId) {
        const customer = await stripeService.createCustomer(user.email, user.id);
        await storage.updateUser(user.id, { stripeCustomerId: customer.id });
        customerId = customer.id;
      }
      
      const host = req.get("host");
      const protocol = req.protocol;
      const session = await stripeService.createCheckoutSession(
        customerId,
        priceId,
        `${protocol}://${host}/app?success=true`,
        `${protocol}://${host}/app?canceled=true`,
        { userId: user.id }
      );
      
      res.json({ url: session.url });
    } catch (error: any) {
      console.error("[Checkout] Error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Get current subscription info
  app.get("/api/subscription", authMiddleware, async (req, res) => {
    try {
      const user = await storage.getUser(req.user!.id);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }
      
      res.json({
        plan: user.plan || "free",
        stripeCustomerId: user.stripeCustomerId || null,
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Billing portal for managing subscription
  app.post("/api/billing-portal", authMiddleware, async (req, res) => {
    try {
      const user = await storage.getUser(req.user!.id);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }
      
      if (!user.stripeCustomerId) {
        return res.status(400).json({ error: "No subscription found" });
      }
      
      const host = req.get("host");
      const protocol = req.protocol;
      const session = await stripeService.createCustomerPortalSession(
        user.stripeCustomerId,
        `${protocol}://${host}/app`
      );
      
      res.json({ url: session.url });
    } catch (error: any) {
      console.error("[BillingPortal] Error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Send DTMF tones into an active Translator call's Guest Twilio Media Stream.
  app.post("/api/translator/dtmf", authMiddleware, (req, res) => {
    const digits = req.body?.digits;
    const rawCallSid = req.body?.callSid;
    const callSid = typeof rawCallSid === "string" && rawCallSid.trim() ? rawCallSid.trim() : undefined;
    const result = sendTranslatorDtmf(req.user!.id, digits, callSid);
    if (!result.ok) {
      const status = result.code === "invalid_digits" ? 400
        : result.code === "call_not_found" ? 404
        : 409;
      return res.status(status).json({ ok: false, code: result.code, error: result.error });
    }
    return res.json({ ok: true, digits: result.digits, framesSent: result.framesSent });
  });

  // Speak a phone/account number digit-by-digit via the owner's cloned voice into an active Translator call.
  app.post("/api/translator/:callId/speak-digits", authMiddleware, (req, res) => {
    const callId = typeof req.params.callId === "string" ? req.params.callId.trim() : "";
    const result = speakTranslatorDigits(req.user!.id, callId, req.body?.digits);
    if (!result.ok) {
      const status = result.code === "invalid_digits" ? 400
        : result.code === "call_not_found" ? 404
        : 409;
      return res.status(status).json({ ok: false, code: result.code, error: result.error });
    }
    return res.json({ ok: true, digits: result.digits, spokenText: result.spokenText, responseId: result.responseId });
  });

  // Toggle live voice passthrough ("Говорю сам") on an active Translator call.
  app.post("/api/translator/:callId/passthrough", authMiddleware, (req, res) => {
    const callId = typeof req.params.callId === "string" ? req.params.callId.trim() : "";
    const result = setTranslatorPassthrough(req.user!.id, callId, req.body?.on);
    if (!result.ok) {
      const status = result.code === "invalid_body" ? 400
        : result.code === "call_not_found" ? 404
        : 409;
      return res.status(status).json({ ok: false, code: result.code, error: result.error });
    }
    return res.json({ ok: true, on: result.on, ...(result.framesForwarded !== undefined ? { framesForwarded: result.framesForwarded } : {}) });
  });

  // Phone numbers endpoints - with graceful degradation
  app.get("/api/numbers", authMiddleware, async (req, res) => {
    try {
      const { isDatabaseAvailable } = await import("./db");
      console.log("[Numbers] Fetching for user:", req.user?.id, "dbAvailable:", isDatabaseAvailable());
      if (!isDatabaseAvailable()) {
        return res.json({ numbers: [], warning: "Database temporarily unavailable" });
      }
      const numbers = await storage.getUserPhoneNumbers(req.user!.id);
      console.log("[Numbers] Found:", numbers.length, "numbers for user", req.user!.id);
      res.json({ numbers });
    } catch (error: any) {
      if (error.message.includes("Database not available")) {
        return res.json({ numbers: [], warning: "Database temporarily unavailable" });
      }
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/numbers/available", authMiddleware, async (req, res) => {
    try {
      const { isDatabaseAvailable } = await import("./db");
      if (!isDatabaseAvailable()) {
        console.log("[Numbers] Database unavailable, returning empty list");
        return res.json({ numbers: [], warning: "Database temporarily unavailable" });
      }
      console.log("[Numbers] Fetching available numbers for user:", req.user?.id);
      const numbers = await storage.getAvailableNumbers();
      console.log("[Numbers] Found:", numbers.length, "available numbers");
      // Don't expose sensitive subaccount tokens to frontend
      const safeNumbers = numbers.map(n => ({
        id: n.id,
        twilioNumber: n.twilioNumber,
        country: n.country,
      }));
      res.json({ numbers: safeNumbers });
    } catch (error: any) {
      console.error("[Numbers] Error fetching available:", error);
      if (error.message.includes("Database not available")) {
        return res.json({ numbers: [], warning: "Database temporarily unavailable" });
      }
      res.status(500).json({ error: error.message });
    }
  });

  // Debug endpoint for database status - always returns 200
  app.get("/api/admin/db-status", async (_req, res) => {
    const { isDatabaseAvailable, pool } = await import("./db");
    
    const dbAvailable = isDatabaseAvailable();
    let numbersCount = 0;
    let usersCount = 0;
    let userNumbersCount = 0;
    let error = null;
    
    if (dbAvailable && pool) {
      try {
        const usersResult = await pool.query('SELECT COUNT(*) FROM users');
        usersCount = parseInt(usersResult.rows[0].count);
        
        const userNumbersResult = await pool.query('SELECT COUNT(*) FROM user_numbers');
        userNumbersCount = parseInt(userNumbersResult.rows[0].count);
        
        const numbersResult = await pool.query('SELECT COUNT(*) FROM available_numbers');
        numbersCount = parseInt(numbersResult.rows[0].count);
      } catch (e: any) {
        error = e.message;
      }
    } else {
      error = "Database not connected";
    }
    
    // In production, prefer PROD_DATABASE_URL over DATABASE_URL
    const isProduction = process.env.NODE_ENV === "production";
    const dbUrlForDisplay = (isProduction && process.env.PROD_DATABASE_URL)
      ? process.env.PROD_DATABASE_URL
      : process.env.DATABASE_URL;
    
    res.json({
      nodeEnv: process.env.NODE_ENV,
      databaseUrlPrefix: dbUrlForDisplay?.substring(0, 50) + "...",
      isDatabaseAvailable: dbAvailable,
      poolExists: !!pool,
      numbersInPool: numbersCount,
      usersCount,
      userNumbersCount,
      error,
    });
  });

  app.post("/api/admin/seed-numbers", async (req, res) => {
    try {
      console.log("[Admin] Force seeding phone numbers...");
      
      const { isDatabaseAvailable } = await import("./db");
      if (!isDatabaseAvailable()) {
        return res.status(503).json({ error: "Database not connected." });
      }
      
      const existing = await storage.getAllAvailableNumbers();
      if (existing.length > 0) {
        return res.json({ message: `Already have ${existing.length} numbers`, seeded: false });
      }
      
      // Seed data should be provided via TWILIO_NUMBER_POOL environment variable
      const poolData = process.env.TWILIO_NUMBER_POOL;
      if (!poolData) {
        return res.status(400).json({ error: "TWILIO_NUMBER_POOL env var not set" });
      }
      
      const numbersToSeed = JSON.parse(poolData);
      for (const num of numbersToSeed) {
        await storage.seedAvailableNumber(num);
      }
      
      console.log("[Admin] Force seeded", numbersToSeed.length, "numbers");
      res.json({ message: `Seeded ${numbersToSeed.length} numbers`, seeded: true });
    } catch (error: any) {
      console.error("[Admin] Seed error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/numbers", authMiddleware, async (req, res) => {
    try {
      const { numberId, name, type } = req.body;
      if (!numberId || !name) {
        return res.status(400).json({ error: "Number ID and name required" });
      }
      
      const purpose=type??"personal";
      if(!["personal","work"].includes(purpose)||typeof numberId!=="string"||typeof name!=="string"||name.length>120)
        return res.status(400).json({error:"Invalid number purpose or name"});
      if(req.get("origin")){
        try{if(new URL(req.get("origin")!).host!==req.get("host"))return res.sendStatus(403);}
        catch{return res.sendStatus(403);}
      }
      const {pool,dbReady}=await import("./db");await dbReady;
      if(!pool)throw new Error("Database unavailable");
      const {assignProfiles}=await import("./callProfiles/assign");
      const result=await assignProfiles(pool,req.user!.id,purpose==="work"?"work":"frames",
        inspectExistingVoiceNumber,{[purpose]:numberId},name);
      const phoneNumber=result.phoneNumbers.find(n=>n.type===purpose);
      res.json({phoneNumber:{...phoneNumber,twilioNumber:phoneNumber?.phoneNumber},reused:result.reused});
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  app.put("/api/numbers/:id", authMiddleware, async (req, res) => {
    try {
      const owned=await storage.getPhoneNumber(req.params.id);
      if(!owned||owned.userId!==req.user!.id)return res.status(404).json({error:"Number not found"});
      const { name, activePromptId } = req.body;
      if(activePromptId){
        const prompts=await storage.getUserPrompts(req.user!.id);
        if(!prompts.some(p=>p.id===activePromptId))return res.status(404).json({error:"Prompt not found"});
      }
      const updated = await storage.updatePhoneNumber(req.params.id, { name, activePromptId });
      if (!updated) {
        return res.status(404).json({ error: "Number not found" });
      }
      res.json({ phoneNumber: updated });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // User prompts endpoints
  app.get("/api/prompts", authMiddleware, async (req, res) => {
    try {
      const prompts = await storage.getUserPrompts(req.user!.id);
      res.json({ prompts });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.get("/api/prompts/number/:numberId", authMiddleware, async (req, res) => {
    try {
      const prompts = await storage.getPromptsForNumber(req.params.numberId);
      res.json({ prompts });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/api/prompts", authMiddleware, async (req, res) => {
    try {
      const { name, content, phoneNumberId } = req.body;
      if (!name || !content) {
        return res.status(400).json({ error: "Name and content required" });
      }
      
      const prompt = await storage.createUserPrompt({
        userId: req.user!.id,
        phoneNumberId: phoneNumberId || null,
        name,
        content,
        isActive: false,
      });
      res.json({ prompt });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put("/api/prompts/:id", authMiddleware, async (req, res) => {
    try {
      const { name, content, isActive } = req.body;
      const updated = await storage.updateUserPrompt(req.params.id, { name, content, isActive });
      if (!updated) {
        return res.status(404).json({ error: "Prompt not found" });
      }
      res.json({ prompt: updated });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.delete("/api/prompts/:id", authMiddleware, async (req, res) => {
    try {
      await storage.deleteUserPrompt(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Prompt templates (public)
  app.get("/api/templates", async (req, res) => {
    try {
      const templates = await storage.getPromptTemplates();
      res.json({ templates });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Training Mode API - with Zod validation
  const trainingStartSchema = z.object({
    goal: z.string().min(1, "Goal is required"),
    conversationLanguage: z.string().optional().default("en"), // GST speaks this (always EN for now)
    hintLanguage: z.enum(["ru", "es"]).optional().default("ru") // User's native language for translations
  });

  const trainingTurnSchema = z.object({
    sessionId: z.string().uuid("Invalid session ID"),
    hon_text: z.string().min(1, "hon_text is required"),
    goal_override: z.string().optional()
  });

  const trainingResetSchema = z.object({
    sessionId: z.string().uuid("Invalid session ID")
  });

  const callModeSchema = z.object({
    callMode: z.enum(["live", "training", "forwarding"])
  });

  app.post("/training/start", authMiddleware, async (req, res) => {
    try {
      const parsed = trainingStartSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.errors[0].message });
      }
      
      const { goal, conversationLanguage, hintLanguage } = parsed.data;
      const result = await startTrainingSession(goal, conversationLanguage, hintLanguage);
      
      res.json(result);
    } catch (error: any) {
      console.error("[Training] Start error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/training/turn", authMiddleware, async (req, res) => {
    try {
      const parsed = trainingTurnSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.errors[0].message });
      }
      
      const { sessionId, hon_text, goal_override } = parsed.data;
      const result = await processTrainingTurn(sessionId, hon_text, goal_override);
      
      if (result.error && result.error === "Session not found") {
        return res.status(404).json({ error: result.error });
      }
      
      res.json(result);
    } catch (error: any) {
      console.error("[Training] Turn error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  app.post("/training/reset", authMiddleware, async (req, res) => {
    try {
      const parsed = trainingResetSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.errors[0].message });
      }
      
      const { sessionId } = parsed.data;
      const success = resetTrainingSession(sessionId);
      res.json({ success });
    } catch (error: any) {
      console.error("[Training] Reset error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // STT for the PREPARE stage (Task #183): accuracy-first OpenAI
  // gpt-4o-transcribe on a complete utterance. Deepgram is NOT used here
  // (provider policy v1) — it stays live-call/training only. Auto language
  // (Russian/English/Spanish/mixed). Honest errors, no silent fallback.
  app.post("/api/prepare/stt", authMiddleware, async (req, res) => {
    try {
      const { audio, mimeType, language } = req.body;
      const { transcriptionLanguage } = await import("./chat/transcriptionLanguage");
      let languageHint: string | undefined;
      try { languageHint = transcriptionLanguage(language); }
      catch { return res.status(400).json({ error: "INVALID_TRANSCRIPTION_LANGUAGE" }); }
      if (!audio) return res.status(400).json({ error: "No audio data provided" });
      const MAX_AUDIO_BYTES = 7 * 1024 * 1024;
      if (typeof audio !== "string" || audio.length > Math.ceil(MAX_AUDIO_BYTES / 3) * 4) {
        return res.status(413).json({ error: "Audio too large (maximum 7 MB)" });
      }
      const audioBuffer = Buffer.from(audio, "base64");
      if (audioBuffer.length > MAX_AUDIO_BYTES) {
        return res.status(413).json({ error: "Audio too large (maximum 7 MB)" });
      }
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) return res.status(500).json({ error: "OpenAI API key not configured" });
      const contentType = typeof mimeType === "string" && mimeType ? mimeType : "audio/webm";
      const ext = contentType.includes("mp4") || contentType.includes("m4a") ? "m4a"
        : contentType.includes("ogg") ? "ogg"
        : contentType.includes("wav") ? "wav" : "webm";

      const form = new FormData();
      form.append("model", "gpt-4o-transcribe");
      if (languageHint) form.append("language", languageHint);
      form.append("file", new Blob([audioBuffer], { type: contentType }), `utterance.${ext}`);

      const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}` },
        body: form,
      });
      if (!response.ok) {
        console.error("[PrepareSTT] OpenAI error status:", response.status);
        return res.status(502).json({ error: `Распознавание речи недоступно (HTTP ${response.status})` });
      }
      const result = await response.json() as any;
      const text = (result.text || "").trim();
      res.json({ text });
    } catch (error: any) {
      console.error("[PrepareSTT] Error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // Extract factual OCR and a concise description from a user-selected image
  // for the PREPARE conversation. The image is sent directly to OpenAI and is
  // never stored or used to initiate a call.
  app.post("/api/prepare/image", authMiddleware, async (req, res) => {
    const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
    try {
      const { image, mimeType } = req.body ?? {};
      if (typeof image !== "string" || !image) {
        return res.status(400).json({ error: "No image data provided" });
      }
      if (mimeType !== "image/jpeg" && mimeType !== "image/png") {
        return res.status(400).json({ error: "Image must be JPEG or PNG" });
      }
      // Check encoded length before decoding so oversized payloads do not
      // trigger an additional large allocation.
      if (image.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
        return res.status(413).json({ error: "Image is too large (maximum 6 MB)" });
      }
      const imageBuffer = Buffer.from(image, "base64");
      if (imageBuffer.length > MAX_IMAGE_BYTES) {
        return res.status(413).json({ error: "Image is too large (maximum 6 MB)" });
      }
      if (imageBuffer.toString("base64") !== image) {
        return res.status(400).json({ error: "Image data must be valid base64" });
      }
      const isPng = imageBuffer.length >= 8 && imageBuffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const isJpeg = imageBuffer.length >= 3 && imageBuffer[0] === 0xff && imageBuffer[1] === 0xd8 && imageBuffer[2] === 0xff;
      if ((mimeType === "image/png" && !isPng) || (mimeType === "image/jpeg" && !isJpeg)) {
        return res.status(400).json({ error: "Image data does not match its JPEG/PNG mime type" });
      }

      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) return res.status(500).json({ error: "OpenAI API key not configured" });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      let response: Response;
      try {
        response = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "gpt-4o",
            messages: [{
              role: "user",
              content: [
                {
                  type: "text",
                  text: "Accurately inspect this user-selected photo or document for a call-preparation assistant. Transcribe all clearly legible text faithfully, preserving names, dates, amounts, and relevant identifiers; briefly describe relevant visible facts if it is a photo. Do not infer or invent missing details. Mark unclear text as illegible/uncertain. Return concise plain text for the assistant to use as context.",
                },
                { type: "image_url", image_url: { url: `data:${mimeType};base64,${image}`, detail: "high" } },
              ],
            }],
            max_tokens: 1200,
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        console.error("[PrepareImage] OpenAI error status:", response.status);
        return res.status(502).json({ error: `Image analysis is unavailable (HTTP ${response.status})` });
      }
      const result = await response.json() as any;
      const text = typeof result.choices?.[0]?.message?.content === "string"
        ? result.choices[0].message.content.trim() : "";
      if (!text) {
        return res.status(502).json({ error: "Image analysis returned no text" });
      }
      return res.json({ text });
    } catch (error: any) {
      console.error("[PrepareImage] Error:", error);
      return res.status(502).json({
        error: error?.name === "AbortError"
          ? "Image analysis timed out. Please try again."
          : "Could not analyze image. Please try again.",
      });
    }
  });

  // Voice-driven Call Simulation setup (tutor page): the user SPEAKS the goal
  // ("как Talk-In"), we turn it into the simulation form fields. Single-shot,
  // stateless — no per-user conversation like PREPARE. Same brain policy:
  // OpenAI gpt-5.6-sol via /v1/responses, honest error, no silent fallback.
  // Per-user limiter: each request invokes the paid Sol model (plus the STT
  // call the client chains before it), so cap the per-minute burn.
  const simPrepareHits = new Map<string, number[]>();
  const SIM_PREPARE_LIMIT = 6; // requests per user per minute
  app.post("/api/tutor/sim-prepare", authMiddleware, async (req, res) => {
    try {
      const uid = req.user?.id || "unknown";
      const now = Date.now();
      const hits = (simPrepareHits.get(uid) || []).filter((t) => now - t < 60_000);
      if (hits.length >= SIM_PREPARE_LIMIT) {
        return res.status(429).json({ error: "Слишком часто — подождите минуту и попробуйте снова" });
      }
      hits.push(now);
      simPrepareHits.set(uid, hits);

      const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
      if (!text) return res.status(400).json({ error: "No text provided" });
      if (text.length > 2000) return res.status(413).json({ error: "Text too long" });
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) return res.status(500).json({ error: "OpenAI API key not configured" });

      const instructions = [
        "You turn a user's spoken description of an upcoming phone call into call-simulation parameters.",
        "The user speaks Russian, English, Spanish, or a mix. The simulation goal and roles must be in ENGLISH (the practice call is in English).",
        "Output STRICT JSON only, no markdown, with exactly these keys:",
        '{"goal":"<the goal of the call, English, one sentence>",',
        '"tutor_role":"<who the OTHER side is, English, short — e.g. clinic receptionist>",',
        '"learner_role":"<the user\'s role, English, short, or "" if just the caller>",',
        '"confirm":"<one short confirmation question IN RUSSIAN restating the goal and who the tutor will play, ending with Верно?>"}',
        "If the utterance has no discernible call goal, output {\"goal\":\"\",\"tutor_role\":\"\",\"learner_role\":\"\",\"confirm\":\"<ask in Russian what call they want to practice>\"}.",
        "Never invent facts the user did not say; infer the counterpart role only when it is obvious from the goal.",
      ].join("\n");

      const resp = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "gpt-5.6-sol",
          instructions,
          input: [{ role: "user", content: text }],
          max_output_tokens: 600,
        }),
      });
      if (!resp.ok) {
        const errorText = await resp.text().catch(() => "");
        console.error("[SimPrepare] OpenAI error:", resp.status, errorText.slice(0, 300));
        return res.status(502).json({ error: `Подготовка симуляции недоступна (HTTP ${resp.status})` });
      }
      const data = await resp.json() as any;
      let out = "";
      for (const item of data.output ?? []) {
        if (item.type === "message") {
          for (const c of item.content ?? []) {
            if (c.type === "output_text" && typeof c.text === "string") out += c.text;
          }
        }
      }
      let parsed: any;
      try {
        parsed = JSON.parse(out.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, ""));
      } catch {
        console.error("[SimPrepare] Unparseable model output:", out.slice(0, 200));
        return res.status(502).json({ error: "Модель вернула нечитаемый ответ — попробуйте ещё раз" });
      }
      res.json({
        goal: typeof parsed.goal === "string" ? parsed.goal.trim() : "",
        tutorRole: typeof parsed.tutor_role === "string" ? parsed.tutor_role.trim() : "",
        learnerRole: typeof parsed.learner_role === "string" ? parsed.learner_role.trim() : "",
        confirm: typeof parsed.confirm === "string" ? parsed.confirm.trim() : "",
      });
    } catch (error: any) {
      console.error("[SimPrepare] Error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // STT endpoint for training mode - accepts audio and returns transcribed text
  app.post("/training/stt", authMiddleware, async (req, res) => {
    try {
      const { audio, mimeType } = req.body;
      
      if (!audio) {
        return res.status(400).json({ error: "No audio data provided" });
      }
      
      const DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY;
      if (!DEEPGRAM_API_KEY) {
        return res.status(500).json({ error: "Deepgram API key not configured" });
      }
      
      // Decode base64 audio
      const audioBuffer = Buffer.from(audio, "base64");
      
      // Determine content type
      const contentType = mimeType || "audio/webm";
      
      // Call Deepgram prerecorded API — nova-3 is Deepgram's fastest model for English
      const response = await fetch("https://api.deepgram.com/v1/listen?model=nova-3&language=en&punctuate=true", {
        method: "POST",
        headers: {
          "Authorization": `Token ${DEEPGRAM_API_KEY}`,
          "Content-Type": contentType
        },
        body: audioBuffer
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        console.error("[STT] Deepgram error:", response.status, errorText);
        return res.status(500).json({ error: "Transcription failed" });
      }
      
      const result = await response.json();
      const transcript = result.results?.channels?.[0]?.alternatives?.[0]?.transcript || "";
      
      console.log("[STT] Transcribed:", transcript.substring(0, 50) + (transcript.length > 50 ? "..." : ""));
      
      res.json({ text: transcript });
    } catch (error: any) {
      console.error("[STT] Error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // TTS endpoint for training mode - generates audio from text via ElevenLabs
  app.post("/training/tts", authMiddleware, async (req, res) => {
    try {
      const { text, voiceType } = req.body;
      
      if (!text || typeof text !== "string") {
        return res.status(400).json({ error: "No text provided" });
      }
      
      if (text.length > 500) {
        return res.status(400).json({ error: "Text too long (max 500 chars)" });
      }
      
      const voice = voiceType === "hint" ? "hint" : "gst";
      const audioBuffer = await generateTTS(text, voice as "gst" | "hint");
      
      if (!audioBuffer) {
        return res.status(500).json({ error: "TTS generation failed" });
      }
      
      // Return audio as base64
      const audioBase64 = audioBuffer.toString("base64");
      res.json({ 
        audio: audioBase64,
        mimeType: "audio/mpeg"
      });
    } catch (error: any) {
      console.error("[TTS] Error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  // User call mode setting
  app.post("/api/user/call-mode", authMiddleware, async (req, res) => {
    try {
      const user = (req as any).user;
      const parsed = callModeSchema.safeParse(req.body);
      
      if (!parsed.success) {
        return res.status(400).json({ error: "callMode must be 'live', 'training', or 'forwarding'" });
      }
      
      await db.update(users)
        .set({ callMode: parsed.data.callMode })
        .where(eq(users.id, user.id));
      
      res.json({ success: true, callMode: parsed.data.callMode });
    } catch (error: any) {
      console.error("[User] Call mode update error:", error);
      res.status(500).json({ error: error.message });
    }
  });

  return httpServer;
}
