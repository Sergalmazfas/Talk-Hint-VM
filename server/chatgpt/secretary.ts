import { and, desc, eq } from "drizzle-orm";
import { phoneNumbers, pendingCalls, secretaryTasks } from "@shared/schema";
import { db } from "../db";
import { storage } from "../storage";
import { getClone, getCartesiaClone } from "../voiceLab/store";
import { requireReadyTranslatorClone } from "../translation/cloneSpeech";
import { requireSecretaryAudioModel,selectedSecretaryVoiceProvider } from "../secretary/voice";
import {
  createLiveSecretaryTask, getLiveSecretaryTaskByClientRequest,
  getSecretaryTaskById, listSecretaryTasks, attachSecretaryCall,
  markSecretaryPreDialFailed, toSecretaryTaskReport,
  type SecretaryWorkerDependencies,
} from "../secretary/tasks";
import { SecretaryPreDialError } from "../secretary/dialErrors";
import { publishSecretaryFeedEvent } from "../secretary/feed";
import { fail, type Claims } from "./security";
import { savedTaskEvents } from "./savedEvents";
import { prepareDefaultCall, confirmedOutgoingContext, contextHash } from "../secretary/personalities/defaults";
import { assertOutgoingRetryLine } from "../secretary/personalities/outgoing";
import { preparationAssessment } from "../callPlans/assessment";
import { callLabJobs } from "@shared/schema";

