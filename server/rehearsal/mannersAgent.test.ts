import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MannersRehearsalApi, MANNERS_AGENT_ID, MANNERS_SOURCE_AGENT_ID, mannersAgentConfiguration } from "./mannersAgent";
const callback = () => "wss://fixture.replit.dev/retell-engine-stream/{{talkhint_engine_ticket}}";
beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("REPLIT_DEPLOYMENT", "");
  vi.stubEnv("RETELL_API_KEY", "offline-fixture");
});
afterEach(() => vi.unstubAllEnvs());
function setup(changes: Record<string, unknown> = {}) {
  const agent = { ...mannersAgentConfiguration(callback()), agent_id: MANNERS_AGENT_ID, version: 0, ...changes };
  const fetch = vi.fn(async () => new Response(JSON.stringify(agent), { status: 200 }));
  const api = new MannersRehearsalApi(callback, { fetch: fetch as any, socket: vi.fn() as any });
  return { agent, fetch, api };
}
describe("pinned manners stand agent — no fallback or provider writes", () => {
  it("uses only GET for the pinned stand, never creates or patches agents", async () => {
    const { api, fetch } = setup();
    expect(await api.ensureAgent()).toMatchObject({ id: MANNERS_AGENT_ID, voice: "retell-Merritt", model: "gpt-6-sol" });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe(`https://api.retellai.com/get-agent/${MANNERS_AGENT_ID}`);
    expect((fetch.mock.calls[0] as any)[1].method).toBe("GET");
  });
  it("rejects the live agent ID before any network access", async () => {
    const { api, fetch } = setup();
    await expect(api.inspectAgent(MANNERS_SOURCE_AGENT_ID)).rejects.toThrow("IDENTITY_MISMATCH");
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    { interruption_sensitivity: 0.6 }, { enable_backchannel: false }, { backchannel_frequency: 1 }, { responsiveness: 0.5 },
    { backchannel_words: ["yeah"] }, { voice_id: "different-voice" }, { voice_speed: 1.5 },
    { max_call_duration_ms: 180000 }, { data_storage_setting: "everything" },
    { response_engine: { type: "custom-llm", llm_websocket_url: "wss://talkhint.app/retell-phone-engine/x" } },
  ])("rejects drift rather than changing configuration: %j", async changes => {
    const { api, fetch } = setup(changes);
    await expect(api.ensureAgent()).rejects.toThrow("CONFIGURATION_CHANGED_NO_FALLBACK");
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("does not exist in a deployment and rejects a production callback", () => {
    vi.stubEnv("REPLIT_DEPLOYMENT", "1");
    expect(() => setup()).toThrow("REHEARSAL_DEV_ONLY");
    expect(() => mannersAgentConfiguration("wss://talkhint.app/retell-phone-engine/x")).toThrow("DEV_CALLBACK_REQUIRED");
  });
});
