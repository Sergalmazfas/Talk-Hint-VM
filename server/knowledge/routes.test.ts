import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
const db = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../db", () => ({ pool: db }));
vi.mock("../auth", () => ({ authMiddleware: (req: any, res: any, next: any) => {
  const owner = req.get("x-test-owner");
  if (!owner) return res.sendStatus(401);
  req.user = { id: owner, email: `${owner}@example.invalid` }; next();
} }));
vi.mock("../callLab/service", () => ({
  labConfiguration: () => ({ environment: "development" }), abortHintLabProcessing: vi.fn(), bootstrapLab: vi.fn(),
}));
import { registerCallLabRoutes } from "../callLab/routes";
beforeEach(() => { vi.stubEnv("BENCHMARK_ADMIN_EMAILS", "a@example.invalid,b@example.invalid"); db.query.mockReset(); });
afterEach(() => vi.unstubAllEnvs());
const app = () => { const a = express(); registerCallLabRoutes(a); return a; };
describe("Knowledge read route isolation", () => {
  it("rejects anonymous/non-admin readers before any database query", async () => {
    await request(app()).get("/api/admin/knowledge").expect(401);
    await request(app()).get("/api/admin/knowledge").set("x-test-owner", "ordinary").expect(403);
    expect(db.query).not.toHaveBeenCalled();
  });
  it.each(["a", "b"])("queries only reader %s, parameterized and environment-scoped", async owner => {
    db.query.mockResolvedValue({ rows: [] });
    const r = await request(app()).get("/api/admin/knowledge").set("x-test-owner", owner).expect(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(db.query.mock.calls[0][0]).toContain("WHERE owner_id=$1 AND environment=$2");
    expect(db.query.mock.calls[0][1]).toEqual([owner, "development"]);
    expect(r.body.lessons.length).toBeGreaterThan(0);
  });
  it("reports unavailable storage rather than pretending the history is empty", async () => {
    db.query.mockRejectedValue(Error("DB_TEST_FAILURE"));
    const r = await request(app()).get("/admin/knowledge").set("x-test-owner", "a").expect(503);
    expect(r.body.error).toBe("KNOWLEDGE_UNAVAILABLE");
  });
});
