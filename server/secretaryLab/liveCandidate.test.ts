import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({
  configs: [] as any[], clients: [] as any[],
  reserve: vi.fn(async (_id: string) => {}),
  settle: vi.fn(async (_id: string, _seconds: number | null) => {}),
  save: vi.fn(async () => {}),
}));
vi.mock("./liveBudget", () => ({
  LIVE_RESERVE: 500000,
  devLiveBudget: {
    reserve: fixture.reserve, settle: fixture.settle,
    state: async () => ({ runs: {}, remainingMicroUsd: 20000000 }),
  },
}));
vi.mock("./devReportArchive", () => ({ devReportArchive: async () => ({ save: fixture.save, list: async () => [] }) }));
vi.mock("./devLiveClient", async importOriginal => {
  const original = await importOriginal<typeof import("./devLiveClient")>();
  return { ...original, DevLiveClient: class {
    constructor(public config: any, public event: (e: any) => void) { fixture.configs.push(config); fixture.clients.push(this); }
    async connect() { this.event({ type: "session.started", session: this.config }); }
    send() {}
    async close() { this.event({ type: "session.closed", usage: { seconds: 12 } }); return true; }
  } };
});
import { liveEngineLab, liveEngineReadiness } from "./liveEngine";
import { SecretaryLab } from "./service";
const tick = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
describe("Live candidate selection on actual lab service, no provider calls", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "0");
    vi.stubEnv("OPENAI_API_KEY", "fixture-no-network");
    fixture.configs.length = 0; fixture.clients.length = 0; vi.clearAllMocks();
  });
  afterEach(() => vi.unstubAllEnvs());
  it.each(["gpt-live-1", "gpt-live-1.1"])("sends selected %s and retains actual identity, settings, cost and boundary", async model => {
    const owner = `fixture-${model}`;
    const created = await liveEngineLab.create(owner, { instruction: "Ask a simulated representative for the price.", voiceProvider: "openai", consent: true, model });
    expect(created.report).toMatchObject({ requestedModel: model, model, actualModel: null, protocol: "live", transport: "simulated_twilio" });
    const output: any[] = [];
    liveEngineLab.connect(created.ticket!, e => output.push(e), () => {});
    await tick();
    expect(fixture.configs[0].model).toBe(model);
    expect(output.find(e => e.type === "ready")).toMatchObject({ model, voice: "marin", modelVerified: true });
    const report = await liveEngineLab.stop(owner, created.id);
    expect(report).toMatchObject({ requestedModel: model, actualModel: model, protocol: "live" });
    expect(report.settings).toMatchObject({ model, store: false, delegation: { type: "client" } });
    expect(report.measurementBoundary).toContain("not browser playback");
    expect(report.cost?.estimatedTotalUsd).toBeCloseTo(.01);
    expect(fixture.settle).toHaveBeenCalledWith(expect.any(String), 12);
    expect(fixture.save).toHaveBeenCalledTimes(1);
    expect(fixture.configs).toHaveLength(1);
    const readiness: any = await liveEngineReadiness(owner, model);
    expect(readiness.providers.openai.model).toBe(model);
  });
  it("cannot turn this selection into Realtime or bypass consent", async () => {
    for (const input of [{ model: "gpt-realtime-2.1", consent: true }, { model: "gpt-live-1.1", consent: false }]) {
      await expect(liveEngineLab.create("denied-fixture", { instruction: "A simulated conversation only.", voiceProvider: "openai", ...input })).rejects.toBeTruthy();
    }
    expect(fixture.configs).toHaveLength(0);
  });
  it("keeps explicit old Realtime route distinct from the default Live route", async () => {
    const available = vi.fn(async () => true);
    const lab = new SecretaryLab({
      startEngine: () => {},
      context: async ownerId => ({ ownerId, voiceProvider: "openai", cloneVoiceId: "" }),
      translate: async () => ({}),
      openAI: { allowRealtimeSelection: true, isAvailable: available,
        create: () => ({ connect: async () => "v=0\r\n", startIntroduction() {}, stop: async () => {} }) },
    });
    const a = await lab.create("rtc-fixture", { instruction: "A simulated conversation only.", voiceProvider: "openai", consent: true, model: "gpt-realtime-2.1" });
    expect(a.report).toMatchObject({ model: "gpt-realtime-2.1", requestedModel: "gpt-realtime-2.1", protocol: "realtime", transport: "webrtc", actualModel: null });
    expect(available).toHaveBeenCalledWith("gpt-realtime-2.1");
    await lab.stop("rtc-fixture", a.id);
    const b = await lab.create("default-fixture", { instruction: "A simulated conversation only.", voiceProvider: "openai", consent: true });
    expect(b.report).toMatchObject({ model: "gpt-live-1", transport: "simulated_twilio" });
    await lab.stop("default-fixture", b.id);
  });
});
