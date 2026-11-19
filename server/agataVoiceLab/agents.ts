import type { Pool } from "pg";
import { RetellApi } from "../secretaryLab/retellApi";
import { agataConfiguration, digest, sameAgent } from "../chat/agata/policy";
import { publishedBaseline } from "./baseline";
import { labError } from "./ledger";
import { voiceLabDevOnly } from "./readiness";
import { inspectAgentBaseline } from "./agentBaseline";

export class LabAgents {
  private source?: Record<string, unknown>;
  constructor(private pool: Pool, readonly api = new RetellApi()) {}
  private async baseline() {
    if (!this.source) {
      const source = await this.api.request(`/get-agent/${publishedBaseline.agentId}`);
      this.checkBaseline(source);
      this.source = source;
    }
    return this.source!;
  }
  private checkBaseline(source: Record<string, unknown>) {
    const check = inspectAgentBaseline(source);
    // Hashes/field names only: never log provider bodies, URLs or credentials.
    console.info("[agata-voice-lab] baseline", JSON.stringify(check));
    if (!check.matches) labError("AGATA_LAB_PRODUCTION_BASELINE_CHANGED");
  }
  key(origin: string, variant: "A" | "B") { return origin + "/__agata-voice-lab/" + variant; }
  wanted(origin: string, variant: "A" | "B") {
    const config = agataConfiguration(origin);
    const extras = Object.fromEntries(["opt_in_signed_url", "pii_config", "allow_user_dtmf", "user_dtmf_options"]
      .filter(key => this.source && key in this.source).map(key => [key, this.source![key]]));
    return { ...config, ...extras, agent_name: `Агата · Voice A/B Dev · ${variant} · ${digest(origin).slice(0, 10)}`,
      response_engine: { type: "custom-llm",
        llm_websocket_url: origin.replace(/^https:/, "wss:") + "/agata-voice-lab-engine/{{agata_ticket}}" },
      interruption_sensitivity: variant === "B" ? 0.8 : publishedBaseline.configuration.interruption_sensitivity };
  }
  async configured(origin: string) {
    await this.baseline();
    const ids = {} as { A: string; B: string };
    for (const variant of ["A", "B"] as const) {
      const row = (await this.pool.query("SELECT * FROM chat_agata_agents WHERE origin=$1", [this.key(origin, variant)])).rows[0];
      const wanted = this.wanted(origin, variant);
      if (!row || row.config_hash !== digest(JSON.stringify(wanted))) labError("AGATA_LAB_AGENTS_NOT_PREPARED", 503);
      const actual = await this.api.request(`/get-agent/${encodeURIComponent(row.agent_id)}`);
      if (!sameAgent(actual, wanted as any) || row.agent_id === publishedBaseline.agentId)
        labError("AGATA_LAB_AGENT_DRIFT", 503);
      ids[variant] = row.agent_id;
    }
    if (ids.A === ids.B) labError("AGATA_LAB_AGENT_NOT_ISOLATED", 503);
    return ids;
  }
  /** Free explicit provisioning. No shared agent updates. Retell's create
   * endpoint reinstates its default analysis model even when null was sent;
   * clear ONLY that default on an otherwise exact, dedicated laboratory clone.
   */
  async setup(origin: string) {
    if (!voiceLabDevOnly()) labError("AGATA_LAB_DEV_ONLY", 403);
    await this.baseline();
    const agents = await this.api.listAgents();
    for (const variant of ["A", "B"] as const) {
      const wanted = this.wanted(origin, variant);
      const candidates = agents.filter(a => a.agent_name === wanted.agent_name);
      if (candidates.length > 1) labError("AGATA_LAB_AGENT_AMBIGUOUS");
      let agent = candidates.length ? await this.api.request(`/get-agent/${candidates[0].agent_id}`)
        : await this.api.request("/create-agent", wanted);
      if (agent.agent_id !== publishedBaseline.agentId && agent.post_call_analysis_model === "gpt-5.6-terra" &&
        sameAgent({ ...agent, post_call_analysis_model: null }, wanted as any)) {
        await this.api.request(`/update-agent/${agent.agent_id}`,
          { post_call_analysis_model: null, post_call_analysis_data: [] }, "PATCH");
        agent = await this.api.request(`/get-agent/${agent.agent_id}`);
      }
      if (!/^agent_[A-Za-z0-9_-]+$/.test(agent.agent_id ?? "") || !sameAgent(agent, wanted as any) ||
        agent.agent_id === publishedBaseline.agentId) labError("AGATA_LAB_AGENT_CONFIGURATION_REJECTED");
      await this.pool.query(`INSERT INTO chat_agata_agents(origin,agent_id,config_hash) VALUES($1,$2,$3)
        ON CONFLICT(origin) DO UPDATE SET agent_id=excluded.agent_id,config_hash=excluded.config_hash`,
      [this.key(origin, variant), agent.agent_id, digest(JSON.stringify(wanted))]);
    }
    const after = await this.api.request(`/get-agent/${publishedBaseline.agentId}`);
    this.checkBaseline(after);
    return this.configured(origin);
  }
}
