import express, { type Express, type RequestHandler } from "express";
import { z } from "zod";
import { LAB_BASE } from "../../shared/chatLab";
import { requireBenchmarkAdmin } from "../benchmark/adminGate";
import { ChatLab, devOnly } from "./service";

export function registerChatLabRoutes(app: Express, lab = new ChatLab(), gate: RequestHandler = requireBenchmarkAdmin) {
  app.use(LAB_BASE, (_req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    if (!devOnly()) return res.sendStatus(404);
    next();
  }, gate, (req, res, next) => {
    if (req.method !== "GET" && (req.get("X-Chat-Lab") !== "1" || !req.is("application/json")))
      return res.status(403).json({ error: "LAB_REQUEST_HEADER_REQUIRED" });
    next();
  }, express.json({ limit: "300kb" }));
  app.use(LAB_BASE, ((error: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error?.type === "entity.parse.failed" || error?.type === "entity.too.large")
      return res.status(error.type === "entity.too.large" ? 413 : 400).json({ error: "LAB_INPUT_INVALID" });
    next(error);
  }) as express.ErrorRequestHandler);
  const handle = (fn: (req: express.Request, res: express.Response) => Promise<unknown> | unknown): RequestHandler => async (req, res) => {
    try { await fn(req, res); } catch (e: any) {
      const status = e instanceof z.ZodError ? 400 : [400, 403, 404, 409, 413, 422, 429, 502, 503].includes(e?.status) ? e.status : 503;
      res.status(status).json({ error: e instanceof z.ZodError ? "LAB_INPUT_INVALID" :
        typeof e?.message === "string" && /^LAB_[A-Z0-9_]+$/.test(e.message) ? e.message : "LAB_STORAGE_OR_OPERATION_UNAVAILABLE" });
    }
  };
  app.get(`${LAB_BASE}/status`, handle((req, res) => res.json(lab.status(req.user!.id))));
  app.post(`${LAB_BASE}/control`, handle((req, res) => res.json(lab.control(req.user!.id, z.object({ enabled: z.boolean() }).strict().parse(req.body).enabled))));
  app.get(`${LAB_BASE}/catalog`, handle(async (req, res) => res.json(await lab.catalog(req.user!.id))));
  app.post(`${LAB_BASE}/seed`, handle(async (req, res) => res.json(await lab.seed(req.user!.id))));
  app.post(`${LAB_BASE}/cases`, handle(async (req, res) => res.json(await lab.putCase(req.user!.id, req.body))));
  app.post(`${LAB_BASE}/variants`, handle(async (req, res) => res.json(await lab.putVariant(req.user!.id, req.body))));
  app.post(`${LAB_BASE}/preflight`, handle(async (req, res) => res.json(await lab.preflight(req.user!.id,
    z.object({ model: z.string() }).strict().parse(req.body).model))));
  app.post(`${LAB_BASE}/quote`, handle(async (req, res) => res.json(await lab.quote(req.user!.id, req.body))));
  app.post(`${LAB_BASE}/verify`, handle((req, res) => res.json(lab.verify(req.user!.id))));
  app.get(`${LAB_BASE}/runs`, handle(async (req, res) => res.json({ runs: await lab.store.runs(req.user!.id) })));
  app.get(`${LAB_BASE}/runs/:id`, handle(async (req, res) => res.json(await lab.store.details(req.user!.id, req.params.id))));
  app.post(`${LAB_BASE}/runs`, handle(async (req, res) => res.json(await lab.start(req.user!.id, req.body))));
  app.post(`${LAB_BASE}/runs/:id/stop`, handle(async (req, res) => {
    await lab.store.stop(req.user!.id, req.params.id); lab.runner.stop(req.params.id); res.json({ stopped: true });
  }));
  app.post(`${LAB_BASE}/runs/:id/reviews`, handle(async (req, res) => res.json(await lab.review(req.user!.id, req.params.id, req.body))));
  if (gate === requireBenchmarkAdmin)
    console.info("[ChatLab] Dev-only routes ready; paid requests enabled:", lab.status("").paidEnabled);
  // No DDL or paid work at startup. Tick only reconciles interrupted status;
  // enabling the lab never resumes a paid request automatically.
  const timer = setInterval(() => { if (devOnly()) void lab.tick().catch(() => {}); }, 15000);
  timer.unref();
  return { lab, dispose: () => { clearInterval(timer); lab.runner.stopAll(); } };
}
