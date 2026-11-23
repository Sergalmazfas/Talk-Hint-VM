import express, { type Express, type RequestHandler } from "express";
import { z } from "zod";
import type { StateStore } from "./store";
import type { ProductCycle } from "./productCycle";
import { registerProductPlan } from "./productPlan";
import { productSnapshot } from "./productSnapshot";
import { exportProductBootstrap, importProductBootstrap } from "./productBootstrap";
import { checkTestKey } from "./testGrant";
import { codeVersion } from "../codeVersion";
import { observeDeployment } from "./deploymentCycle";
import { productBookDocumentId } from "../../shared/productBook";
import { valid682Decision } from "./approved682Decision";

export function registerProductRoutes(app: Express, o: {
  owner: string; store: () => StateStore; cycle: () => ProductCycle; protect: RequestHandler;
  operatorKey: () => string | undefined;
}) {
  const root = "/api/admin/ai-crew/product";
  const owner: RequestHandler = (req, res, next) => String(req.user?.id) === o.owner ? next() : res.status(403).json({ error: "OWNER_ONLY" });
  const revision = z.number().int().nonnegative();
  const wrap = (fn: RequestHandler): RequestHandler => (req, res, next) => {
    res.set("Cache-Control", "no-store");
    Promise.resolve(fn(req, res, next)).catch(() => res.status(409).json({ error: "PRODUCT_CONFLICT_REREAD_NO_RETRY" }));
  };
  app.get(root, owner, wrap(async (_req, res) => {
    const s = await o.store().read(), p = s.deploymentCycle?.product;
    res.json({ revision: s.revision, enabled: s.deploymentCycle?.enabled ?? false,
      product: p ?? null, snapshot: p ? productSnapshot(p, new Date().toISOString()) : null });
  }));
  app.post(root + "/plans", owner, o.protect, wrap(async (req, res) => {
    const a = z.object({ revision, plan: z.unknown(), ownerDecisionRef: z.string().min(1).max(1000) }).strict().parse(req.body);
    const card = await o.store().change(s => {
      if (s.deploymentCycle?.ownerId !== o.owner || !s.deploymentCycle.product) throw Error("CYCLE_CONFIGURATION_REQUIRED");
      return registerProductPlan(s.deploymentCycle.product, a.plan, new Date().toISOString(), a.ownerDecisionRef);
    }, a.revision);
    res.json({ card, revision: a.revision + 1, savedToNewCountry: false });
  }));
  app.get(root + "/plans/:key", owner, wrap(async (req, res) => {
    const s = await o.store().read(), card = s.deploymentCycle?.product?.cards[req.params.key];
    if (!card) return res.status(404).json({ error: "PLAN_NOT_FOUND" });
    res.json({ revision: s.revision, card });
  }));
  app.get(root + "/plans/:key/export", owner, wrap(async (req, res) => {
    const p = (await o.store().read()).deploymentCycle!.product!;
    res.json(exportProductBootstrap(p, req.params.key));
  }));
  app.post(root + "/bootstrap", owner, o.protect, wrap(async (req, res) => {
    const a = z.object({ revision, confirmDevOrigin: z.literal(true), ownerDecisionRef: z.string().min(1).max(1000),
      envelope: z.unknown() }).strict().parse(req.body);
    const card = await o.store().change(s => {
      if (s.deploymentCycle?.ownerId !== o.owner || !s.deploymentCycle.product) throw Error("CYCLE_CONFIGURATION_REQUIRED");
      return importProductBootstrap(s.deploymentCycle.product, a.envelope, new Date().toISOString(), a.ownerDecisionRef);
    }, a.revision);
    res.json({ card, importedFromDev: true, chargedInProduction: false, revision: a.revision + 1 });
  }));
  app.post(root + "/bind-current-build", owner, o.protect, wrap(async (req, res) => {
    const a = z.object({ revision }).strict().parse(req.body);
    await o.store().change(s => {
      if (s.deploymentCycle?.ownerId !== o.owner) throw Error("CYCLE_OWNER_MISMATCH");
      observeDeployment(s, codeVersion(), new Date().toISOString());
    }, a.revision);
    res.json({ revision: a.revision + 1, publishedByThisAction: false });
  }));
  const question = z.object({ requestId: z.string().uuid(), caller: z.enum(["owner", "replit", "claude"]), text: z.string().min(1).max(3000) }).strict();
  app.post(root + "/question", owner, o.protect, wrap(async (req, res) => {
    const q = question.parse(req.body);
    res.json(await o.cycle().ask(q.caller, q.text, q.requestId));
  }));
  app.post(root + "/passport-decision", owner, o.protect, wrap(async (req, res) => {
    const a = z.object({ revision, requestId: z.string().uuid(), proposalId: z.string().regex(/^[a-f0-9]{64}$/),
      criteriaHash: z.string().regex(/^[a-f0-9]{64}$/), accepted: z.boolean() }).strict().parse(req.body);
    await o.store().change(s => {
      const p = s.deploymentCycle!.product!, proposal = p.proposals.find(x => x.id === a.proposalId);
      if (!proposal || p.cards[proposal.cardKey]?.criteriaHash !== a.criteriaHash) throw Error("PROPOSAL_CHANGED");
      const before = p.sources.books.find(b => b.id === productBookDocumentId);
      if (!before || before.hash !== proposal.beforeHash) throw Error("PROPOSAL_STALE");
      if (proposal.cardKey === "682@2" && !valid682Decision(p, proposal, false)) throw Error("PROPOSAL_STALE");
      if (proposal.decision && proposal.decision.accepted !== a.accepted) throw Error("DECISION_ALREADY_RECORDED");
      proposal.decision ??= { accepted: a.accepted, ref: `owner-api:${a.requestId}:${proposal.id}`, at: new Date().toISOString() };
    }, a.revision);
    res.json({ revision: a.revision + 1, accepted: a.accepted, canonicalWriteRequiresSeparateBooksPermission: true });
  }));
  // Existing private operator credential, but a NEW explicit owner permission.
  // It does not inherit the Hint test grant, public MCP or browser cookie rights.
  app.post("/api/crew-test/product-question", express.json({ limit: "8kb" }), wrap(async (req, res) => {
    if (req.get("origin") || !checkTestKey(req.get("x-api-key"), o.operatorKey()))
      return res.status(403).json({ error: "PRODUCT_OPERATOR_DENIED" });
    const s = await o.store().read();
    if (s.deploymentCycle?.ownerId !== o.owner || !s.deploymentCycle.product?.permissions.operatorQuestions)
      return res.status(403).json({ error: "PRODUCT_OPERATOR_NOT_APPROVED" });
    const q = question.parse(req.body);
    if (q.caller === "owner") return res.status(403).json({ error: "OPERATOR_CANNOT_IMPERSONATE_OWNER" });
    res.json(await o.cycle().ask(q.caller, q.text, q.requestId));
  }));
}
