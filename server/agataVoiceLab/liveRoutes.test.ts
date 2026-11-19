import express from "express";
import request from "supertest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerVoiceLiveRoutes } from "./liveRoutes";
import { AGATA_LIVE_BASE as BASE } from "../../shared/agataVoiceLive";
import { get } from "node:http";

const uuid = "9cf4477f-c0ca-47fc-a89a-5939fe9b2f9e";
beforeEach(() => { vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0"); });
afterEach(() => vi.unstubAllEnvs());
function fixture() {
  const runtime = { status: vi.fn(async () => ({ ready: true })), approve: vi.fn(async () => uuid),
    create: vi.fn(async () => ({ id: uuid })), report: vi.fn(async () => ({ id: uuid })),
    events: vi.fn(async (_user: string, _id: string, listener: (v: any) => void) => {
      listener({ turn: "turn_1", responseId: 1, epoch: 1 }); return () => {};
    }) };
  const load = vi.fn(async () => runtime as any), app = express();
  // Same ordering as the actual registration: admin gate precedes child routes.
  app.use(BASE, (req, res, next) => {
    if (!req.get("X-Test-Admin")) return res.sendStatus(401);
    (req as any).user = { id: "test_owner" }; next();
  });
  registerVoiceLiveRoutes(app, load);
  const post = (path: string, body: unknown) => request(app).post(BASE + path)
    .set("X-Test-Admin", "1").set("X-Agata-Voice-Lab", "1").send(body);
  return { app, load, runtime, post };
}
it("does not even load the live runtime for anonymous visitors", async () => {
  const f = fixture();
  expect((await request(f.app).get(BASE + "/status")).status).toBe(401);
  expect(f.load).not.toHaveBeenCalled();
});
it("requires the explicit mutation header before loading providers or a wallet", async () => {
  const f = fixture();
  expect((await request(f.app).post(BASE + "/series").set("X-Test-Admin", "1")
    .send({ clientRequestId: uuid, consent: true, capUsd: 2 })).status).toBe(403);
  expect(f.load).not.toHaveBeenCalled();
});
it.each([{ capUsd: -1, consent: true }, { capUsd: 0, consent: true }, { capUsd: 1.001, consent: true }, { capUsd: 2, consent: false },
  { capUsd: 2, consent: true, paidEnabled: true }])("rejects a forged series approval %j", async input => {
  const f = fixture();
  expect((await f.post("/series", { clientRequestId: uuid, ...input })).status).toBe(400);
  expect(f.runtime.approve).not.toHaveBeenCalled(); expect(f.runtime.create).not.toHaveBeenCalled();
});
it.each([2,100])("records the owner's selected $%s limit without creating a paid call", async capUsd => {
  const f = fixture();
  expect((await f.post("/series", { clientRequestId: uuid, capUsd, consent: true })).status).toBe(200);
  expect(f.runtime.approve).toHaveBeenCalledWith("test_owner", uuid, capUsd);
  expect(f.runtime.create).not.toHaveBeenCalled();
});
it("does not accept a caller-selected production agent or call id", async () => {
  const f = fixture();
  expect((await f.post("/sessions", { clientRequestId: uuid, seriesId: uuid, variant: "A", agentId: "agent_production" })).status).toBe(400);
  expect(f.runtime.create).not.toHaveBeenCalled();
});
it.each([["production", "0"], ["development", "1"]])("is unavailable under %s / deployed=%s", async (mode, deployed) => {
  vi.stubEnv("NODE_ENV", mode); vi.stubEnv("REPLIT_DEPLOYMENT", deployed);
  const f = fixture();
  expect((await request(f.app).get(BASE + "/status").set("X-Test-Admin", "1")).status).toBe(404);
  expect(f.load).not.toHaveBeenCalled();
});
it("keeps the authorized event stream open until the response connection closes", async () => {
  const f = fixture(), unsubscribe = vi.fn();
  f.runtime.events.mockImplementationOnce(async (_user, _id, listener) => {
    listener({ turn: "turn_1", responseId: 1, epoch: 1 }); return unsubscribe;
  });
  const server = f.app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  try {
    await new Promise<void>((resolve, reject) => {
      const address = server.address() as { port: number };
      const client = get({ hostname: "127.0.0.1", port: address.port, path: `${BASE}/sessions/${uuid}/events`,
        headers: { "X-Test-Admin": "1" } }, res => {
        res.once("data", async chunk => {
          try {
            expect(String(chunk)).toContain("event: turn");
            await new Promise(r => setTimeout(r, 20));
            expect(unsubscribe).not.toHaveBeenCalled();
            res.destroy(); client.destroy(); resolve();
          } catch (e) { res.destroy(); client.destroy(); reject(e); }
        });
      });
      client.once("error", reject);
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce(), { timeout: 1000, interval: 10 });
});
