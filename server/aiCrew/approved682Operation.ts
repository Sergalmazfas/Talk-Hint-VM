import express, { type Express, type RequestHandler } from "express";
import { z } from "zod";
import type { StateStore } from "./store";
import { log, type CrewState } from "./domain";
import { configureDeploymentCycle, observeDeployment } from "./deploymentCycle";
import { importProductBootstrap } from "./productBootstrap";
import { productHash } from "./productHash";
import { jointMonthlyBudget, queueMonthlyBudgetWarning, queueBudgetWait } from "./sharedMonthlyBudget";
import { approved682Observation } from "./approved682Observation";

/** Fixed owner decision, not a general-purpose control/configuration credential. */
export const approved682 = {
  key: "682@2",
  envelopeHash: "3a5208720f63a1c428e24bb38ee3fc819cd32f5abe42f472af6ca7a0accba45f",
  criteriaHash: "bdf5cebcb20d019c323ab907f4ab2062cadd92e9fd9c5889cf81addc2a2f1048",
  approvalRef: "owner:2026-11-23:682-v2-production-cycle-approved",
} as const;
export const approved682Input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("activate"), revision: z.number().int().nonnegative(),
    requestId: z.string().uuid(), envelope: z.unknown() }).strict(),
  z.object({ action: z.literal("disable"), revision: z.number().int().nonnegative(),
    requestId: z.string().uuid() }).strict(),
]);
const kind = "approved_682_owner_operation";
type Receipt = { requestId: string; action: "activate" | "disable"; revisionBefore: number; revisionAfter: number;
  at: string; cardKey: string; criteriaHash: string; envelopeHash: string; enabled: boolean;
  build: { commit: string; sourceHash: string; builtAt: string }; chargedByOperation: false;
  monthlyLimitMicroUsd: number; mail: boolean; books: boolean; operatorQuestions: boolean };
type OperationRecord = { fingerprint: string; receipt: Receipt };
function records(s: CrewState) {
  return s.journal.filter(j => j.kind === kind).map(j => j.detail as OperationRecord);
}
function fail(code: string): never { throw Error(code); }
function inspectBuild(build: any) {
  const ref = build?.deployment?.planRef;
  if (build?.env !== "production" || build?.dirty !== false ||
      !/^[a-f0-9]{40}$/.test(build?.commit ?? "") || !/^[a-f0-9]{64}$/.test(build?.sourceHash ?? "") ||
      !Number.isFinite(Date.parse(build?.builtAt)) ||
      ref?.planId !== "682" || ref?.version !== 2 || ref?.criteriaHash !== approved682.criteriaHash)
    fail("APPROVED_682_BUILD_MISMATCH");
}
export function approved682Status(s: CrewState, owner: string, at: string) {
  const c = s.deploymentCycle;
  if (c && c.ownerId !== owner) fail("APPROVED_682_OWNER_MISMATCH");
  const card = c?.product?.cards[approved682.key];
  const window = approved682Observation(s);
  const wallet = jointMonthlyBudget(s, at.slice(0, 7));
  return { revision: s.revision, card: card ? { key: card.key, phase: card.phase,
      criteriaHash: card.criteriaHash, publicationCount: card.publications.length } : null,
    globalEnabled: s.control.enabled, dailyLimitMicroUsd: s.control.dailyLimitMicroUsd,
    secretaryEnabled: s.secretarySettings?.enabled ?? false,
    enabled: c?.enabled ?? false, compactSecretaryEnabled: c?.compactSecretaryEnabled ?? false,
    permissions: c?.product?.permissions ?? { books: false, mail: false, operatorQuestions: false },
    monthlyLimitMicroUsd: wallet?.limit ?? c?.monthlyLimitMicroUsd ?? null,
    budget: wallet, warningBelowMicroUsd: 3_000_000,
    evening: { hour: 20, timeZone: "America/Denver" },
    observation: window ? { since: window.since, target: window.target, count: window.slots.length,
      callIds: window.slots.map(c => c.callId), readyReports: window.reports.length,
      reportIds: window.reports.map(r => r.id),
      summaryStatus: c?.product?.requests[window.id]?.status ?? "not_started",
      summaryFailure: c?.product?.requests[window.id]?.failure ?? null,
      failureNotice: c?.product?.notices.find(n => n.id === `${window.id}:failure`)?.body ?? null,
      mailStatus: c?.product?.notices.find(n => n.id === window.id || n.id === `${window.id}:failure`)?.mail ?? "not_started" } : null,
    receipts: records(s).map(r => r.receipt), productionPublishedByOperation: false };
}
/** All state changes, import, build binding and receipt share the store lock.
 * No provider, mail, document repository or SQL/DDL dependency is reachable here.
 */
