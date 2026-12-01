/**
 * Shared native Live transport. No Retell/Twilio, tools, retry or model fallback.
 * Keep the established wire implementation; existing benches are untouched.
 * Product-specific prompts, budgets and audio routing belong to the caller.
 */
export { DevLiveClient as LiveTransport, type DevLiveConfig as LiveConfig,
  type LiveSocketFactory } from "../secretaryLab/devLiveClient";
