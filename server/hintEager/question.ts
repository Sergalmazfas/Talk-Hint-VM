import { isQuestionOrActionRequest } from "../waitState";

/** Bounded per-call pending question. Capture synchronously, not after an old
 * cancelled model response resolves. A new real question/subject supersedes it. */
export class PendingHintQuestion {
  private pending?: { text: string; at: number };
  clear() { this.pending = undefined; }
  apply(text: string, now: number) {
    const previous = this.pending;
    if (previous && now - previous.at > 30_000) this.clear();
    const connector = /^(?:and|or|also)\b/i.test(text);
    // WaitState broadly matches "read" as an action request, but the guest
    // announcing THEIR read-back does not answer/replace their earlier question.
    const readback = /^(?:i['’]ll|let me)\s+read\b/i.test(text) && !text.includes("?");
    const fragment = !isQuestionOrActionRequest(text) &&
      /^(?:(?:before|so|then|just|okay|ok|thanks|thank you)\b|(?:i['’]ll|let me)\s+read\b|[a-z])/.test(text);
    const continuation = text.split(/\s+/).length <= 18 && (connector || fragment || readback) &&
      !/\b(actually|instead|correction|never mind|forget that|rather)\b/i.test(text);
    if (this.pending && continuation && text !== this.pending.text) {
      return { text: `${this.pending.text}\nGuest continuation (NOT an owner answer): ${text}`, carried: true };
    }
    if (isQuestionOrActionRequest(text)) this.pending = { text, at: now };
    else if (this.pending && text !== this.pending.text) this.clear();
    return { text, carried: false };
  }
}
