import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { pool } from "../db";
import { storage } from "../storage";
import { isChatVoiceOwner } from "../chat/voiceAccess";
import { deviceTiming, liveHintDev, liveHintVerified, LIVEHINT_MODEL, TURN_HOLD, providerSchema, type HintProvider } from "./policy";
import { LiveHintStore } from "./store";
import { LiveHintSession } from "./session";
import { computeHintUsage, type OwnerTurn } from "../hintUsage";

const pending = new Map<string, { provider: HintProvider; requestId: string; expires: number }>();
const active = new Map<string, { owner: string; provider: HintProvider; session?: LiveHintSession }>();
const repository = () => new LiveHintStore();

export async function startHintProvider(owner: string, callSid: string, context: () => string,
  emit: (frame: Record<string, unknown>) => void): Promise<LiveHintSession | undefined> {
  if (!liveHintDev()) return;
  const user = await storage.getUser(owner);
  if (!isChatVoiceOwner(user?.email)) return;
  const p = pending.get(owner); pending.delete(owner);
  // Stored preference is only UI state. A legacy phone without the explicit
  // per-start selection must NEVER activate a new paid fork accidentally.
  const provider = p && p.expires > Date.now() ? p.provider : "deepHint";
  if (provider === "liveHint" && !liveHintVerified()) throw Error("LIVEHINT_VALIDATION_FAILED");
  const existing = active.get(callSid);
  if (existing) throw Error("HINT_PROVIDER_ALREADY_BOUND");
  const store = repository();
  const session = provider === "liveHint" ? new LiveHintSession(callSid, {
    context, emit, hold: id => store.hold(id), receipt: (id, usage, reason) => store.receipt(id, usage, reason),
  }) : undefined;
  active.set(callSid, { owner, provider, session });
  await storage.mergeCallMetadataByCallSid(callSid, {
    hintProvider: provider, liveHintModel: provider === "liveHint" ? LIVEHINT_MODEL : null,
    hintDeviceTiming: { basis: "same_phone_monotonic_only", measurements: [], complete: false },
  });
  return session;
}
export function stopHintProvider(callSid: string, ownerTurns: OwnerTurn[] = []) {
  const bound = active.get(callSid);
  bound?.session?.stop();
  if (bound) {
    // Capture independent source/usage evidence, never overwrite DeepHint latency.
    const events = bound.session?.events.slice() ?? [];
    const hints = events.filter(e => e.stage === "card_sent").map(e => ({
      utteranceId: e.utteranceId as number, text: e.text as string, sentAt: e.at as number, outcome: "sent" as const,
    }));
    void storage.mergeCallMetadataByCallSid(callSid, {
      hintProvider: bound.provider, liveHint: { events, phoneLatencyMs: null,
        basis: "server_energy_endpoint_estimate_not_phone_clock", usage: "see_dev_series_ledger",
        hintUsage: computeHintUsage(hints, ownerTurns),
        usedBasis: "speech_similarity_not_proof_read_or_use" },
    }).catch(() => {});
    active.delete(callSid);
  }
}
export function recordLiveHintAck(owner: string | undefined, callSid: unknown, utteranceId: unknown) {
  if (!owner || typeof callSid !== "string" || !liveHintDev()) return;
  const b = active.get(callSid), events = b?.session?.events;
  if (b?.owner !== owner || !events) return;
  const card = events.find(e => e.stage === "card_sent" && e.utteranceId === utteranceId);
  if (card && card.ackedAt === undefined) card.ackedAt = Date.now();
}
/** Validate the call binding before accepting phone-monotonic measurements for EITHER provider. */
export async function recordHintDeviceTiming(owner: string | undefined, raw: unknown): Promise<boolean> {
  const parsed = deviceTiming.safeParse(raw);
  if (!owner || !parsed.success || !liveHintDev()) return false;
  const x = parsed.data, binding = active.get(x.callSid);
  if (!binding || binding.owner !== owner || binding.provider !== x.provider) return false;
  if (!pool) return false;
  // Bound append; stale/duplicate payloads cannot inflate coverage.
  const r = await pool.query(`UPDATE calls SET metadata=jsonb_set(metadata,'{hintDeviceTiming,measurements}',
    coalesce(metadata#>'{hintDeviceTiming,measurements}','[]'::jsonb)||$3::jsonb)
    WHERE user_id=$1 AND call_sid=$2
    AND jsonb_array_length(coalesce(metadata#>'{hintDeviceTiming,measurements}','[]'::jsonb))<200
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(metadata#>'{hintDeviceTiming,measurements}','[]'::jsonb)) e
      WHERE e->>'utteranceId'=$4) RETURNING id`,
    [owner, x.callSid, JSON.stringify([{ ...x, latencyMs: x.cardVisibleMonoMs - x.speechEndMonoMs,
      basis: "phone_monotonic_client_claim_not_reading_proof" }]), String(x.utteranceId)]);
  return !!r.rowCount;
}

