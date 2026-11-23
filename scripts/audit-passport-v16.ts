/** Read-only evidence collection; no model, database, settings or write tools. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const root = "generated-artifacts/passport-v16-2026-11-23";
const origin = process.argv.find(a => a.startsWith("--origin="))?.slice(9);
if (origin !== "https://talkhint.app") throw Error("EXPLICIT_VERIFIED_ORIGIN_REQUIRED");
await mkdir(`${root}/evidence`, { recursive: true });
const save = async (name: string, value: unknown) => writeFile(`${root}/evidence/${name}`, JSON.stringify(value, null, 2));
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const response = await fetch(`${origin}/api/build`, { redirect: "error", signal: AbortSignal.timeout(30000) });
const build = await response.json();
await save("production-build.json", { at: new Date().toISOString(), http: response.status, body: build });
if (!response.ok) throw Error("BUILD_UNAVAILABLE");
const ids = ["DOC-TALKHINT-PRODUCT-PASSPORT", "DOC-TEAM-HEAD06"];
const reads = [];
for (const documentId of ids) {
  const r = await fetch(`${origin}/api/product-crew/mcp`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { "Content-Type": "application/json", "x-api-key": process.env.PRODUCT_CREW_KEY ?? "" },
    body: JSON.stringify({ jsonrpc: "2.0", id: documentId, method: "tools/call",
      params: { name: "get_document", arguments: { documentId } } }),
  });
  const wire = await r.json();
  const doc = wire?.result?.structuredContent?.result ?? (() => {
    try { return JSON.parse(wire.result.content[0].text); } catch { return null; }
  })();
  const ok = r.ok && !wire?.result?.isError && doc?.id === documentId && typeof doc.text === "string";
  reads.push({ id: documentId, ok, http: r.status, revision: doc?.revision, updatedAt: doc?.updatedAt,
    at: new Date().toISOString(), sha256: ok ? sha(doc.text) : null });
  if (ok) await save(`${documentId}.json`, doc);
}
await save("reads.json", reads);
if (reads.some(r => !r.ok)) throw Error("CANONICAL_SOURCE_UNAVAILABLE");
await save("source-status.json", {
  productionBase: execFileSync("git", ["rev-parse", "65a6e268"], { encoding: "utf8" }).trim(),
  devHead: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  productionEnvMetadata: { source: "viewEnvVars(type=env,environment=production)", envVars: {},
    limitation: "Filtered non-secret names were absent; not proof of DB controls or live provider configuration." },
  modelCalls: 0, writesToProduction: 0, newCountryWrites: 0, mails: 0, schemaDiffQueried: false,
});
const doc = JSON.parse(await readFile(`${root}/evidence/${ids[0]}.json`, "utf8"));
await writeFile(`${root}/passport-before.md`, doc.text);
console.log(JSON.stringify({ root, readOnly: true, build, reads: reads.map(({ sha256, ...r }) => r) }));
