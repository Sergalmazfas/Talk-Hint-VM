/** Read-only, no credentials/connection IDs/response bodies in output. */
import { ReplitConnectors } from "@replit/connectors-sdk";
import { mkdirSync, writeFileSync } from "node:fs";
if (process.env.REPLIT_DEPLOYMENT === "1") throw Error("DEV_DIAGNOSTIC_ONLY");
const result: any = { environment: "development", auth: "ReplitConnectors SDK identity + github-source-control OAuth",
  tokenRead: false, writes: 0, connections: [] };
const sdk = new ReplitConnectors();
try {
  const connections = await sdk.listConnections({ connector_names: "github-source-control" });
  result.count = connections.length;
  for (const connection of connections) {
    const r = await sdk.proxy("github-source-control", "/repos/Sergalmazfas/Talk-Hint-VM",
      { method: "GET", connectionId: connection.id });
    const row: any = { status: r.status };
    if (r.ok) {
      const body: any = await r.json();
      row.repoMatch = body.full_name?.toLowerCase() === "sergalmazfas/talk-hint-vm";
      row.push = body.permissions?.push === true;
    }
    result.connections.push(row);
  }
} catch { result.error = "SDK_DISCOVERY_OR_REPO_GET_FAILED"; }
mkdirSync("generated-artifacts/mint-step6", { recursive: true });
writeFileSync("generated-artifacts/mint-step6/github-readonly.json", JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
