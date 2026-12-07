import { usablePhoneContext, type PhoneContext } from "../chat/context";
/** Ephemeral, current voice only. Never use profile/chat-history GPS as today's location. */
export class VoicePhoneContexts {
  private entries = new Map<string, { conversation: string; context: PhoneContext }>();
  put(user: string, conversation: string, session: string, context: PhoneContext) {
    this.get(user, conversation, session);
    this.entries.set(`${user}:${session}`, { conversation, context });
  }
  get(user: string, conversation: string, session: string, now = Date.now()) {
    for (const [key, row] of Array.from(this.entries))
      if (!usablePhoneContext(row.context, now)?.location) this.entries.delete(key);
    const row = this.entries.get(`${user}:${session}`);
    return row?.conversation === conversation ? usablePhoneContext(row.context, now) : undefined;
  }
}
export const voicePhoneContexts = new VoicePhoneContexts();
