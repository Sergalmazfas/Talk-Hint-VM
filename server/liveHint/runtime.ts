import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { pool } from "../db";
import { storage } from "../storage";
import { isChatVoiceOwner } from "../chat/voiceAccess";
import { deviceTiming, eagerDeviceTiming, liveHintDev, liveHintVerified, LIVEHINT_MODEL, TURN_HOLD, providerSchema, type HintProvider } from "./policy";
import { LiveHintStore } from "./store";
import { LiveHintSession } from "./session";
import { computeHintUsage, type OwnerTurn } from "../hintUsage";
import { SharedHintSession } from "../hintEager/controller";
import { eagerAllowed, eagerStart, EAGER_HOLD, production } from "../hintEager/policy";
import { refinementBudget } from "../hintEager/budget";
import { hintUsageSnapshots } from "../hintEager/usage";
import { MonthlyVoiceBudget } from "../chat/voiceMonthly";

const pending = new Map<string, { provider: HintProvider; requestId: string; expires: number; contractVersion?: number }>();
const active = new Map<string, { owner: string; provider: HintProvider; session?: LiveHintSession | SharedHintSession }>();
const repository = () => new LiveHintStore();
async function preference(owner: string): Promise<HintProvider> {
  if (!production()) return repository().preference(owner);
  const row = (await pool!.query(`SELECT metadata->>'hintPreferredProvider' AS provider FROM calls
    WHERE user_id=$1 AND metadata->>'hintPreferredProvider' IN ('deepHint','liveHint')
    ORDER BY started_at DESC,id DESC LIMIT 1`, [owner])).rows[0];
  return providerSchema.catch("deepHint").parse(row?.provider);
}
async function savePreference(owner: string, provider: HintProvider) {
  if (!production()) return repository().set(owner, provider);
  const result = await pool!.query(`UPDATE calls SET metadata=jsonb_set(COALESCE(metadata,'{}'::jsonb),
    '{hintPreferredProvider}',to_jsonb($2::text)) WHERE id=(SELECT id FROM calls WHERE user_id=$1
    ORDER BY started_at DESC,id DESC LIMIT 1) AND user_id=$1 RETURNING id`, [owner, provider]);
  if (!result.rowCount) throw Error("HINT_PREFERENCE_HISTORY_UNAVAILABLE");
  return provider;
}

