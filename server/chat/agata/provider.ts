import { RetellApi } from "../../secretaryLab/retellApi";
import { ChatError } from "../contracts";
import { AGATA_RESPONSIVENESS, agataConfiguration, agataRecognitionLanguages, digest, sameAgent } from "./policy";
import type { AgataStore } from "./store";

/** Separate agent per origin. Never updates any existing agent or Katya configuration. */
export class AgataProvider {
  constructor(public api = new RetellApi()) {}
  async setup(store: AgataStore, origin: string) {
    const wanted = agataConfiguration(origin);
    const found = (await this.api.listAgents()).filter(a => a.agent_name === wanted.agent_name);
    if (found.length > 1) throw new ChatError("AGATA_AGENT_AMBIGUOUS", 409);
    const agent = found.length ? await this.api.request(`/get-agent/${encodeURIComponent(found[0].agent_id)}`)
      : await this.api.request("/create-agent", wanted);
    if (!/^agent_[A-Za-z0-9_-]+$/.test(agent?.agent_id ?? "") || !sameAgent(agent, wanted))
      throw new ChatError("AGATA_AGENT_CONFIG_MISMATCH", 409);
    await store.pool.query(`INSERT INTO chat_agata_agents(origin,agent_id,config_hash) VALUES($1,$2,$3)
      ON CONFLICT(origin) DO UPDATE SET agent_id=excluded.agent_id,config_hash=excluded.config_hash`,
    [origin, agent.agent_id, digest(JSON.stringify(wanted))]);
    return { agentId: agent.agent_id, configuration: wanted };
  }
  async configured(store: AgataStore, origin: string) {
    let row = (await store.pool.query("SELECT * FROM chat_agata_agents WHERE origin=$1", [origin])).rows[0];
    if (!row) {
      // Publish carries schema, not Dev data. Resolve ONLY an already provisioned, origin-specific profile.
      // Never create/update an agent from an ordinary session request or during production startup.
      const candidates = (await this.api.listAgents()).filter(a => a.agent_name === agataConfiguration(origin).agent_name);
      if (candidates.length !== 1) throw new ChatError("AGATA_AGENT_NOT_CONFIGURED", 503);
      row = { agent_id: candidates[0].agent_id, config_hash: digest(JSON.stringify(agataConfiguration(origin))) };
    }
    const wanted = agataConfiguration(origin);
    // A previous Publish may have pinned the same agent before analysis was disabled.
    // Accept ONLY that known prior shape, and still verify every current setting below.
    const { post_call_analysis_model: _model, post_call_analysis_data: _data, ...previous } = wanted;
    const legacyHearing = { ...wanted, language: ["ru-RU", "es-ES", "en-US"], responsiveness: 1 };
    const { post_call_analysis_model: _m2, post_call_analysis_data: _d2, ...legacyHearingPrev } = legacyHearing;
    const acceptedHashes = [wanted, previous, legacyHearing, legacyHearingPrev].map(x => digest(JSON.stringify(x)));
    if (!acceptedHashes.includes(row.config_hash))
      throw new ChatError("AGATA_AGENT_NOT_CONFIGURED", 503);
    const actual = await this.api.request(`/get-agent/${encodeURIComponent(row.agent_id)}`);
    if (!sameAgent(actual, wanted)) throw new ChatError("AGATA_AGENT_CONFIG_MISMATCH", 409);
    return row.agent_id as string;
  }
  async create(agent: string, session: { id: string; ticket: string; seconds: number; language?: string }) {
    return this.api.request("/v3/create-web-call", { agent_id: agent,
      retell_llm_dynamic_variables: { agata_ticket: session.ticket },
      metadata: { talkhint_agata_session: session.id },
      agent_override: {
        agent: {
          max_call_duration_ms: session.seconds * 1000,
          language: agataRecognitionLanguages(session.language),
          responsiveness: AGATA_RESPONSIVENESS,
        },
      } });
  }
  get(call: string) { return this.api.request(`/v2/get-call/${encodeURIComponent(call)}`); }
  stop(call: string) { return this.api.request(`/v2/stop-call/${encodeURIComponent(call)}`, {}, "POST"); }
}