export async function runApproved682(o: {
  store: StateStore; owner: string; build: unknown; at: string; input: unknown;
}) {
  const a = approved682Input.parse(o.input), fingerprint = productHash(a);
  const replay = (s: CrewState) => {
    const prior = records(s).find(r => r.receipt.requestId === a.requestId);
    if (prior && prior.fingerprint !== fingerprint) fail("APPROVED_682_REQUEST_ID_CONFLICT");
    return prior?.receipt;
  };
  const before = await o.store.read();
  if (before.deploymentCycle && before.deploymentCycle.ownerId !== o.owner)
    fail("APPROVED_682_OWNER_MISMATCH");
  const prior = replay(before);
  if (prior) return { receipt: prior, replayed: true };
  const receipt = await o.store.change(s => {
    if (s.revision !== a.revision) fail("APPROVED_682_STALE_REVISION");
    if (replay(s)) fail("APPROVED_682_CONCURRENT_REPLAY_REREAD");
    const c = s.deploymentCycle;
    if (c && c.ownerId !== o.owner) fail("APPROVED_682_OWNER_MISMATCH");
    const p = c?.product;
    if (p && Object.keys(p.cards).some(key => key !== approved682.key))
      fail("APPROVED_682_OTHER_CARDS_PRESENT");
    let build: Receipt["build"];
    if (a.action === "activate") {
      inspectBuild(o.build);
      if (records(s).some(r => r.receipt.action === "activate"))
        fail("APPROVED_682_ALREADY_ACTIVATED_USE_ORIGINAL_RECEIPT");
      if (c?.enabled || p && (Object.keys(p.cards).length || Object.keys(p.requests).length ||
          p.notices.length || p.proposals.length)) fail("APPROVED_682_EXISTING_CYCLE_REREAD");
      if (!s.secretarySettings?.enabled || s.secretarySettings.ownerId !== o.owner ||
          s.secretarySettings.monthlyLimitMicroUsd !== 20_000_000)
        fail("APPROVED_682_SECRETARY_BUDGET_REQUIRED");
      const raw = a.envelope as any;
      const { hash, ...body } = raw ?? {};
      if (hash !== approved682.envelopeHash || productHash(body) !== approved682.envelopeHash ||
          raw.card?.key !== approved682.key || raw.card?.criteriaHash !== approved682.criteriaHash ||
          raw.card?.departments?.join(",") !== "secretary")
        fail("APPROVED_682_ENVELOPE_MISMATCH");
      // A disabled configuration exists only inside this transaction until ALL
      // proof, financial, build and scope guards succeed.
      const configuration = { revision: a.revision, enabled: false, writesApproved: false,
        compactSecretaryEnabled: true, approvalRef: approved682.approvalRef,
        monthlyLimitMicroUsd: 20_000_000,
        permissions: { books: true, mail: true, operatorQuestions: true } };
      configureDeploymentCycle(s, o.owner, configuration);
      importProductBootstrap(s.deploymentCycle!.product!, raw, o.at, approved682.approvalRef);
      configureDeploymentCycle(s, o.owner, { ...configuration, enabled: true });
      observeDeployment(s, o.build, o.at);
      const next = s.deploymentCycle!;
      if (next.product!.cards[approved682.key].phase !== "released" || !next.activeReleaseId)
        fail("APPROVED_682_PUBLICATION_NOT_BOUND");
      const wallet = jointMonthlyBudget(s, o.at.slice(0, 7))!;
      if (wallet.remaining <= 0) queueBudgetWait(s, wallet.month, o.at);
      queueMonthlyBudgetWarning(s, wallet.month, o.at);
      const b = o.build as Receipt["build"];
      build = { commit: b.commit, sourceHash: b.sourceHash, builtAt: b.builtAt };
    } else {
      const activation = records(s).find(r => r.receipt.action === "activate")?.receipt;
      if (!activation || !c?.product?.cards[approved682.key]) fail("APPROVED_682_NOT_ACTIVATED");
      c.enabled = false; c.writesApproved = false; c.generation++;
      c.product!.permissions = { books: false, mail: false, operatorQuestions: false };
      build = activation.build;
    }
    const receipt: Receipt = { requestId: a.requestId, action: a.action,
      revisionBefore: a.revision, revisionAfter: a.revision + 1, at: o.at,
      cardKey: approved682.key, criteriaHash: approved682.criteriaHash, envelopeHash: approved682.envelopeHash,
      enabled: a.action === "activate", build, chargedByOperation: false,
      monthlyLimitMicroUsd: 20_000_000, mail: a.action === "activate",
      books: a.action === "activate", operatorQuestions: a.action === "activate" };
    log(s, o.owner, kind, { fingerprint, receipt } satisfies OperationRecord, o.at);
    return receipt;
  }, a.revision);
  return { receipt, replayed: false };
}