export async function startHintProvider(owner: string, callSid: string, context: () => string,
  emit: (frame: Record<string, unknown>) => void, translateEnabled = () => true,
  enabled = () => true): Promise<LiveHintSession | SharedHintSession | undefined> {
  if (!liveHintDev() && !eagerAllowed("deepHint")) {
    if (pending.get(owner)?.contractVersion === 2) {
      pending.delete(owner); throw Object.assign(Error("HINT_EAGER_DISABLED"), { hintSelected: true });
    }
    return;
  }
  const user = await storage.getUser(owner);
  if (!isChatVoiceOwner(user?.email)) return;
  const p = pending.get(owner); pending.delete(owner);
  // Stored preference is only UI state. A legacy phone without the explicit
  // per-start selection must NEVER activate a new paid fork accidentally.
  const provider = p && p.expires > Date.now() ? p.provider : "deepHint";
  const shared = p?.contractVersion === 2 && p.expires > Date.now();
  if (shared && !eagerAllowed(provider)) throw Object.assign(Error("HINT_EAGER_DISABLED"), { hintSelected: true });
  if (!shared && provider === "liveHint" && !liveHintVerified()) throw Error("LIVEHINT_VALIDATION_FAILED");
  const existing = active.get(callSid);
  if (existing) throw Error("HINT_PROVIDER_ALREADY_BOUND");
  const store = repository();
  let session: LiveHintSession | SharedHintSession | undefined;
  if (shared) {
    try {
    const test = refinementBudget();
    if (production()) {
      if (!pool) throw Error("HINT_PROVIDER_STORAGE_UNAVAILABLE");
      await new MonthlyVoiceBudget(pool).assertStart(owner, pool);
    }
    session = new SharedHintSession(callSid, provider, {
      context, emit, translateEnabled, enabled,
      reserve: async id => {
        if (!production()) await test.reserve(id, provider, EAGER_HOLD);
        // Production has no financial reservation. Only wire observations and
        // provider receipts are booked, never the Dev safety envelope.
      },
      progress: async (id, charge) => {
        if (production()) await new MonthlyVoiceBudget(pool!).recordHintCharge(owner, callSid, id, charge);
      },
      settle: async (id, charge) => {
        if (production()) {
          await new MonthlyVoiceBudget(pool!).recordHintCharge(owner, callSid, id, charge)
            .catch(() => console.warn("[HintEager] monthly final receipt pending"));
        } else await test.settle(id, charge);
      },
    });
    } catch (error: any) { throw Object.assign(error, { hintSelected: true }); }
  } else session = provider === "liveHint" ? new LiveHintSession(callSid, {
    context, emit, hold: id => store.hold(id), receipt: (id, usage, reason) => store.receipt(id, usage, reason),
  }) : undefined;
  active.set(callSid, { owner, provider, session });
  await storage.mergeCallMetadataByCallSid(callSid, {
    hintProvider: provider, liveHintModel: provider === "liveHint" ? LIVEHINT_MODEL : null,
    ...(shared ? { hintContractVersion: 2, hintPipeline: "flux-eager-shared" } : {}),
    hintDeviceTiming: { basis: "same_phone_monotonic_only", measurements: [], complete: false },
  });
  return session;
}
export function stopHintProvider(callSid: string, ownerTurns: OwnerTurn[] = []) {
  const bound = active.get(callSid);
  bound?.session?.stop();
  if (bound) {
    const persist = async () => {
    // Capture independent source/usage evidence, never overwrite DeepHint latency.
    const events = bound.session?.events.slice() ?? [];
    const hints = bound.session instanceof SharedHintSession ? hintUsageSnapshots(events) : events.filter(e => e.stage === "card_sent").map(e => ({
      utteranceId: e.utteranceId as number, text: e.text as string, sentAt: e.at as number, outcome: "sent" as const,
    }));
    if (production() && bound.session instanceof SharedHintSession && pool) {
      const budget = new MonthlyVoiceBudget(pool);
      const started = events.filter(e => e.stage === "request_started");
      for (const request of started) {
        const receipt = events.find(e => e.stage === "request_settled" && e.attemptId === request.attemptId)
          ?? events.filter(e => e.stage === "request_estimate" && e.attemptId === request.attemptId).at(-1);
        await budget.recordHintCharge(bound.owner, callSid, request.attemptId, receipt ?? {
          microUsd: EAGER_HOLD, estimated: true, model: bound.provider === "deepHint" ? "gpt-5.6-terra" : LIVEHINT_MODEL,
          cancelled: true,
          basis: "unmeasurable_full_hold", evidenceRank: 0,
        }).catch(() => console.warn("[HintEager] final monthly reconciliation pending"));
      }
      void budget.notify(bound.owner).catch(() => console.warn("[HintEager] monthly warning unavailable"));
    }
    void storage.mergeCallMetadataByCallSid(callSid, {
      hintProvider: bound.provider, liveHint: { events, phoneLatencyMs: null,
        basis: bound.session instanceof SharedHintSession ? "flux_shared_not_phone_clock" : "server_energy_endpoint_estimate_not_phone_clock",
        usage: production() ? "voiceMonthly" : "see_dev_series_ledger",
        hintUsage: computeHintUsage(hints, ownerTurns),
        ...(bound.session instanceof SharedHintSession ? { hintSnapshots: hints,
          usageBasis: "one_card_per_hintId_text_overlap_NOT_proof_of_phone_display" } : {}),
        usedBasis: "speech_similarity_not_proof_read_or_use" },
    }).catch(() => {});
    };
    if (bound.session instanceof SharedHintSession) void bound.session.drain().then(persist).catch(() => {});
    else void persist();
    active.delete(callSid);
  }
}
export function recordLiveHintAck(owner: string | undefined, callSid: unknown, utteranceId: unknown) {
  if (!owner || typeof callSid !== "string") return;
  const b = active.get(callSid), events = b?.session?.events;
  if (b?.owner !== owner || !events) return;
  const card = events.find(e => e.stage === "card_sent" && e.utteranceId === utteranceId);
  if (card && card.ackedAt === undefined) card.ackedAt = Date.now();
}
/** Validate the call binding before accepting phone-monotonic measurements for EITHER provider. */
export async function recordHintDeviceTiming(owner: string | undefined, raw: unknown): Promise<boolean> {
  const parsed = z.union([deviceTiming, eagerDeviceTiming]).safeParse(raw);
  if (!owner || !parsed.success) return false;
  const x = parsed.data, binding = active.get(x.callSid);
  if (!binding || binding.owner !== owner || binding.provider !== x.provider) return false;
  if ("contractVersion" in x) {
    if (!(binding.session instanceof SharedHintSession)) return false;
    if (!binding.session.events.some(e => e.stage === "card_sent" && e.attemptId === x.hintId &&
      e.epoch === x.epoch && e.utteranceId === x.utteranceId && e.hintRevision === x.hintRevision)) return false;
  }
  if (!pool) return false;
  // Bound append; stale/duplicate payloads cannot inflate coverage.
  const r = await pool.query(`UPDATE calls SET metadata=jsonb_set(metadata,'{hintDeviceTiming,measurements}',
    coalesce(metadata#>'{hintDeviceTiming,measurements}','[]'::jsonb)||$3::jsonb)
    WHERE user_id=$1 AND call_sid=$2
    AND jsonb_array_length(coalesce(metadata#>'{hintDeviceTiming,measurements}','[]'::jsonb))<200
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(metadata#>'{hintDeviceTiming,measurements}','[]'::jsonb)) e
      WHERE COALESCE(e->>'hintId',e->>'utteranceId')=$4 AND COALESCE(e->>'visiblePhase','legacy')=$5) RETURNING id`,
    [owner, x.callSid, JSON.stringify([{ ...x, latencyMs: x.cardVisibleMonoMs - x.speechEndMonoMs,
      basis: "phone_monotonic_client_claim_not_reading_proof" }]),
      "hintId" in x ? x.hintId : String(x.utteranceId), "visiblePhase" in x ? x.visiblePhase : "legacy"]);
  return !!r.rowCount;
}