export function registerLiveHintRoutes(app: Express, auth: RequestHandler) {
  const access: RequestHandler = (req, res, next) => {
    if (!liveHintDev()) { res.status(404).json({ error: "LIVEHINT_DEV_ONLY" }); return; }
    if (!isChatVoiceOwner((req.user as any)?.email)) { res.status(403).json({ error: "OWNER_ONLY" }); return; }
    next();
  };
  app.get("/api/settings/hint-provider", auth, access, async (req, res) => {
    try {
      const budget = await repository().status();
      const verified = liveHintVerified(), funded = budget.remainingMicroUsd >= TURN_HOLD;
      res.json({ provider: await repository().preference((req.user as any).id),
      providers: ["deepHint", "liveHint"], environment: "development", contractVersion: 1,
      liveHintAvailable: verified && funded, liveHintVerified: verified, model: LIVEHINT_MODEL,
      unavailableReason: !verified ? "LIVEHINT_VALIDATION_FAILED" : !funded ? "LIVEHINT_TEST_BUDGET_BLOCKED" : null,
      testBudgetRemainingUsd: budget.remainingMicroUsd / 1e6,
      phoneTiming: "requires_ios_018", seriesLimitUsd: 20 }); }
    catch { res.status(503).json({ error: "HINT_PROVIDER_STORAGE_UNAVAILABLE" }); }
  });
  app.post("/api/settings/hint-provider", auth, access, async (req, res) => {
    const p = z.object({ provider: providerSchema }).strict().safeParse(req.body);
    if (!p.success) { res.status(400).json({ error: "INVALID_HINT_PROVIDER" }); return; }
    if (p.data.provider === "liveHint" && !liveHintVerified()) {
      res.status(503).json({ error: "LIVEHINT_VALIDATION_FAILED" }); return;
    }
    try { res.json({ provider: await repository().set((req.user as any).id, p.data.provider) }); }
    catch { res.status(503).json({ error: "HINT_PROVIDER_STORAGE_UNAVAILABLE" }); }
  });
  app.post("/api/settings/hint-provider/start", auth, access, async (req, res) => {
    const p = z.object({ provider: providerSchema, clientRequestId: z.string().uuid() }).strict().safeParse(req.body);
    if (!p.success) { res.status(400).json({ error: "INVALID_HINT_PROVIDER" }); return; }
    if (p.data.provider === "liveHint" && !liveHintVerified()) {
      res.status(503).json({ error: "LIVEHINT_VALIDATION_FAILED" }); return;
    }
    if (p.data.provider === "liveHint") {
      try {
        if ((await repository().status()).remainingMicroUsd < TURN_HOLD) {
          res.status(503).json({ error: "LIVEHINT_TEST_BUDGET_BLOCKED" }); return;
        }
      } catch { res.status(503).json({ error: "HINT_PROVIDER_STORAGE_UNAVAILABLE" }); return; }
    }
    const owner = (req.user as any).id;
    const old = pending.get(owner);
    if (old && old.expires > Date.now()) {
      if (old.requestId !== p.data.clientRequestId || old.provider !== p.data.provider) {
        res.status(409).json({ error: "HINT_PROVIDER_START_PENDING" }); return;
      }
    } else pending.set(owner, { ...p.data, requestId: p.data.clientRequestId, expires: Date.now() + 60_000 });
    res.json({ ...p.data, expiresInSeconds: 60, environment: "development" });
  });
}
