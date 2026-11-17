/** Explicit provisioning only. No web calls, model calls, phone APIs or agent updates. */
import { createHash } from "node:crypto";
import { Pool } from "pg";
import { AgataStore } from "../server/chat/agata/store";
import { AgataProvider } from "../server/chat/agata/provider";

async function main() {
  if (process.env.NODE_ENV !== "development" || !process.env.REPLIT_DEV_DOMAIN)
    throw Error("DEV_SETUP_ONLY");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  const provider = new AgataProvider();
  const katyaId = "agent_610e002220ebc2393cc95791be";
  const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const before = hash(await provider.api.request(`/get-agent/${katyaId}`));
  try {
    const target = process.argv[2] ?? `https://${process.env.REPLIT_DEV_DOMAIN}`;
    if (target !== `https://${process.env.REPLIT_DEV_DOMAIN}` && target !== "https://talkhint.app")
      throw Error("AGATA_SETUP_ORIGIN_REJECTED");
    const result = await provider.setup(new AgataStore(pool), target);
    const after = hash(await provider.api.request(`/get-agent/${katyaId}`));
    if (before !== after) throw Error("KATYA_READBACK_CHANGED_STOP");
    console.log(JSON.stringify({ agentId: result.agentId, configuration: result.configuration,
      katyaUnchanged: true, paidCallsCreated: 0, environment: "development" }));
  } finally { await pool.end(); }
}
main().catch(e => { console.error(JSON.stringify({error:e?.code ?? e?.operation ?? "AGATA_SETUP_FAILED",
  status:typeof e?.status==="number"?e.status:undefined}));process.exitCode=1; });
