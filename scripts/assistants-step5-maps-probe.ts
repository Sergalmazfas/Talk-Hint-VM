/** One owner-approved Dev preflight, part of the step5 TOTAL$3. No retry/credentials output. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mapsConfigured, mapsHeaders } from "../server/chat/mapsAuth";
const path = "generated-artifacts/assistants-step5/maps-probe.json";
async function main() {
  if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    process.env.ASSISTANTS_STEP5_PROBE !== "OWNER_APPROVED_SHARED_3_USD" || existsSync(path))
    throw Error("DEV_ONCE_OPT_IN_REQUIRED");
  mkdirSync("generated-artifacts/assistants-step5", { recursive: true });
  const out: any = { scope: "Dev synthetic public landmarks, Routes preflight",
    capMicroUsd: 3000000, estimatedMicroUsd: 50000, heldMicroUsd: 50000, requestSent: false };
  const save = () => writeFileSync(path, JSON.stringify(out, null, 2) + "\n"); save();
  try {
    if (!mapsConfigured()) throw Error("MAPS_NOT_CONFIGURED");
    const signal = AbortSignal.timeout(20000), auth = await mapsHeaders(signal);
    out.requestSent = true; save();
    const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST", redirect: "error", signal,
      headers: { "Content-Type": "application/json", ...auth, "X-Goog-FieldMask": "routes.distanceMeters,routes.duration" },
      body: JSON.stringify({ origin: { address: "O'Hare International Airport, Chicago, IL" },
        destination: { address: "Willis Tower, 233 S Wacker Dr, Chicago, IL" },
        travelMode: "DRIVE", routingPreference: "TRAFFIC_UNAWARE" }),
    });
    out.status = response.status;
    const data: any = await response.json();
    out.providerCode = data.error?.status;
    out.reasons = (data.error?.details ?? []).map((d: any) => ({
      reason: d.reason, service: d.metadata?.service,
    })).filter((d: any) => d.reason || d.service);
    out.distanceMeters = data.routes?.[0]?.distanceMeters;
    out.duration = data.routes?.[0]?.duration;
    out.pass = response.ok && Number.isFinite(out.distanceMeters) && out.distanceMeters > 0;
    if (!out.pass) out.failure = "ROUTES_PREFLIGHT_FAILED";
  } catch (e: any) {
    out.failure = typeof e.code === "string" ? e.code : ["MAPS_NOT_CONFIGURED"].includes(e.message) ? e.message : "MAPS_PREFLIGHT_UNAVAILABLE";
    out.unknown = out.requestSent;
    if (!out.requestSent) out.estimatedMicroUsd = 0;
  } finally { out.heldMicroUsd = 0; save(); console.log(JSON.stringify(out)); }
  if (!out.pass) process.exitCode = 1;
}
void main();