/** Registered ONLY in the production bootstrap; no public Dev/OAuth/session
 * fallback. Uses the existing durable/revocable secret-key authenticator.
 */
export function registerApproved682Routes(app: Express, o: {
  owner: string; authorizedOwner: (owner: string) => Promise<boolean>;
  authenticate: (header: string) => Promise<string>; store: () => Promise<StateStore>;
  build: () => unknown;
}) {
  const path = "/api/product-crew/approved-682";
  const guard: RequestHandler = (req, res, next) => {
    res.set("Cache-Control", "no-store, private");
    if (req.get("origin") || req.get("authorization") || req.get("sec-fetch-site") === "cross-site" ||
        !req.get("x-api-key")) return void res.status(403).json({ error: "APPROVED_682_OWNER_KEY_REQUIRED" });
    Promise.resolve().then(async () => {
      if (!await o.authorizedOwner(o.owner) ||
          await o.authenticate(req.get("x-api-key")!) !== o.owner) throw Error("DENIED");
      next();
    }).catch(() => res.status(403).json({ error: "APPROVED_682_ACCESS_DENIED" }));
  };
  app.get(path, guard, async (_req, res) => {
    try { res.json(approved682Status(await (await o.store()).read(), o.owner, new Date().toISOString())); }
    catch { res.status(503).json({ error: "APPROVED_682_STATUS_UNAVAILABLE" }); }
  });
  app.post(path, guard, express.json({ limit: "96kb" }), async (req, res) => {
    const input = approved682Input.safeParse(req.body);
    if (!req.is("application/json") || !input.success || Buffer.byteLength(JSON.stringify(req.body)) > 96 * 1024)
      return void res.status(400).json({ error: "APPROVED_682_INVALID_INPUT" });
    try {
      res.json(await runApproved682({ store: await o.store(), owner: o.owner, build: o.build(),
        at: new Date().toISOString(), input: input.data }));
    } catch {
      // Do not leak arbitrary provider/storage input. Reread the status receipt
      // after an unknown result; never generate a new request ID blindly.
      res.status(409).json({ error: "APPROVED_682_CONFLICT_REREAD_STATUS" });
    }
  });
}
