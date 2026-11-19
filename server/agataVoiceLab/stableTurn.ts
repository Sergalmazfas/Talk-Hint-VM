/** A response_required is Retell's turn boundary, but can be revised shortly
 * afterwards. B waits for a short quiet revision window before spending money.
 * Never guess sentence completeness from punctuation/language.
 */
export class StableTurnGate {
  private pending?: any;
  private timer?: ReturnType<typeof setTimeout>;
  private highest = 0;
  constructor(private deliver: (event: any) => void,
    private observe: (reason: string) => void, private quietMs = 350) {}
  push(event: any) {
    if (event.interaction_type === "response_required") {
      if (!Number.isSafeInteger(event.response_id) || event.response_id <= this.highest) return;
      this.highest = event.response_id;
      if (this.pending) this.observe("pending_response_revised");
      this.pending = structuredClone(event);
      this.arm();
      return;
    }
    if (this.pending && event.interaction_type === "update_only") {
      const incoming = event.transcript;
      const last = Array.isArray(incoming) ? incoming.at(-1) : undefined;
      if (event.turntaking === "user_turn" || last?.role === "user" &&
        JSON.stringify(incoming) !== JSON.stringify(this.pending.transcript)) {
        this.observe("pending_transcript_updated");
        // Wait for a new response_required, not a guessed final update_only.
        this.clear();
      }
    }
    this.deliver(event);
  }
  private arm() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const event = this.pending; this.pending = undefined;
      if (event) this.deliver(event);
    }, this.quietMs);
  }
  private clear() { clearTimeout(this.timer); this.pending = undefined; }
  dispose() { this.clear(); }
}