export function registerLiveHintRoutes(app: Express, auth: RequestHandler) {
  const access: RequestHandler = (req, res, next) => {
    if (!liveHintDev() && !eagerAllowed("deepHint")) { res.status(404).json({ error: "LIVEHINT_DEV_ONLY" }); return; }
    if (!isChatVoiceOwner((req.user as any)?.email)) { res.status(403).json({ error: "OWNER_ONLY" }); return; }
    next();
  };
  app.get("/api/settings/hint-provider", auth, access, async (req, res) => {
    try {
      if (req.query.contractVersion === "2") {
        const available = eagerAllowed("liveHint"), env = production() ? "production" : "development";
        const budget = production() ? await new MonthlyVoiceBudget(pool!).status((req.user as any).id)
          : await refinementBudget().read();
        const funded = production() ? !(budget as any).blocked : (budget as any).limit - (budget as any).occupied >= EAGER_HOLD;
        res.json({ provider: await preference((req.user as any).id), providers: ["deepHint", "liveHint"],
          labels: { deepHint: "DeepHint", liveHint: "RealHint" }, contractVersion: 2, environment: env,
          ownerPilot: production(), sharedHintAvailable: eagerAllowed("deepHint") && funded,
          liveHintAvailable: available && funded, requiresHintRevisions: true,
          budgetScope: production() ? "voiceMonthly" : "hint-eager-dev-15" }); return;
      }
      // Production never exposes a new transport/streaming protocol to018.
      if (production()) { res.status(404).json({ error: "LIVEHINT_DEV_ONLY" }); return; }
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
    const p = z.object({ provider: providerSchema, contractVersion: z.literal(2).optional() }).strict().safeParse(req.body);
    if (!p.success) { res.status(400).json({ error: "INVALID_HINT_PROVIDER" }); return; }
    if (p.data.provider === "liveHint" && !(p.data.contractVersion === 2 ? eagerAllowed("liveHint") : liveHintVerified())) {
      res.status(503).json({ error: "LIVEHINT_VALIDATION_FAILED" }); return;
    }
    try { res.json({ provider: await savePreference((req.user as any).id, p.data.provider) }); }
    catch { res.status(503).json({ error: "HINT_PROVIDER_STORAGE_UNAVAILABLE" }); }
  });
  app.post("/api/settings/hint-provider/start", auth, access, async (req, res) => {
    if (req.body?.contractVersion === 2) {
      const p = eagerStart.safeParse(req.body);
      if (!p.success) { res.status(400).json({ error: "INVALID_HINT_PROVIDER" }); return; }
      if (!eagerAllowed(p.data.provider)) { res.status(503).json({ error: "HINT_EAGER_DISABLED" }); return; }
      try {
        if (production()) await new MonthlyVoiceBudget(pool!).assertStart((req.user as any).id, pool!);
        else { const b = await refinementBudget().read();
          if (b.limit - b.occupied < EAGER_HOLD) { res.status(503).json({ error: "HINT_TEST_BUDGET_BLOCKED" }); return; } }
        const owner = (req.user as any).id, old = pending.get(owner);
        if (old && old.expires > Date.now() && (old.requestId !== p.data.clientRequestId ||
          old.provider !== p.data.provider || old.contractVersion !== 2)) {
          res.status(409).json({ error: "HINT_PROVIDER_START_PENDING" }); return;
        }
        pending.set(owner, { provider: p.data.provider, requestId: p.data.clientRequestId,
          expires: Date.now() + 60_000, contractVersion: 2 });
        res.json({ provider: p.data.provider, environment: production() ? "production" : "development",
          ownerPilot: production(), contractVersion: 2, expiresInSeconds: 60 }); return;
      } catch (error: any) {
        res.status(error?.code === "VOICE_MONTHLY_LIMIT_REACHED" ? 429 : 503)
          .json({ error: error?.code === "VOICE_MONTHLY_LIMIT_REACHED" ? error.code : "HINT_PROVIDER_STORAGE_UNAVAILABLE" }); return;
      }
    }
    if (production()) { res.status(404).json({ error: "HINT_CONTRACT_REQUIRED" }); return; }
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
