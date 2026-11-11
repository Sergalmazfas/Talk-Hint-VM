import { afterEach, expect, it, vi } from "vitest";
vi.mock("../secretary/personalities/store", () => ({
  listPersonalities: vi.fn(async () => ({ items: [{ id: "katya-fixture", name: "Катя", currentVersion: 2 }] })),
  availablePersonalityVersion: vi.fn(async () => undefined),
}));
import { RehearsalRuntime } from "./runtime";
import { rehearsalVersions, defaultRehearsalScenes } from "./catalog";
import { MannersRehearsalApi, MANNERS_AGENT_NAME } from "./mannersAgent";
afterEach(() => vi.unstubAllEnvs());
it("routes manners-v1 and live-v2 to the dedicated API, leaving older versions unchanged", async () => {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
  const runtime = new RehearsalRuntime({} as any, {} as any, {} as any);
  for (const version of rehearsalVersions()) {
    const bound = await (runtime as any).lab("owner", defaultRehearsalScenes()[0], version);
    expect(bound.api instanceof MannersRehearsalApi).toBe(["manners-v1", "live-v2"].includes(version.id));
    if (["manners-v1", "live-v2"].includes(version.id)) {
      expect(bound.lab.profile.agentName).toBe(MANNERS_AGENT_NAME);
      expect(bound.lab.profile.durationMs).toBe(300000);
      expect(version.durationSeconds).toBe(300);
    } else {
      expect(bound.lab.profile.durationMs).toBe(180000);
      expect(version.durationSeconds).toBe(180);
    }
  }
});
