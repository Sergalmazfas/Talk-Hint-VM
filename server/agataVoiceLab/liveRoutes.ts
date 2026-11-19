import express, { type Express, type Request, type Response } from "express";
import { z } from "zod";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { VoiceLabLive } from "./live";
import { voiceLabDevOnly } from "./readiness";
import { AGATA_LIVE_BASE as BASE, MAX_LAB_CAP_USD } from "../../shared/agataVoiceLive";
import { labError } from "./ledger";

let live: VoiceLabLive | undefined;
export async function getVoiceLive() {
  if (!voiceLabDevOnly()) labError("AGATA_LAB_DEV_ONLY", 403);
  if (live) return live;
  const database = await import("../db");
  await database.dbReady;
  const pool = database.pool;
  if (!pool) labError("AGATA_LAB_DATABASE_UNAVAILABLE", 503);
  const domain = process.env.REPLIT_DEV_DOMAIN;
  if (!domain || !/^[a-zA-Z0-9.-]+$/.test(domain)) labError("AGATA_LAB_ORIGIN_UNAVAILABLE", 503);
  live = new VoiceLabLive(pool, `https://${domain}`);
  return live;
}
const id = z.string().uuid();
const approve = z.object({ clientRequestId: id, capUsd: z.number().finite().min(0.01).max(MAX_LAB_CAP_USD)
  .refine(n => Math.abs(n * 100 - Math.round(n * 100)) < 0.000001), consent: z.literal(true) }).strict();
const start = z.object({ clientRequestId: id, seriesId: id, variant: z.enum(["A", "B"]) }).strict();
function owner(req: Request) {
  const user = (req as any).user?.id;
  if (typeof user !== "string" || !user) labError("UNAUTHORIZED", 401);
  return user as string;
}
function respond(error: any, res: Response) {
  if (res.headersSent) { res.end(); return; }
  const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,100}$/.test(error.code) ? error.code
    : error?.name === "ZodError" ? "AGATA_LAB_INVALID_REQUEST" : "AGATA_LAB_UNAVAILABLE";
  const status = error?.name === "ZodError" ? 400 :
    Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 503;
  res.status(status).json({ error: code });
}
/** Mounted AFTER the existing owner/admin gate in routes.ts. No new auth bypass. */
export function registerVoiceLiveRoutes(app: Express, load = getVoiceLive) {
  app.use(BASE, (req, res, next) => {
    if (!voiceLabDevOnly()) return res.sendStatus(404);
    try { owner(req); } catch (e) { return respond(e, res); }
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    if (req.method !== "GET" && (req.get("X-Agata-Voice-Lab") !== "1" || !req.is("application/json")))
      return res.status(403).json({ error: "VOICE_LAB_REQUEST_HEADER_REQUIRED" });
    next();
  }, express.json({ limit: "16kb" }));
  const route = (fn: (runtime: VoiceLabLive, user: string, req: Request, res: Response) => Promise<unknown>) =>
    async (req: Request, res: Response) => {
      try {
        const result = await fn(await load(), owner(req), req, res);
        if (!res.headersSent) res.json(result);
      } catch (e) { respond(e, res); }
    };
  app.get(`${BASE}/status`, route((r, user) => r.status(user)));
  app.post(`${BASE}/series`, route(async (r, user, req) => {
    const input = approve.parse(req.body), seriesId = await r.approve(user, input.clientRequestId, input.capUsd);
    return { seriesId, status: await r.status(user) };
  }));
  app.get(`${BASE}/reports`, route((r,user,req) => r.reports(user, z.string().uuid().optional().parse(req.query.before))));
  app.post(`${BASE}/sessions`, route((r, user, req) => {
    const input = start.parse(req.body);
    return r.create(user, input.seriesId, input.variant, input.clientRequestId);
  }));
  app.get(`${BASE}/sessions/:id`, route((r, user, req) => r.report(user, id.parse(req.params.id))));
  app.post(`${BASE}/sessions/:id/joined`, route(async (r, user, req) => {
    z.object({}).strict().parse(req.body); await r.joined(user, id.parse(req.params.id)); return { joined: true };
  }));
  app.post(`${BASE}/sessions/:id/marks`, route((r, user, req) => {
    const input = z.object({ marks: z.array(z.unknown()).min(1).max(2) }).strict().parse(req.body);
    return r.marks(user, id.parse(req.params.id), input.marks);
  }));
  app.post(`${BASE}/sessions/:id/stop`, route((r, user, req) => {
    z.object({}).strict().parse(req.body); return r.stop(user, id.parse(req.params.id));
  }));
  app.get(`${BASE}/sessions/:id/events`, route(async (r, user, req, res) => {
    const session = id.parse(req.params.id);
    await r.report(user, session); // ownership BEFORE streaming headers
    res.set({ "Content-Type": "text/event-stream", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    const unsubscribe = await r.events(user, session, event => res.write(`event: turn\ndata: ${JSON.stringify(event)}\n\n`));
    const timer = setInterval(() => res.write(": heartbeat\n\n"), 12_000);
    timer.unref();
    res.once("close", () => { clearInterval(timer); unsubscribe(); });
  }));
}
const engine = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
export async function upgradeVoiceLive(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const match = /^\/agata-voice-lab-engine\/([A-Za-z0-9_-]{43})\/(call_[A-Za-z0-9_-]{1,120})$/.exec(req.url ?? "");
  if (!voiceLabDevOnly() || !match) { socket.destroy(); return; }
  try {
    const runtime = await getVoiceLive();
    engine.handleUpgrade(req, socket, head, ws => {
      void runtime.attach(ws, match[1], match[2]).catch(() => ws.close(1008, "Laboratory session rejected"));
    });
  } catch { socket.destroy(); }
}
