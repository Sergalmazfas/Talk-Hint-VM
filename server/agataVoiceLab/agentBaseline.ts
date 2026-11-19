import { digest } from "../chat/agata/policy";
import { publishedBaseline } from "./baseline";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
  return value;
}
function normalized(key: string, value: unknown): unknown {
  if (key === "post_call_analysis_model") return value ?? null;
  if (key === "post_call_analysis_data") return value ?? [];
  return value;
}

/** Historical raw response hash is evidence, not a runtime configuration guard.
 * Only optional disabled analysis fields accept missing/null/empty equivalence.
 * Required settings, array order and nested settings remain exact.
 */
export function inspectAgentBaseline(agent: Record<string, unknown>) {
  const changed = Object.entries(publishedBaseline.configuration).filter(([key, expected]) =>
    JSON.stringify(canonical(normalized(key, agent[key]))) !==
    JSON.stringify(canonical(normalized(key, expected)))).map(([key]) => key);
  if (agent.agent_id !== publishedBaseline.agentId) changed.push("agent_id");
  for (const key of ["pre_session_tools", "post_session_tools"]) {
    if (agent[key] != null && (!Array.isArray(agent[key]) || (agent[key] as unknown[]).length))
      changed.push(key);
  }
  return {
    matches: changed.length === 0, changed,
    rawHash: digest(JSON.stringify(agent)), historicalRawHash: publishedBaseline.configHash,
  };
}
