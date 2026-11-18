import { execFileSync } from "node:child_process";
import { Script } from "node:vm";
import express from "express";
import request from "supertest";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { compilePublishedBaseline, gitBaselineBlob, validateRuntimePackages, type FrozenCompilation } from "./freeze";
import { publishedBaseline } from "./baseline";
import { registerAgataVoiceLabRoutes, VOICE_LAB_BASE } from "./routes";
import { VoiceLabReadiness } from "./readiness";

afterEach(() => vi.unstubAllEnvs());
// Explicit provenance/integration check, never an implicit Git dependency of
// ordinary unit tests or the Publish gate (which can run from a shallow clone).
describe.runIf(process.env.AGATA_LAB_BASELINE_GIT_CHECK === "1")("frozen Git build provenance", () => {
let compilation: FrozenCompilation, before: string, after: string;
beforeAll(async () => {
  before = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" });
  // Compile only: no require/import/evaluation of emitted baseline code.
  compilation = await compilePublishedBaseline();
  after = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" });
});
it("builds production provider and bridge from frozen Git blobs, without executing them or touching the worktree", () => {
  expect(after).toBe(before);
  expect(compilation.manifest.commit).toBe(publishedBaseline.commit);
  expect(compilation.manifest.executionInstalled).toBe(false);
  expect(compilation.manifest.productionEquivalent).toBe(false);
  expect(compilation.manifest.bytes).toBeGreaterThan(1000);
  expect(() => new Script(compilation.code)).not.toThrow();
  for (const path of ["server/chat/provider.ts", "server/chat/agata/bridge.ts"]) {
    expect(compilation.manifest.files.find(f => f.path === path)?.hash)
      .toBe(publishedBaseline.sources[path as keyof typeof publishedBaseline.sources]);
  }
  expect(compilation.manifest.packages.some(p => p.path === "node_modules/openai")).toBe(true);
  expect(compilation.manifest.packages.some(p => p.path === "node_modules/zod")).toBe(true);
});
it("does not substitute current Dev when a frozen import is missing", async () => {
  await expect(compilePublishedBaseline({ blob: path => {
    if (path === "server/chat/intake.ts") throw Error("missing historical blob");
    return gitBaselineBlob(path);
  } })).rejects.toThrow("VOICE_LAB_FROZEN_IMPORT_MISSING");
});
it("fails closed on changed expected source contents", async () => {
  await expect(compilePublishedBaseline({ blob: path =>
    gitBaselineBlob(path) + (path === "server/chat/provider.ts" ? "\n// changed" : ""),
  })).rejects.toThrow("VOICE_LAB_FROZEN_SOURCE_HASH_MISMATCH");
});
});
it.each([".env", "../server/chat/provider.ts", "server/../chat/provider.ts", "server/chat/provider.ts;echo hi",
  "package.json", "/server/chat/provider.ts"])("rejects non-source path %s without running Git", path => {
  expect(() => gitBaselineBlob(path)).toThrow("VOICE_LAB_SOURCE_PATH_REJECTED");
});
it("checks runtime version/integrity drift but ignores unrelated development packages", () => {
  const lock = { packages: {
    "node_modules/openai": { version: "1", integrity: "same", dependencies: { dep: "2" } },
    "node_modules/dep": { version: "2", integrity: "same-dep" },
  } };
  expect(validateRuntimePackages(["openai"], lock, lock).map(p => p.path)).toHaveLength(2);
  expect(validateRuntimePackages(["openai"], lock, { packages: { ...lock.packages,
    "node_modules/unrelated-dev": { version: "9" },
  } })).toHaveLength(2);
  expect(() => validateRuntimePackages(["openai"], lock, { packages: { ...lock.packages,
    "node_modules/dep": { version: "3", integrity: "changed" },
  } })).toThrow("VOICE_LAB_RUNTIME_PACKAGE_DRIFT");
});
it("resolves a nested dependency rather than silently validating the wrong root version", () => {
  const lock = { packages: {
    "node_modules/a": { version: "1", dependencies: { b: "2" } },
    "node_modules/b": { version: "wrong" },
    "node_modules/a/node_modules/b": { version: "2" },
  } };
  expect(validateRuntimePackages(["a"], lock, lock).map(p => p.path)).toContain("node_modules/a/node_modules/b");
});
function endpoint() {
  const readiness = new VoiceLabReadiness(async () => "mismatch");
  const manifest: FrozenCompilation["manifest"] = {
    commit: publishedBaseline.commit, codeHash: "test-code-hash", closureHash: "test-closure", bytes: 1000,
    files: [], packages: [], executionInstalled: false, productionEquivalent: false, note: "Offline fixture, not a real compile",
  };
  const prepare = vi.spyOn(readiness, "prepareBaseline").mockResolvedValue(manifest);
  const app = express();
  registerAgataVoiceLabRoutes(app, readiness, (_req, _res, next) => next());
  return { app, prepare };
}
it("requires an explicit guarded owner request even for the free compilation", async () => {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
  const { app, prepare } = endpoint();
  expect((await request(app).get(`${VOICE_LAB_BASE}/status`)).status).toBe(200);
  expect(prepare).not.toHaveBeenCalled();
  expect((await request(app).post(`${VOICE_LAB_BASE}/prepare-baseline`).send({})).status).toBe(403);
  expect((await request(app).post(`${VOICE_LAB_BASE}/prepare-baseline`).set("X-Agata-Voice-Lab", "1")
    .send({ commit: "different", execute: true })).status).toBe(400);
  expect(prepare).not.toHaveBeenCalled();
  const response = await request(app).post(`${VOICE_LAB_BASE}/prepare-baseline`).set("X-Agata-Voice-Lab", "1").send({});
  expect(response.status).toBe(200);
  expect(response.body.manifest.codeHash).toBe("test-code-hash");
  expect(response.body.code).toBeUndefined();
  expect(prepare).toHaveBeenCalledOnce();
  expect((await request(app).post(`${VOICE_LAB_BASE}/start`).set("X-Agata-Voice-Lab", "1").send({})).status).toBe(409);
});
it("cannot compile through the production route", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const { app, prepare } = endpoint();
  expect((await request(app).post(`${VOICE_LAB_BASE}/prepare-baseline`).set("X-Agata-Voice-Lab", "1").send({})).status).toBe(404);
  expect(prepare).not.toHaveBeenCalled();
});
