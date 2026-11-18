import express, { type Express, type RequestHandler } from "express";
import { requireBenchmarkAdmin } from "../benchmark/adminGate";
import { VoiceLabReadiness, voiceLabDevOnly } from "./readiness";
import { voiceLabProtocol } from "./protocol";
import { registerVoiceLiveRoutes } from "./liveRoutes";

export const VOICE_LAB_BASE = "/api/admin/agata-voice-lab";
export function registerAgataVoiceLabRoutes(app: Express, readiness = new VoiceLabReadiness(),
  gate: RequestHandler = requireBenchmarkAdmin) {
  app.use(VOICE_LAB_BASE, (_req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    if (!voiceLabDevOnly()) return res.sendStatus(404);
    next();
  }, gate);
  registerVoiceLiveRoutes(app);
  const handle = (fn: () => unknown | Promise<unknown>): RequestHandler => async (_req, res) => {
    try { res.json(await fn()); }
    catch { res.status(503).json({ error: "VOICE_LAB_PREFLIGHT_UNAVAILABLE" }); }
  };
  app.get(`${VOICE_LAB_BASE}/status`, handle(() => readiness.status()));
  app.get(`${VOICE_LAB_BASE}/protocol`, handle(() => voiceLabProtocol));
  app.get(`${VOICE_LAB_BASE}/report`, handle(() => readiness.report()));
  app.post(`${VOICE_LAB_BASE}/prepare-baseline`, express.json({ limit: "8kb" }), async (req, res) => {
    if (req.get("X-Agata-Voice-Lab") !== "1" || !req.is("application/json"))
      return res.status(403).json({ error: "VOICE_LAB_REQUEST_HEADER_REQUIRED" });
    if (!req.body || Array.isArray(req.body) || typeof req.body !== "object" || Object.keys(req.body).length)
      return res.status(400).json({ error: "VOICE_LAB_EMPTY_BODY_REQUIRED" });
    try { res.json({ manifest: await readiness.prepareBaseline() }); }
    catch { res.status(503).json({ error: "VOICE_LAB_BASELINE_COMPILE_UNAVAILABLE" }); }
  });
  app.post(`${VOICE_LAB_BASE}/start`, express.json({ limit: "8kb" }), (req, res) => {
    if (req.get("X-Agata-Voice-Lab") !== "1" || !req.is("application/json"))
      return res.status(403).json({ error: "VOICE_LAB_REQUEST_HEADER_REQUIRED" });
    // Not an environment toggle. No API/provider/runtime is imported here, even
    // if an old paid text-lab flag or the usual $5 voice admission is enabled.
    return res.status(409).json({ error: "VOICE_LAB_LIVE_NOT_APPROVED" });
  });
}
