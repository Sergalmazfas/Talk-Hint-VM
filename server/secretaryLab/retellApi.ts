import WebSocket from "ws";

export const RETELL_LAB_AGENT = "TalkHint Secretary Lab — Retell Dev";
export const RETELL_LAB_MODEL = "gpt-6.1-sol";
export const RETELL_LAB_VOICE = "retell-Merritt";
export const RETELL_PROMPT_VARIABLE = "{{talkhint_instructions}}";
const API = "https://api.retellai.com";
export interface RetellNetwork {
  fetch: typeof fetch;
  socket(url: string, headers: Record<string, string>): WebSocket;
}
const operations = new Set(["list_agents", "get_agent", "get_llm", "create_agent", "create_llm",
  "update_agent", "create_web_call", "register_phone_call", "get_call", "stop_call", "unknown_operation"]);
const failureReasons = new Set(["invalid_request", "authentication_failed", "payment_required",
  "permission_denied", "not_found", "invalid_parameters", "rate_limited", "provider_error",
  "credentials_missing", "network_error", "invalid_response", "incomplete_list", "unknown_error"]);
function operationFor(path: string): string {
  const endpoint = path.split("?")[0];
  const fixed: Record<string, string> = {
    "/v2/list-agents": "list_agents", "/create-agent": "create_agent",
    "/create-retell-llm": "create_llm", "/v3/create-web-call": "create_web_call",
    "/v2/register-phone-call": "register_phone_call",
  };
  if (Object.hasOwn(fixed, endpoint)) return fixed[endpoint];
  for (const [prefix, operation] of [
    ["/get-agent/", "get_agent"], ["/get-retell-llm/", "get_llm"], ["/update-agent/", "update_agent"],
    ["/v2/get-call/", "get_call"], ["/v2/stop-call/", "stop_call"],
  ]) if (endpoint.startsWith(prefix) && endpoint.length > prefix.length) return operation;
  return "unknown_operation";
}
export class RetellApiError extends Error {
  constructor(public status: number, message: string,
    public operation = "unknown_operation", public reason = "unknown_error") { super(message); }
}
/** Re-allowlist at the diagnostic boundary; never expose messages, paths or response bodies. */
export function retellFailure(error: unknown) {
  if (!(error instanceof RetellApiError)) return undefined;
  return {
    operation: operations.has(error.operation) ? error.operation : "unknown_operation",
    reason: failureReasons.has(error.reason) ? error.reason : "unknown_error",
  };
}
export class RetellApi {
  constructor(private net: RetellNetwork = {
    fetch, socket: (url, headers) => new WebSocket(url, { headers, maxPayload: 128 * 1024 }),
  }) {}
  async request(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<any> {
    const operation = operationFor(path);
    const key = process.env.RETELL_API_KEY;
    if (!key) throw new RetellApiError(409, "Retell: RETELL_API_KEY не настроен", operation, "credentials_missing");
    let response: Response;
    try {
      response = await this.net.fetch(API + path, {
        method, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json",
          "X-Retell-Client-JS-SDK-Version": "3.0.3" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15_000), redirect: "error",
      });
    } catch { throw new RetellApiError(503, "Retell: сетевой таймаут. Автоматический повтор создания запрещён.", operation, "network_error"); }
    if (!response.ok) {
      const labels: Record<number, string> = {
        400: "конфигурация/API отклонены; требуется проверка совместимости",
        401: "ключ недействителен или отозван; обновите RETELL_API_KEY через Secrets",
        402: "недостаточно средств или требуется оплата в Retell",
        403: "недостаточно прав ключа (Agent, Call или History)",
        404: "объект Retell не найден",
        422: "Retell не принял параметры",
        429: "лимит одновременных сессий или запросов Retell",
      };
      const reasons: Record<number, string> = {
        400: "invalid_request", 401: "authentication_failed", 402: "payment_required",
        403: "permission_denied", 404: "not_found", 422: "invalid_parameters", 429: "rate_limited",
      };
      // Never relay arbitrary provider bodies: they may echo credentials or prompt data.
      throw new RetellApiError(response.status, `Retell HTTP ${response.status}: ${labels[response.status] ?? "ошибка сервиса"}`,
        operation, reasons[response.status] ?? "provider_error");
    }
    if (response.status === 204) return {};
    const text = await response.text();
    if (!text) return {};
    try { return JSON.parse(text); } catch { throw new RetellApiError(503, "Retell: некорректный ответ API", operation, "invalid_response"); }
  }
  monitor(callId: string) {
    return this.net.socket(`wss://api.retellai.com/v2/monitor-call/${encodeURIComponent(callId)}`, {
      Authorization: `Bearer ${process.env.RETELL_API_KEY}`,
    });
  }
  async listAgents() {
    const items: any[] = [];
    let pagination_key: string | undefined;
    const seen = new Set<string>();
    for (let page = 0; page < 20; page++) {
      const params = new URLSearchParams({ limit: "100", ...(pagination_key ? { pagination_key } : {}) });
      const data = await this.request(`/v2/list-agents?${params}`, {
        // Retell's StringFilter requires its discriminator, even though the
        // prose documentation example omits it. Missing type returns HTTP 400.
        filter_criteria: { channel: { type: "string", op: "eq", value: "voice" } },
      });
      if (!Array.isArray(data.items) || typeof data.has_more !== "boolean")
        throw new RetellApiError(503, "Retell: несовместимый формат списка агентов", "list_agents", "invalid_response");
      items.push(...data.items);
      if (!data.has_more) return items;
      if (typeof data.pagination_key !== "string" || !data.pagination_key || seen.has(data.pagination_key)) break;
      seen.add(data.pagination_key);
      pagination_key = data.pagination_key;
    }
    throw new RetellApiError(503, "Retell: неполный список агентов; создание дубликата запрещено", "list_agents", "incomplete_list");
  }
  async inspectAgent(id: string) {
    const agent = await this.request(`/get-agent/${encodeURIComponent(id)}`);
    const llmId = agent.response_engine?.type === "retell-llm" && agent.response_engine.llm_id;
    if (!llmId) throw new RetellApiError(409, "Retell: стенд должен использовать отдельный Retell LLM");
    const llm = await this.request(`/get-retell-llm/${encodeURIComponent(llmId)}`);
    const config = llm.model_config;
    if (agent.agent_name !== RETELL_LAB_AGENT || agent.voice_id !== RETELL_LAB_VOICE ||
        agent.data_storage_setting !== "basic_attributes_only" ||
        agent.max_call_duration_ms !== 300_000 ||
        agent.interruption_sensitivity !== 0.9 ||
        agent.enable_backchannel !== false ||
        agent.contact_memory_config?.enable_read !== false ||
        agent.contact_memory_config?.enable_update !== false ||
        agent.webhook_events?.length !== 0 ||
        agent.pre_session_tools?.length || agent.post_session_tools?.length ||
        agent.fallback_voice_ids?.length ||
        !Array.isArray(agent.language) ||
        ["en-US", "ru-RU", "es-ES"].some(lang => !agent.language.includes(lang)) ||
        config?.type !== "cascading" || config.primary?.model !== RETELL_LAB_MODEL || config.backup ||
        llm.general_prompt !== RETELL_PROMPT_VARIABLE ||
        llm.general_tools?.length || llm.states?.length || llm.mcps?.length || llm.knowledge_base_ids?.length) {
      throw new RetellApiError(409, "Retell: конфигурация стенда отличается от проверенной. Подмена модели, инструментов или хранения запрещена.");
    }
    return { id: agent.agent_id as string, version: agent.version as number,
      model: config.primary.model as string, voice: agent.voice_id as string };
  }
  /** Explicit setup only; never edits existing customer agents, keys, numbers or webhooks. */
  async ensureAgent() {
    const matches = (await this.listAgents()).filter(agent => agent.agent_name === RETELL_LAB_AGENT);
    if (matches.length > 1) throw new RetellApiError(409, "Retell: несколько стендов с одинаковым именем; выберите вручную");
    if (matches.length === 1) return this.inspectAgent(matches[0].agent_id);
    const llm = await this.request("/create-retell-llm", {
      model_config: { type: "cascading", primary: { model: RETELL_LAB_MODEL, tier: "standard" }, backup: null },
      general_prompt: RETELL_PROMPT_VARIABLE, general_tools: [], states: [],
      start_speaker: "agent", begin_message: null,
    });
    if (typeof llm.llm_id !== "string") throw new RetellApiError(503, "Retell: создание LLM не подтверждено");
    const agent = await this.request("/create-agent", {
      agent_name: RETELL_LAB_AGENT, response_engine: { type: "retell-llm", llm_id: llm.llm_id },
      voice_id: RETELL_LAB_VOICE, language: ["en-US", "ru-RU", "es-ES"],
      interruption_sensitivity: 0.9, responsiveness: 1, enable_backchannel: false,
      data_storage_setting: "basic_attributes_only", max_call_duration_ms: 300_000,
      end_call_after_silence_ms: 300_000, webhook_events: [], fallback_voice_ids: [],
      contact_memory_config: { enable_read: false, enable_update: false },
    });
    if (typeof agent.agent_id !== "string") throw new RetellApiError(503, "Retell: создание агента не подтверждено");
    return this.inspectAgent(agent.agent_id);
  }
}
