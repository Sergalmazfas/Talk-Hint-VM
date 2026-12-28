import { openingDecision, departmentGreeting } from "./openingDecision";
import { humanOpening, machineOpening } from "./opening";
import { menuChoices } from "./ivr";
export type NoHumanReason = "voicemail_skip" | "no_human_20s" | "no_speech_45s";
/** Per telephone connection, not per app session. ASR repetition is not progress. */
export class PhoneLineGuard {
  private timer?: ReturnType<typeof setTimeout>;
  private vmTimer?: ReturnType<typeof setTimeout>;
  private finished = false;
  private menus = new Set<string>();
  private heardSpeech = false;
  private attemptedMenu = false;
  private ivr = false;
  private lastIvrSpeech = "";
  evidence?: { rule: string; phrase: string; at: string };
  voicemail = false;
  constructor(private skip: boolean, private end: (reason: NoHumanReason) => void) {
    this.arm("no_speech_45s", 45_000);
  }
  progress(menu: string) {
    if (!this.heardSpeech || !menu || this.menus.has(menu)) return;
    this.attemptedMenu = true;
    this.menus.add(menu);
    this.arm();
  }
  private arm(reason: NoHumanReason = "no_human_20s", ms = 20_000) {
    if (this.finished) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finish(reason), ms);
    this.timer.unref();
  }
  observe(text: string, human: boolean, final = false) {
    if (this.finished) return;
    if (!text.trim()) return; // Empty transcript / ringing is not first speech.
    if (!this.heardSpeech) { this.heardSpeech = true; this.arm(); }
    // A recognized menu must get its first navigation attempt before the
    // no-human countdown. The existing overall telephone limit still applies.
    const decision = openingDecision(text, { ivr: this.ivr });
    this.ivr ||= menuChoices(text).length > 0;
    this.evidence = { rule: decision.reason, phrase: text.slice(-1000), at: new Date().toISOString() };
    // A new/extended announcement after a digit is progress through a menu,
    // not twenty seconds of silence. Exact repeated ASR never refreshes it.
    if (this.ivr && this.attemptedMenu && decision.action === "listen" && text !== this.lastIvrSpeech) this.arm();
    if (this.ivr) this.lastIvrSpeech = text;
    if (!this.attemptedMenu && menuChoices(text).length && decision.action === "listen") {
      if (this.timer) clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (decision.action === "voicemail") {
      if (!this.voicemail && !this.timer) this.arm();
      this.voicemail = true;
      if (this.skip && !this.vmTimer) {
        this.vmTimer = setTimeout(() => this.finish("voicemail_skip"), 1500);
        this.vmTimer.unref();
      }
    } else {
      // A continued menu/human invalidates a previously armed voicemail timer.
      this.voicemail = false;
      if (this.vmTimer) clearTimeout(this.vmTimer);
      this.vmTimer = undefined;
      if (human && (departmentGreeting(text) || !machineOpening(text)) && (final || humanOpening(text))) {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        this.ivr = false;
      }
    }
  }
  private finish(reason: NoHumanReason) {
    if (this.finished) return;
    this.close(); this.end(reason);
  }
  close() {
    this.finished = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.vmTimer) clearTimeout(this.vmTimer);
  }
}
