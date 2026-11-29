import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { Script } from "node:vm";
import { archiveCurrentRun, computeScorecard, registerTranslatorSpike, sanitizeSpikeControls, SPIKE_PROVIDERS } from "./spike";
const state = () => ({
  turns: [], sourceUtterances: [], cancellations: [], review: { results: {} },
  sessionConfig: { provider: "openai-live-1.1", capabilities: SPIKE_PROVIDERS["openai-live-1.1"].capabilities,
    liveUsage: { usageSeconds: null as number | null, estimatedCostUsd: null as number | null } },
  sessionStartTs: 1000, now: 61000, errors: [], invariantViolations: [],
  suppressedMicroturnsCount: 0, gatedIntervals: 0, totalGatedMs: 0,
  session: null, eventLog: [], eventLogDropped: 0,
});
afterEach(() => vi.unstubAllEnvs());
describe("Live selection and exported evidence on Translator Spike, no session starts", () => {
  it("preserves defaults and accepts the explicit separate Live candidate", () => {
    expect(sanitizeSpikeControls({}).provider).toBe("openai-realtime");
    expect(sanitizeSpikeControls({ provider: "openai-live-1.1", outputLang: "es", voice: "cedar" }))
      .toMatchObject({ provider: "openai-live-1.1", outputLang: "es", voice: "cedar" });
    expect(SPIKE_PROVIDERS["openai-realtime"].capabilities.turnLifecycle).toBe(true);
    expect(SPIKE_PROVIDERS["openai-live-1.1"].capabilities.turnLifecycle).toBe(false);
  });
  it("never prices unknown Live duration as zero or wall-clock minutes", () => {
    const s = state(), sc = computeScorecard(s);
    expect(sc.total_estimated_cost_usd).toBeNull();
    expect(sc.latency_median_ms).toBeNull();
    expect(sc.lost_completed_translations).toBeNull();
    expect(sc.cost_methodology).toContain("UNKNOWN");
    expect(sc.measurement_boundary).toContain("no provider turn IDs");
    s.sessionConfig.liveUsage = { usageSeconds: 12, estimatedCostUsd: .01 };
    expect(computeScorecard(s).total_estimated_cost_usd).toBe(.01);
  });
  it("retains failed/no-speech Live runs and freezes the tariff/usage on archive", () => {
    const s = state(), archived = archiveCurrentRun(s, "failed setup")!;
    expect(archived).not.toBeNull();
    expect(archived.scorecard.total_estimated_cost_usd).toBeNull();
    s.sessionConfig.liveUsage.estimatedCostUsd = .3;
    expect(archived.sessionConfig.liveUsage.estimatedCostUsd).toBeNull();
  });
  it("renders explicit options, manual paid confirmation and stop-first policy; script parses", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const app = express(); registerTranslatorSpike(app);
    const response = await request(app).get("/translator-spike").expect(200);
    expect(response.text).toContain('value="openai-realtime" selected');
    expect(response.text).toContain('value="openai-live-1.1"');
    expect(response.text).toContain("Paid GPT-Live-1.1: $0.05/min");
    expect(response.text).toContain("No automatic paid restart.");
    const script = response.text.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeTruthy();
    expect(() => new Script(script!)).not.toThrow();
  });
  it("does not serve the stand or Live budget in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const app = express(); registerTranslatorSpike(app);
    await request(app).get("/translator-spike").expect(404);
    await request(app).get("/translator-spike/live-budget").expect(404);
  });
});
