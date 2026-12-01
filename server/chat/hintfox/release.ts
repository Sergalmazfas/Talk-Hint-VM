import { readFile } from "node:fs/promises";
import { z } from "zod";
import { digest } from "../agata/policy";
import { requireDev } from "./policy";

const receipt = z.object({
  enabled: z.literal(true), iosResultSha256: z.string().regex(/^[a-f0-9]{64}$/),
  smoke: z.object({ passed: z.literal(true), model: z.literal("gpt-live-1.1"), voice: z.literal("marin"),
    iosResultSha256: z.string(), totalBoundMicroUsd: z.number().int().min(1).max(3_000_000),
    providerSeconds: z.number().finite().min(0).max(320), unknownSpend: z.literal(false),
    completedAt: z.string().datetime(), tariffVerifiedAt: z.string().datetime() }).strict(),
}).strict();

/** No network. Missing/stale native validation or smoke always keeps the orb off. */
export async function releaseReady(read = (p: string) => readFile(p, "utf8")) {
  try {
    requireDev();
    const native = await read("tasks/ios/008.result.md");
    if (!native.includes("HINTFOX_008_VALIDATION=PASS") || !native.includes("validate-native.sh: PASS")) return false;
    const r = receipt.parse(JSON.parse(await read("generated-artifacts/hintfox/release.json")));
    return r.iosResultSha256 === digest(native) && r.smoke.iosResultSha256 === r.iosResultSha256;
  } catch { return false; }
}
