/** Owner-authorized settings update. No calls, model requests or production DB access. */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { Pool } from "pg";
import { RetellApi, RetellApiError } from "../server/secretaryLab/retellApi";
import { AgataProvider } from "../server/chat/agata/provider";
import { AgataStore } from "../server/chat/agata/store";
import { agataConfiguration } from "../server/chat/agata/policy";

const canonical = (v: any): any => Array.isArray(v) ? v.map(canonical) :
  v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(canonical(v))).digest("hex");
async function main() {
  if (process.env.NODE_ENV !== "development" || !process.env.REPLIT_DEV_DOMAIN) throw Error("DEV_ONLY");
  const api = new RetellApi(), katya = "agent_610e002220ebc2393cc95791be";
  const receipt: any = { startedAt: new Date().toISOString(), katyaId: katya,
    hashAlgorithm: "SHA256 of recursively key-sorted full Get Agent JSON", agents: [], callsCreated: 0 };
  const before = await api.request(`/get-agent/${katya}`);
  receipt.katyaBeforeSha256 = hash(before);
  receipt.katyaSnapshot = { voice: before.voice_id, interruption: before.interruption_sensitivity,
    backchannel: before.enable_backchannel, responsiveness: before.responsiveness,
    lastModified: before.last_modification_timestamp };
  const file = "generated-artifacts/agata/analysis-disabled-isolation.json";
  await mkdir("generated-artifacts/agata", { recursive: true });
  await writeFile(file, JSON.stringify(receipt, null, 2));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  try {
    const targets = [
      { id: "agent_6f8afb862db703809271f93cf3", origin: `https://${process.env.REPLIT_DEV_DOMAIN}` },
      { id: "agent_569c05c9fe36156264e8ff2e1f", origin: "https://talkhint.app" },
    ];
    for (const target of targets) {
      const old = await api.request(`/get-agent/${target.id}`);
      if (target.id === katya || old.agent_name !== agataConfiguration(target.origin).agent_name)
        throw Error("AGATA_AGENT_SCOPE_REJECTED");
      await api.request(`/update-agent/${target.id}`,
        { post_call_analysis_model: null, post_call_analysis_data: [] }, "PATCH");
      const after = await api.request(`/get-agent/${target.id}`);
      if (after.post_call_analysis_model != null) throw Error("AGATA_ANALYSIS_NOT_DISABLED");
      const allowed = new Set(["post_call_analysis_model", "post_call_analysis_data", "last_modification_timestamp", "version", "is_published"]);
      const changed = [...new Set([...Object.keys(old), ...Object.keys(after)])]
        .filter(k => JSON.stringify(canonical(old[k])) !== JSON.stringify(canonical(after[k])));
      if (changed.some(k => !allowed.has(k))) throw Error("AGATA_UNEXPECTED_SETTINGS_CHANGE");
      await new AgataProvider(api).setup(new AgataStore(pool), target.origin);
      receipt.agents.push({ id: target.id, analysisModel: after.post_call_analysis_model ?? null,
        analysisData: after.post_call_analysis_data ?? null, changedFields: changed, version: after.version });
    }
  } finally {
    receipt.katyaAfterSha256 = hash(await api.request(`/get-agent/${katya}`));
    receipt.katyaUnchanged = receipt.katyaBeforeSha256 === receipt.katyaAfterSha256;
    receipt.finishedAt = new Date().toISOString();
    await writeFile(file, JSON.stringify(receipt, null, 2));
    await pool.end();
    console.log(JSON.stringify(receipt));
    if (!receipt.katyaUnchanged) throw Error("KATYA_CHANGED_STOP");
  }
}
main().catch(e => {
  console.error(JSON.stringify({ error: e instanceof RetellApiError ? e.reason : e.message,
    status: e instanceof RetellApiError ? e.status : undefined }));
  process.exitCode = 1;
});
