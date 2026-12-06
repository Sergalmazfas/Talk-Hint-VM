import { randomUUID } from "node:crypto";
import { parseHintCard, type HintProvider } from "../liveHint/policy";
import { normalizeSuggestion } from "../hintShape";
import { brainFor, type Brain } from "./brains";
import type { Charge } from "./budget";
import { changedMeaning, clearMeaning, eagerPrompt, key, models } from "./policy";

type Deps = { context: () => string; emit: (e: any) => void; reserve: (id: string) => Promise<void>;
  settle: (id: string, c: Charge) => Promise<void>; translateEnabled?: () => boolean;
  enabled?: () => boolean;
  brain?: Brain; now?: () => number };
type Job = { id: string; epoch: number; text: string; abort: AbortController; raw: string; sent: string;
  started: number; final: boolean; checkAllowed: boolean; blockedHints: string[]; finished?: boolean };
/** Same state machine, prompt, validation, presentation and accounting for BOTH models.
 * Flux owns turns; no separate silence timer or audio recognition. */
export class SharedHintSession {
  readonly eager = true;
  readonly events: any[] = [];
  private closed = false;
  private epoch = 0;
  private turn = -1;
  private serial = 2_000_000;
  private utteranceId = 0;
  private current?: Job;
  private latest = "";
  private pending?: ReturnType<typeof setTimeout>;
  private speculative = 0;
  private total = 0;
  private lastLaunch = -Infinity;
  private unanswered = new Set<string>();
  private spokenSinceHint = false;
  private checkUsed = false;
  private lastDisplay = "";
  private readonly brain: Brain;
  private tasks = new Set<Promise<void>>();
  private queued?: { text: string; final: boolean };
  constructor(readonly callSid: string, readonly provider: HintProvider, private deps: Deps) {
    this.brain = deps.brain ?? brainFor(provider);
  }
  private now() { return this.deps.now?.() ?? Date.now(); }
  private audit(e: any) { const row = { at: this.now(), provider: this.provider, ...e };
    this.events.push(row); if (this.events.length > 1200) this.events.shift(); }
  append(_audio: Buffer) { /* Deliberately NO audio fork: shared Flux text only. */ }
  ownerText(text: string) {
    if (!key(text)) return;
    // Actual speech, not displaying/ACK-ing a hint, arms the reply boundary.
    this.spokenSinceHint = true;
    this.audit({ stage: "owner_spoke" });
  }
  flux(event: string, text: string, turnIndex?: number) {
    if (this.closed || this.deps.enabled?.() === false) { this.invalidate("hints_disabled"); return; }
    if (event === "TurnResumed") {
      clearTimeout(this.pending); this.invalidate("TurnResumed"); this.latest = text; return;
    }
    if (!["StartOfTurn", "Update", "EagerEndOfTurn", "EndOfTurn"].includes(event)) return;
    // Flux emits empty Updates carrying the NEXT turn_index during silence.
    // Those are NOT a new guest utterance and must not cancel a valid response.
    if (event !== "StartOfTurn" && !text.trim()) return;
    const nextTurn = Number.isInteger(turnIndex) ? turnIndex! : this.turn;
    if (event === "StartOfTurn" || nextTurn !== this.turn) {
      if (nextTurn === this.turn && event !== "StartOfTurn") return;
      clearTimeout(this.pending); this.invalidate("new_turn"); this.turn = nextTurn;
      this.utteranceId = ++this.serial; this.latest = ""; this.speculative = 0;
      // Only a new guest turn AFTER real owner speech can release unanswered hints.
      if (this.spokenSinceHint) { this.unanswered.clear(); this.spokenSinceHint = false; }
    }
    if (!text.trim()) return;
    if (!this.utteranceId) this.utteranceId = ++this.serial;
    this.audit({ stage: "flux", event, turnIndex: this.turn });
    this.latest = text;
    if (this.current && changedMeaning(this.current.text, text)) this.invalidate("meaning_changed");
    if (event === "Update") {
      if (!clearMeaning(text) || this.current || this.speculative >= 3 || this.now() - this.lastLaunch < 750) return;
      clearTimeout(this.pending);
      this.pending = setTimeout(() => {
        if (!this.closed && !this.current) void this.launch(this.latest, false);
      }, 160);
      return;
    }
    if (event === "StartOfTurn") return;
    clearTimeout(this.pending);
    if (this.current) {
      if (event === "EndOfTurn") this.current.final = true;
      return;
    }
    if (event === "EndOfTurn" || this.speculative < 3) void this.launch(text, event === "EndOfTurn");
  }
  private invalidate(reason: string) {
    const job = this.current;
    this.current = undefined; this.epoch++;
    if (!job) return;
    if (!job.finished) {
      job.abort.abort();
      this.audit({ stage: "request_cancelled", attemptId: job.id, reason, epoch: job.epoch });
    }
    if (job.sent && !this.closed) this.deps.emit({ type: "hint_invalidated", provider: this.provider, callSid: this.callSid,
      epoch: this.epoch, utteranceId: this.utteranceId, retainUntilReplacement: true, contractVersion: 2 });
  }
  private options(raw: string, final: boolean) {
    if (final) return parseHintCard(raw).options;
    const options: { en: string; translation: string }[] = [];
    const rx = /"en"\s*:\s*"((?:[^"\\]|\\.)*)("?)/g;
    let match;
    while ((match = rx.exec(raw)) && options.length < 2) {
      let en: string; try { en = JSON.parse(`"${match[1]}"`); } catch { continue; }
      if (!match[2]) en = en.replace(/\S+$/, "").trimEnd();
      if (en.split(/\s+/).length < 2 || en.split(/\s+/).length > 6 || /[А-Яа-яЁё\[\]{}]/.test(en)) continue;
      options.push({ en, translation: "" });
    }
    return options;
  }
  private deliver(job: Job, final: boolean) {
    if (this.closed || this.current !== job || job.abort.signal.aborted) return;
    if (this.deps.enabled?.() === false) { this.invalidate("hints_disabled"); return; }
    let options;
    try { options = this.options(job.raw, final); } catch {
      this.audit({ stage: "card_rejected", reason: "schema", attemptId: job.id }); return;
    }
    if (!options.length) return;
    for (const o of options) {
      const k = key(o.en), check = /\blet me (check|verify|confirm) that\b/i.test(o.en);
      const duplicate = job.blockedHints.some(h => h === k || (!final && h.startsWith(k)));
      const reusedCheck = !job.checkAllowed && (check || "let me check that".startsWith(k));
      if (duplicate || reusedCheck) {
        this.audit({ stage: "duplicate_suppressed", text: o.en, attemptId: job.id }); return;
      }
    }
    const compatible = options.length === 2
      ? normalizeSuggestion({ type: "CHOICE", options: options.map((o, i) => ({ ...o, label: i ? "B" : "A" })) },
        { translateEnabled: this.deps.translateEnabled?.() ?? true, stripPreamble: (s: string) => s })
      : { type: "SAY", ...options[0] };
    if (!compatible) return;
    const signature = JSON.stringify(compatible);
    if (job.sent === signature) return;
    const first = !job.sent;
    if (first && this.lastDisplay) this.audit({ stage: "card_replaced", attemptId: job.id });
    job.sent = signature; this.lastDisplay = signature;
    const frame: any = { ...compatible, type: "suggestion", hintType: compatible.type,
      translation: this.deps.translateEnabled?.() === false ? "" : compatible.translation,
      provider: this.provider, model: models[this.provider], callSid: this.callSid,
      sourceTurnIndex: this.turn,
      utteranceId: this.utteranceId, epoch: job.epoch, hintId: job.id,
      hintRevision: this.events.filter(e => e.stage === "card_sent" && e.attemptId === job.id).length + 1,
      englishComplete: final || (job.raw.match(/"en"\s*:\s*"(?:[^"\\]|\\.)*"/g)?.length ?? 0) >= options.length,
      hintPhase: final ? "final" : "streaming", contractVersion: 2 };
    this.deps.emit(frame);
    this.audit({ stage: "card_sent", attemptId: job.id, utteranceId: this.utteranceId, epoch: job.epoch,
      text: compatible.en, phase: frame.hintPhase, hintRevision: frame.hintRevision, first,
      requestToCardMs: this.now() - job.started, phoneLatencyMs: null });
    for (const o of options) {
      this.unanswered.add(key(o.en));
      if (/let me (check|verify|confirm) that/i.test(o.en)) this.checkUsed = true;
    }
  }
  private launch(text: string, final: boolean) {
    if (this.tasks.size >= 2) { this.queued = { text, final }; return; }
    const task = this.run(text, final).finally(() => {
      this.tasks.delete(task);
      const q = this.queued; this.queued = undefined;
      if (q && !this.closed) this.launch(q.text, q.final);
    });
    this.tasks.add(task);
  }
  private async run(text: string, final: boolean) {
    if (this.closed || this.current || this.total >= 100) return;
    if (!final) this.speculative++;
    this.total++; this.lastLaunch = this.now();
    const job: Job = { id: randomUUID(), epoch: ++this.epoch, text, abort: new AbortController(),
      raw: "", sent: "", started: this.now(), final, checkAllowed: !this.checkUsed,
      blockedHints: Array.from(this.unanswered) };
    this.current = job;
    const timer = setTimeout(() => job.abort.abort(), 15_000);
    this.audit({ stage: "request_started", attemptId: job.id, epoch: job.epoch, speculative: !final });
    try {
      await this.deps.reserve(job.id);
      if (job.abort.signal.aborted || this.closed) {
        await this.deps.settle(job.id, { microUsd: 0, estimated: false, model: models[this.provider], cancelled: true });
        return;
      }
      const result = await this.brain({ system: eagerPrompt(this.deps.context(), Array.from(this.unanswered), this.checkUsed),
        text, signal: job.abort.signal, delta: d => { job.raw += d; this.deliver(job, false); } });
      job.finished = true;
      await this.deps.settle(job.id, result.charge);
      this.audit({ stage: "request_settled", attemptId: job.id, ...result.charge, error: result.error });
      if (result.completed) { job.raw = result.raw; this.deliver(job, true); }
      else if (this.current === job && !this.closed) this.deps.emit({ type: "hint_provider_error",
        provider: this.provider, callSid: this.callSid, code: "HINT_GENERATION_INCOMPLETE" });
    } catch {
      this.audit({ stage: "request_refused", attemptId: job.id });
      if (!this.closed && this.current === job) this.deps.emit({ type: "hint_provider_error",
        provider: this.provider, callSid: this.callSid, code: "HINT_GENERATION_UNAVAILABLE" });
    } finally { clearTimeout(timer); }
  }
  stop() { this.closed = true; this.queued = undefined; clearTimeout(this.pending); this.invalidate("call_ended"); }
  async drain() { await Promise.all(Array.from(this.tasks)); }
}
