import { ChatError } from "./contracts";

// Owner-approved pilot on the published server. Set false + republish to close
// production voice again without removing conversations, budgets or Dev support.
export const CHAT_VOICE_PRODUCTION_OWNER_PILOT = true;

/** The existing sole-owner allowlist; being another admin is not sufficient. */
export function isChatVoiceOwner(email: unknown) {
  const owners = (process.env.BENCHMARK_ADMIN_EMAILS ?? "").split(",")
    .map(x => x.trim().toLowerCase()).filter(Boolean);
  return typeof email === "string" && owners.length === 1
    && owners[0] === email.trim().toLowerCase();
}

export function chatVoiceAvailable(owner: boolean, productionPilot = CHAT_VOICE_PRODUCTION_OWNER_PILOT) {
  return owner && (process.env.NODE_ENV !== "production" || productionPilot);
}

export function requireChatVoiceOwner(owner: boolean) {
  if (!owner) throw new ChatError("VOICE_OWNER_ONLY", 403);
  if (!chatVoiceAvailable(owner)) throw new ChatError("VOICE_DEV_ONLY", 403);
}
