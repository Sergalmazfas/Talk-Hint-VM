// Fixed production operator client. Default: read-only. No URL/key CLI override,
// redirects, cookie/session impersonation, model calls or blind write retries.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

const endpoint = "https://talkhint.app/api/product-crew/approved-682";
const root = "generated-artifacts/approved-682-launch";
export async function approved682Envelope() {
  const encoded = await readFile(new URL("./data/682-v2-bootstrap.json.gz.b64", import.meta.url), "utf8");
  const envelope = JSON.parse(gunzipSync(Buffer.from(encoded.trim(), "base64")));
  const { hash, ...data } = envelope;
  const canonical = JSON.stringify(data, (_k, v) => v && typeof v === "object" && !Array.isArray(v) ?
    Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  if (hash !== "3a5208720f63a1c428e24bb38ee3fc819cd32f5abe42f472af6ca7a0accba45f" ||
      createHash("sha256").update(canonical).digest("hex") !== hash)
    throw Error("APPROVED_ENVELOPE_CHANGED");
  return envelope;
}
export async function approved682Request(method, body, { fetcher = fetch, env = process.env } = {}) {
  const key = env.PRODUCT_CREW_KEY;
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{43,512}$/.test(key)) throw Error("OWNER_KEY_NOT_CONFIGURED");
  try {
    const response = await fetcher(endpoint, { method, redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(60000),
      headers: { "X-API-Key": key, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    if (text.includes(key) || text.length > 128000) throw Error("UNSAFE_RESPONSE");
    if (!response.ok) throw Error("REQUEST_NOT_CONFIRMED");
    return JSON.parse(text);
  } catch {
    // Never include raw errors, headers, response text or the credential.
    throw Error("APPROVED_682_UNCONFIRMED_READ_STATUS_NO_BLIND_RETRY");
  }
}
export async function approved682Main(args) {
  const action = args.find(a => ["--activate", "--disable"].includes(a))?.slice(2);
  const id = args.find(a => a.startsWith("--request-id="))?.slice(13);
  const allowed = new Set(["--activate", "--disable", "--owner-approved", "--status", ...(id ? [`--request-id=${id}`] : [])]);
  if (args.some(a => !allowed.has(a)) || args.filter(a => ["--activate", "--disable"].includes(a)).length > 1 ||
      action && (!args.includes("--owner-approved") || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id ?? "")))
    throw Error("USAGE: --status OR --activate|--disable --owner-approved --request-id=<UUID>");
  await mkdir(root, { recursive: true });
  const status = await approved682Request("GET");
  await writeFile(`${root}/status.json`, JSON.stringify(status, null, 2));
  if (!action) return status;
  const prior = status.receipts?.find(r => r.requestId === id);
  if (prior) {
    if (prior.action !== action) throw Error("REQUEST_ID_ACTION_CONFLICT");
    return { receipt: prior, status, replayed: true };
  }
  const intentPath = `${root}/${id}-intent.json`;
  try { await readFile(intentPath); throw Error("EXISTING_INTENT_READ_STATUS_NO_RETRY"); }
  catch (e) { if (e.code !== "ENOENT") throw e; }
  const body = { action, revision: status.revision, requestId: id };
  if (action === "activate") {
    body.envelope = await approved682Envelope();
  }
  await writeFile(intentPath, JSON.stringify(body, null, 2), { flag: "wx" });
  const result = await approved682Request("POST", body);
  await writeFile(`${root}/${id}-receipt.json`, JSON.stringify(result, null, 2));
  const readback = await approved682Request("GET");
  await writeFile(`${root}/status.json`, JSON.stringify(readback, null, 2));
  if (!readback.receipts?.some(r => r.requestId === id && r.action === action))
    throw Error("RECEIPT_READBACK_NOT_CONFIRMED");
  return { ...result, status: readback };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await approved682Main(process.argv.slice(2)), null, 2)); }
  catch { console.error("Операция 682@2 не подтверждена. Перечитать статус и квитанцию; автоматического повтора нет."); process.exitCode = 1; }
}
