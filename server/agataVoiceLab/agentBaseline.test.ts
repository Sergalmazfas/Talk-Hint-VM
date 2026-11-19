import { describe, expect, it, vi } from "vitest";
import { publishedBaseline } from "./baseline";
import { inspectAgentBaseline } from "./agentBaseline";
import { LabAgents } from "./agents";
import { digest } from "../chat/agata/policy";

const source = () => ({ agent_id: publishedBaseline.agentId,
  ...structuredClone(publishedBaseline.configuration) }) as Record<string, any>;

describe("voice lab semantic baseline", () => {
  it("accepts the frozen settings and preserves raw evidence", () => {
    const a = source(), check = inspectAgentBaseline(a);
    expect(check.matches).toBe(true);
    expect(check.rawHash).toBe(digest(JSON.stringify(a)));
    expect(check.historicalRawHash).toBe(publishedBaseline.configHash);
  });
  it("ignores metadata and recursive object key order, not settings", () => {
    const a = source();
    a.last_modification_timestamp = 123; a.version = 42; a.is_published = true;
    a.response_engine = { llm_websocket_url: a.response_engine.llm_websocket_url, type: "custom-llm" };
    a.contact_memory_config = { enable_update: false, enable_read: false };
    expect(inspectAgentBaseline(a).matches).toBe(true);
  });
  it.each(["missing", "null", "empty"])("accepts disabled optional analysis: %s", mode => {
    const a = source();
    if (mode === "missing") { delete a.post_call_analysis_model; delete a.post_call_analysis_data; }
    if (mode === "empty") a.post_call_analysis_data = [];
    expect(inspectAgentBaseline(a).matches).toBe(true);
  });
  it.each(Object.keys(publishedBaseline.configuration))("rejects missing/changed required setting %s", key => {
    const a = source();
    a[key] = key === "post_call_analysis_model" ? "paid-analysis" :
      key === "post_call_analysis_data" ? [{ name: "extract" }] : "changed";
    expect(inspectAgentBaseline(a).changed).toContain(key);
  });
  it("rejects wrong identity, added hooks, nested drift and reordered languages", () => {
    for (const patch of [
      { agent_id: "other" }, { pre_session_tools: [{}] }, { post_session_tools: {} },
      { response_engine: { ...source().response_engine, llm_websocket_url: "wss://other.invalid" } },
      { contact_memory_config: { enable_read: true, enable_update: false } },
      { language: ["en-US", "es-ES", "ru-RU"] },
    ]) expect(inspectAgentBaseline({ ...source(), ...patch }).matches).toBe(false);
    const a = source(); delete a.voice_id;
    expect(inspectAgentBaseline(a).changed).toContain("voice_id");
  });
  it("permits repeated read-only readiness after harmless provider metadata changes", async () => {
    const origin = "https://lab.example";
    const request = vi.fn(), pool = { query: vi.fn() };
    const api = { request };
    for (let repeat = 0; repeat < 2; repeat++) {
      const agents = new LabAgents(pool as any, api as any);
      const prod = source(); prod.version = repeat;
      delete prod.post_call_analysis_model; delete prod.post_call_analysis_data;
      request.mockImplementation(async (path: string) => {
        if (path.endsWith(publishedBaseline.agentId)) return prod;
        const variant = path.endsWith("agent_A") ? "A" : "B";
        return { agent_id: `agent_${variant}`, ...agents.wanted(origin, variant) };
      });
      pool.query.mockImplementation(async (_sql: string, params: string[]) => {
        const variant = params[0].endsWith("/A") ? "A" : "B";
        return { rows: [{ agent_id: `agent_${variant}`,
          config_hash: digest(JSON.stringify(agents.wanted(origin, variant))) }] };
      });
      await expect(agents.configured(origin)).resolves.toEqual({ A: "agent_A", B: "agent_B" });
    }
    expect(request.mock.calls.every(([path]) => path.startsWith("/get-agent/"))).toBe(true);
  });
  it("blocks real source drift before reading either lab agent", async () => {
    const request = vi.fn().mockResolvedValue({ ...source(), voice_id: "other" });
    const query = vi.fn();
    await expect(new LabAgents({ query } as any, { request } as any).configured("https://lab.example"))
      .rejects.toMatchObject({ code: "AGATA_LAB_PRODUCTION_BASELINE_CHANGED" });
    expect(query).not.toHaveBeenCalled();
  });
});