/** Reuses the same durable lease/dialer/streams/reporting as native Secretary. */
export function secretaryBackend(dial: SecretaryWorkerDependencies["dial"]) {
  const started = (task: Parameters<typeof toSecretaryTaskReport>[0], reused: boolean) => ({
    // Starting/recovering must not bypass the separate transcript permission.
    task: { id: task.id, status: task.status, clientRequestId: task.clientRequestId,
      callCreated: Boolean(task.callId && task.callSid),
      phoneNumber: task.phoneNumber, createdAt: task.createdAt, updatedAt: task.updatedAt },
    reused,
  });
  return {
    async isCallPlanOwner(userId: string) {
      // Existing verified owner binding; a generic integration token is not enough.
      // This does not enable the lab, change its owner or broaden the admin allowlist.
      const { labConfiguration } = await import("../callLab/service");
      return labConfiguration().owner === userId;
    },
    async saveHintPlan(userId: string, requestId: string, plan: unknown) {
      const { callPlans } = await import("../callPlans/runtime");
      const origin = (plan as any)?.intakeOrigin;
      return (await callPlans()).save(userId, requestId, { ...(plan as object),
        intakeOrigin: ["gpt_prompt", "gpt_plain"].includes(origin) ? origin : "gpt_unknown" });
    },
    async prepare(userId: string, input: NonNullable<Claims["call"]>) {
      return prepareDefaultCall(userId, input);
    },
    async history(userId: string) {
      const rows = await storage.getUserCalls(userId);
      const reports = (await listSecretaryTasks(userId)).filter(task => task.userId === userId && task.callId);
      const byCall = new Map(reports.map(task => [task.callId, task]));
      return rows.slice(0, 50).map(({ id, direction, fromNumber, toNumber, status, startedAt, endedAt }) => ({
        id, direction, fromNumber, toNumber, status, startedAt, endedAt,
        summary: byCall.get(id)?.summary ?? null, secretaryTaskId: byCall.get(id)?.id ?? null,
      }));
    },
    async call(userId: string, id: string, transcript: boolean) {
      const call = await storage.getCall(id);
      if (!call || call.userId !== userId) return fail(404, "Call not found");
      const taskId = (call.metadata as { secretaryTaskId?: unknown } | null)?.secretaryTaskId;
      const task = typeof taskId === "string" ? await getSecretaryTaskById(taskId) : undefined;
      const report = task?.userId === userId && task.callId === call.id ? task : undefined;
      let preparation;
      if (transcript && ["completed", "failed", "busy", "no-answer", "canceled"].includes(call.status)) {
        preparation = preparationAssessment((call.metadata as any)?.callPlan, call.transcript);
        if ((call.metadata as any)?.callPlan && preparation.status !== "no_valid_plan") {
          try {
            const [lab] = await db.select({ report: callLabJobs.report }).from(callLabJobs).where(and(
              eq(callLabJobs.ownerId, userId), eq(callLabJobs.callSid, call.callSid),
              eq(callLabJobs.environment, process.env.NODE_ENV === "production" ? "production" : "development"),
            )).orderBy(desc(callLabJobs.updatedAt)).limit(1);
            const saved = (lab?.report as any)?.preparation;
            if (saved?.planHash === (call.metadata as any).callPlan.hash) preparation = saved;
          } catch { /* No paid work or fallback transcript access: local evidence explicitly remains not_measured. */ }
        }
      }
      return { id: call.id, direction: call.direction, fromNumber: call.fromNumber, toNumber: call.toNumber,
        status: call.status, startedAt: call.startedAt, endedAt: call.endedAt,
        summary: report?.summary ?? null, secretaryTaskId: report?.id ?? null,
        ...(transcript ? { transcript: call.transcript,
          ...(preparation ? { preparation } : {}) } : {}) };
    },
    async tasks(userId: string) {
      return (await listSecretaryTasks(userId)).slice(0, 50).map(task => {
        const { id, clientRequestId, status, outcome, summary, phoneNumber, createdAt, updatedAt } = toSecretaryTaskReport(task);
        return { id, clientRequestId, status, outcome, summary, phoneNumber, createdAt, updatedAt };
      });
    },
    async taskByClientRequest(userId: string, clientRequestId: string) {
      const [task] = await db.select({ id: secretaryTasks.id }).from(secretaryTasks).where(and(
        eq(secretaryTasks.userId, userId), eq(secretaryTasks.clientRequestId, clientRequestId),
      )).limit(1);
      return task;
    },
    async task(userId: string, id: string, transcript: boolean) {
      const task = await getSecretaryTaskById(id);
      if (!task || task.userId !== userId) return fail(404, "Task not found");
      const report = toSecretaryTaskReport(task);
      const { transcript: text, transcriptTurns, ...rest } = report;
      let preparation;
      if (transcript && task.callId && ["completed", "failed", "canceled", "cancelled"].includes(task.status)) {
        const call = await storage.getCall(task.callId);
        if (call?.userId === userId) preparation = preparationAssessment((call.metadata as any)?.callPlan, text);
      }
      return { ...rest, callCreated: Boolean(task.callId && task.callSid),
        events: savedTaskEvents(task), eventCoverage: "saved_checkpoints",
        ...(transcript ? { transcript: text, transcriptTurns, ...(preparation ? { preparation } : {}) } : {}) };
    },
    async incoming(userId: string) {
      const rows = await db.select().from(pendingCalls).where(and(eq(pendingCalls.userId, userId),
        eq(pendingCalls.status, "ringing"))).orderBy(desc(pendingCalls.createdAt)).limit(10);
      return { calls: rows.map(({ id, callSid, fromNumber, createdAt }) => ({ id, callSid, fromNumber, createdAt })),
        handling: "native_talkhint", aiAnswerEnabled: false };
    },
    async start(userId: string, input: NonNullable<Claims["call"]>) {
      const old = await getLiveSecretaryTaskByClientRequest(userId, input.clientRequestId, input.phoneNumber, input.instruction);
      if (old) {
        assertOutgoingRetryLine(old.outgoingContext, input.secretaryNumberId);
        if (input.outgoingContextHash && contextHash(old.outgoingContext) !== input.outgoingContextHash)
          return fail(409, "This request ID belongs to a different outgoing setup");
        return started(old, true);
      }
      const [number] = await db.select({ id: phoneNumbers.id }).from(phoneNumbers).where(eq(phoneNumbers.userId, userId)).limit(1);
      if (!number) return fail(409, "Assign a TalkHint number first");
      selectedSecretaryVoiceProvider(input.voiceProvider);
      const outgoingContext = await confirmedOutgoingContext(userId, input);
      if (input.voiceProvider === "openai") await requireSecretaryAudioModel();
      else if (input.voiceProvider === "retell") {
        const { requireRetellPhone } = await import("../secretary/retellPhone");
        const { secretaryCallbackOrigin } = await import("../secretary/dialer");
        await requireRetellPhone(secretaryCallbackOrigin());
      }
      else {
        const clone = await (input.voiceProvider === "cartesia" ? getCartesiaClone(userId) : getClone(userId));
        requireReadyTranslatorClone(input.voiceProvider, clone,
          input.voiceProvider === "cartesia" ? process.env.CARTESIA_API_KEY : process.env.ELEVENLABS_API_KEY);
      }
      if (!process.env.OPENAI_API_KEY) return fail(503, "Secretary is not configured");
      const result = await createLiveSecretaryTask(userId, { ...input,
        outgoingContext: { ...outgoingContext, intakeOrigin: (input as any).intakeOrigin ?? "gpt_unknown" } });
      if (result.created) {
        // Return the durable task immediately. Exactly one winning lease may
        // dial. A restart/ambiguous provider response never schedules a retry.
        void (async () => {
          try {
            const call = await dial(result.task);
            if (!/^CA[a-fA-F0-9]{32}$/.test(call?.sid ?? "")) throw new Error("Invalid CallSid");
            const task = await attachSecretaryCall(result.task.id, call.sid, call.callId);
            if (!task) throw new Error("Call could not be attached");
            publishSecretaryFeedEvent(task.id, { type: "status", status: task.status });
          } catch (error) {
            if (error instanceof SecretaryPreDialError) await markSecretaryPreDialFailed(result.task.id);
            // Otherwise leave the durable starting lease for reconciliation.
            // No exception details, numbers or credentials in logs/tool output.
          }
        })().catch(() => { /* Durable task remains recoverable by its ID. */ });
      }
      return started(result.task, !result.created);
    },
  };
}
export type SecretaryBackend = Omit<ReturnType<typeof secretaryBackend>, "taskByClientRequest" | "saveHintPlan" | "isCallPlanOwner"> &
  Partial<Pick<ReturnType<typeof secretaryBackend>, "taskByClientRequest" | "saveHintPlan" | "isCallPlanOwner">>;
