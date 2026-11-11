import express from "express";
import request from "supertest";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("../benchmark/adminGate", () => ({ requireBenchmarkAdmin: (req: any, _res: any, next: any) => {
  req.user = { id: "offline-owner" }; next();
} }));
import { sceneFromText } from "./catalog";
import { RehearsalRuntime } from "./runtime";
import { registerRehearsalRoutes } from "./routes";
import { splitCallChecklist } from "../../shared/callChecklist";
import { legacySecretaryTextPlan } from "../../shared/callPlan";

const assignment = `Call Walmart Supercenter, 350 Park Ridge Rd, Sullivan, MO. Ask what compact refrigerators are physically in stock right now for pickup today, price up to $250.
1. Which mini fridges are in stock in this store now?
2. Any two-door models with a separate freezer?
3. Brand and model of each option under $250?
4. Capacity in cubic feet?
5. In-store price?
6. Can I buy and take it home today?
7. Which aisle or department?
Do not reserve, order or pay. Do not share personal or payment info. Do not invent availability.`;

afterEach(() => vi.unstubAllEnvs());
it("replays the exact failed Walmart assignment without losing any question or prohibition", () => {
  expect(() => legacySecretaryTextPlan(assignment)).toThrow(); // live preparation is deliberately unchanged
  const scene = sceneFromText("offline-walmart", { text: assignment });
  expect(scene.plan.sayAsk).toHaveLength(12);
  expect(scene.plan.sayAsk.join(" ")).toBe(assignment.replace(/\n/g, " "));
  expect(scene.plan.sayAsk.filter(item => /^\d+[.)]\s/.test(item))).toHaveLength(7);
  expect(scene.plan.sayAsk.some(item => /^\d+\.$/.test(item))).toBe(false);
  expect(scene.plan.disclosurePolicy.forbidden).toEqual([
    "Do not reserve, order or pay.", "Do not share personal or payment info.", "Do not invent availability.",
  ]);
  expect(scene.plan.targetPhone).toBeUndefined();
});
it.each([".", ")"])("preserves list marker %s, 24.5, $250, negative numbers and distinct questions", marker => {
  const text = `1${marker} Is capacity 24.5 cubic feet? Is price $250?\n2${marker} Discount -150 is unconfirmed. Do not pay.`;
  expect(splitCallChecklist([text], { preserveNumberedItems: true })).toEqual([
    `1${marker} Is capacity 24.5 cubic feet?`, "Is price $250?",
    `2${marker} Discount -150 is unconfirmed.`, "Do not pay.",
  ]);
});
it("keeps the limit on real checklist items; numbers do not bypass validation", () => {
  const text = Array.from({ length: 16 }, (_, i) => `${i + 1}. Ask question ${i + 1}?`).join("\n");
  expect(() => sceneFromText("too-many", { text })).toThrow();
});
it("validates and saves the exact assignment through the owner/CSRF route, without creating a call", async () => {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
  vi.stubEnv("REPLIT_DEV_DOMAIN", "offline.replit.dev");
  const store = { save: vi.fn(async () => {}) };
  const runtime = new RehearsalRuntime(store as any, {} as any, {} as any);
  vi.spyOn(runtime, "snapshot").mockResolvedValue({} as any);
  const create = vi.spyOn(runtime, "create");
  const app = express(); registerRehearsalRoutes(app, runtime);
  const snapshot = await request(app).get("/api/admin/rehearsal");
  const post = (text: string) => request(app).post("/api/admin/rehearsal/scenes")
    .set("Origin", "https://offline.replit.dev").set("X-Rehearsal-CSRF", snapshot.body.csrf).send({ text });
  const valid = await post(assignment);
  expect(valid.status).toBe(201);
  expect(valid.body.scene.plan.sayAsk).toHaveLength(12);
  expect(store.save).toHaveBeenCalledOnce();
  const tooMany = await post(Array.from({ length: 16 }, (_, i) => `${i + 1}. Ask question ${i + 1}?`).join("\n"));
  expect(tooMany.status).toBe(400);
  expect(tooMany.body.code).toBe("REHEARSAL_PLAN_VALIDATION_FAILED");
  expect(tooMany.body.error).toContain("sayAsk: не более 15 пунктов");
  expect(store.save).toHaveBeenCalledOnce();
  expect(create).not.toHaveBeenCalled();
});
