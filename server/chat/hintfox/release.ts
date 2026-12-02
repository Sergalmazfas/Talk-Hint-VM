import { readFile } from "node:fs/promises";
import { z } from "zod";
import { digest } from "../agata/policy";
import { hintFoxEnvironment, productionPilotEnabled } from "./policy";
import smoke from "../../../docs/hintfox-dev-smoke-evidence.json";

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
    // Use the shared runtime detector: deployments may omit NODE_ENV.
    if (hintFoxEnvironment() === "production") {
      // The two production switches are an explicit owner's release attestation.
      // Evidence is versioned/bundled; never depends on an ignored Dev file.
      return productionPilotEnabled() && smoke.passed && smoke.paidAttempts === 1 &&
        smoke.model === "gpt-live-1.1" && smoke.voice === "marin" && !smoke.unknownSpend &&
        smoke.estimatedCostMicroUsd <= smoke.totalBoundMicroUsd && smoke.totalBoundMicroUsd <= 3_000_000 &&
        smoke.nativeValidation.exitCode === 0 && smoke.nativeValidation.failures === 0;
    }
    const native = await read("tasks/ios/008.result.md");
    // Mentions in a negative sentence/code quote are NOT a watcher result.
    if (!/^HINTFOX_008_VALIDATION=PASS\r?$/m.test(native) ||
        !/^validate-native\.sh: PASS\r?$/m.test(native)) return false;
    const r = receipt.parse(JSON.parse(await read("generated-artifacts/hintfox/release.json")));
    return r.iosResultSha256 === digest(native) && r.smoke.iosResultSha256 === r.iosResultSha256;
  } catch { return false; }
}
