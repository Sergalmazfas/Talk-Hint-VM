import { RetellEngineApi, engineCallbackBase } from "../secretaryLab/retellEngine";
import { RETELL_LAB_VOICE } from "../secretaryLab/retellApi";
import { requireRehearsalDev } from "./store";

export const MANNERS_AGENT_ID = "agent_70936e8ec08d751505f76b5755";
export const MANNERS_AGENT_NAME = "Katya stand manners v1";
export const MANNERS_SOURCE_AGENT_ID = "agent_610e002220ebc2393cc95791be";
/** Read-back approved copy. No provisioning or PATCH exists on this runtime path. */
export function mannersAgentConfiguration(callback = engineCallbackBase()) {
  if (!/^wss:\/\/[a-z0-9.-]+\.replit\.dev\/retell-engine-stream\/\{\{talkhint_engine_ticket\}\}$/i.test(callback))
    throw Error("MANNERS_AGENT_DEV_CALLBACK_REQUIRED");
  return {
    agent_name: MANNERS_AGENT_NAME,
    response_engine: { type: "custom-llm", llm_websocket_url: callback },
    language: ["en-US", "ru-RU", "es-ES"],
    data_storage_setting: "basic_attributes_only",
    contact_memory_config: { enable_read: false, enable_update: false },
    opt_in_signed_url: false,
    end_call_after_silence_ms: 600_000,
    post_call_analysis_model: "gpt-5.6-terra",
    pii_config: { categories: [], mode: "post_call" },
    voice_id: RETELL_LAB_VOICE, fallback_voice_ids: [],
    enable_backchannel: true, backchannel_frequency: 0.5, backchannel_words: ["mhm", "okay"],
    max_call_duration_ms: 600_000, interruption_sensitivity: 0.65, responsiveness: 1,
    enable_dynamic_responsiveness: true, stt_mode: "fast",
    allow_user_dtmf: true, user_dtmf_options: {}, webhook_events: [],
  };
}
function canonical(value: unknown): string {
  const sort = (v: any): any => Array.isArray(v) ? v.map(sort) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])])) : v;
  return JSON.stringify(sort(value));
}
/** Pinned, Dev-only adapter: drift fails closed, never chooses/reconfigures a live agent. */
export class MannersRehearsalApi extends RetellEngineApi {
  constructor(private standCallback = engineCallbackBase,
    network?: ConstructorParameters<typeof RetellEngineApi>[1]) {
    super(standCallback, network, "C", "manners-v1");
    requireRehearsalDev();
  }
  override async inspectAgent(id: string) {
    requireRehearsalDev();
    if (id !== MANNERS_AGENT_ID) throw Error("MANNERS_AGENT_IDENTITY_MISMATCH");
    const expected = mannersAgentConfiguration(this.standCallback());
    const agent = await this.request(`/get-agent/${MANNERS_AGENT_ID}`);
    const metadata = new Set(["agent_id", "channel", "last_modification_timestamp", "version", "assigned_tags", "is_published"]);
    if (agent.agent_id !== MANNERS_AGENT_ID ||
      !Number.isInteger(agent.version) || agent.version < 0 ||
      (agent.pre_session_tools?.length ?? 0) || (agent.post_session_tools?.length ?? 0) ||
      Object.keys(agent).some(key => !Object.hasOwn(expected, key) && !metadata.has(key)) ||
      Object.entries(expected).some(([key, value]) => canonical(agent[key]) !== canonical(value)))
      throw Error("MANNERS_AGENT_CONFIGURATION_CHANGED_NO_FALLBACK");
    return { id: MANNERS_AGENT_ID, version: agent.version as number, model: "gpt-6-sol", voice: RETELL_LAB_VOICE };
  }
  override async ensureAgent() {
    requireRehearsalDev();
    return this.inspectAgent(MANNERS_AGENT_ID);
  }
}
