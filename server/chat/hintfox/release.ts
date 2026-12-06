import { hintFoxEnvironment } from "./policy";

/** No rollout/file/paid-smoke gates. Authorization and API keys are checked by runtime.
 * The optional reader is retained for callers/tests of the old release API; never used. */
export async function releaseReady(_read?: (p: string) => Promise<string>) {
  try { hintFoxEnvironment(); return true; } catch { return false; }
}
