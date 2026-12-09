import { randomUUID } from "node:crypto";
import { validHintEnglish, validKatHintEnglish, type HintProvider } from "../liveHint/policy";
import { normalizeSuggestion } from "../hintShape";
import { SuggestionDedupGuard } from "../hintDedup";
import { brainFor, type Brain } from "./brains";
import type { Charge } from "./budget";
import { sharedCard, katHintCard, cardReason, repairInstruction, katHintRepairInstruction } from "./card";
import { PendingHintQuestion } from "./question";
import { changedMeaning, clearMeaning, legacyChangedMeaning, legacyClearMeaning,
  eagerPrompt, legacyEagerPrompt, katHintPrompt, katHintFallbackEnabled, key, models, ownerDataQuestion } from "./policy";

type Deps = { context: () => string; emit: (e: any) => void; reserve: (id: string) => Promise<void>;
  settle: (id: string, c: Charge) => Promise<void>; progress?: (id: string, c: Charge) => Promise<void>;
  translateEnabled?: () => boolean; profile?: "before" | "short";
  enabled?: () => boolean;
  diagnostic?: (record: Record<string, unknown>) => Promise<void>;
  brain?: Brain; fallbackBrain?: Brain; now?: () => number };
type Job = { id: string; epoch: number; text: string; abort: AbortController; raw: string; sent: string;
  sourceText: string; revision: number; repairing: boolean; effective: HintProvider;
  requestId?: string; invalid?: string; started: number; final: boolean; checkAllowed: boolean; blockedHints: string[]; finished?: boolean };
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
  private ownerQuestions: string[] = [];
  private dedup = new SuggestionDedupGuard({ maxExemptionsPerQuestion: 0 });
  private checkUsed = false;
  private lastDisplay = "";
  private lastValid?: any;
  private question = new PendingHintQuestion();
  private readonly brain: Brain;
  private tasks = new Set<Promise<void>>();
  private progressWrites = new Set<Promise<void>>();
  private queued?: { text: string; final: boolean; turn: number };
  private katHintDeliveredIds = new Set<string>();
  private katHintFailures: { at: number; attemptId: string; turnIndex: number; reason: string }[] = [];
  constructor(readonly callSid: string, readonly provider: HintProvider, private deps: Deps) {
    this.brain = deps.brain ?? brainFor(provider);
    this.brain.prepare?.();
  }
  get katHintStats() {
    return {
      hintsGiven: this.katHintDeliveredIds.size,
      failuresCount: this.katHintFailures.length,
      failures: this.katHintFailures.slice(),
      fallbackEnabled: katHintFallbackEnabled(),
    };
  }
  private now() { return this.deps.now?.() ?? Date.now(); }
  private clearPending() { clearTimeout(this.pending); this.pending = undefined; }
  private audit(e: any) {
    if (e.stage === "flux" && e.event === "Update") return; // not 12+ log entries/second
    const row = { at: this.now(), provider: this.provider, ...e };
    this.events.push(row);
    if (this.events.length > 5000) {
      const firstFlux = this.events.findIndex(e => e.stage === "flux");
      this.events.splice(firstFlux < 0 ? 0 : firstFlux, 1); // keep receipts/revisions on long calls
    }
  }
  append(_audio: Buffer) { /* Deliberately NO audio fork: shared Flux text only. */ }
  ownerText(text: string) {
    if (!key(text)) return;
    // Actual speech, not displaying/ACK-ing a hint, arms the reply boundary.
    this.spokenSinceHint = true;
    this.question.clear();
    if (text.includes("?")) { this.ownerQuestions.push(text); this.ownerQuestions = this.ownerQuestions.slice(-12); }
    this.audit({ stage: "owner_spoke" });
  }
  flux(event: string, text: string, turnIndex?: number) {
    if (this.closed || this.deps.enabled?.() === false) { this.invalidate("hints_disabled"); return; }
    if (event === "TurnResumed") {
      this.clearPending(); this.invalidate("TurnResumed"); this.latest = text; return;
    }
    if (!["StartOfTurn", "Update", "EagerEndOfTurn", "EndOfTurn"].includes(event)) return;
    // Flux emits empty Updates carrying the NEXT turn_index during silence.
    // Those are NOT a new guest utterance and must not cancel a valid response.
    if (event !== "StartOfTurn" && !text.trim()) return;
    this.brain.prepare?.();
    const nextTurn = Number.isInteger(turnIndex) ? turnIndex! : this.turn;
    if (event === "StartOfTurn" || nextTurn !== this.turn) {
      if (nextTurn === this.turn && event !== "StartOfTurn") return;
      this.clearPending(); this.invalidate("new_turn"); this.turn = nextTurn;
      this.utteranceId = ++this.serial; this.latest = ""; this.speculative = 0;
      // Only a new guest turn AFTER real owner speech can release unanswered hints.
      if (this.spokenSinceHint) { this.unanswered.clear(); this.spokenSinceHint = false; }
    }
    if (!text.trim()) return;
    if (!this.utteranceId) this.utteranceId = ++this.serial;
    this.audit({ stage: "flux", event, turnIndex: this.turn });
    this.latest = text;
    const before = this.deps.profile === "before" || this.deps.profile === "short";
    if (this.current && (before ? legacyChangedMeaning : changedMeaning)(this.current.sourceText, text))
      this.invalidate("meaning_changed");
    if (event === "Update") {
      if (!(before ? legacyClearMeaning(text) : clearMeaning(text)) ||
        this.current || this.speculative >= 3 || this.now() - this.lastLaunch < (before ? 750 : 400)) return;
      // A trailing debounce starves on Flux's 80ms Updates. Keep the FIRST
      // stable-semantic timer; late meaning changes still invalidate the job.
      if (!before && this.pending) return;
      this.clearPending();
      this.pending = setTimeout(() => {
        this.pending = undefined;
        if (!this.closed && !this.current) void this.launch(this.latest, false);
      }, before ? 160 : 90);
      return;
    }
    if (event === "StartOfTurn") return;
    this.clearPending();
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
      this.audit({ stage: "request_cancelled", attemptId: job.requestId ?? job.id,
        parentHintId: job.id, reason, epoch: job.epoch });
    }
    if (job.sent && !this.closed) this.deps.emit({ type: "hint_invalidated", provider: this.provider, callSid: this.callSid,
      epoch: this.epoch, utteranceId: this.utteranceId, retainUntilReplacement: true, contractVersion: 2 });
  }
  private options(raw: string, final: boolean, effective: HintProvider) {
    if (final) {
      return effective === "katHint" ? katHintCard(raw).options : sharedCard(raw).options;
    }
    const checkEn = effective === "katHint" ? validKatHintEnglish : validHintEnglish;
    const options: { en: string; translation: string }[] = [];
    const rx = /"en"\s*:\s*"((?:[^"\\]|\\.)*)("?)/g;
    let match;
    while ((match = rx.exec(raw)) && options.length < 2) {
      let en: string; try { en = JSON.parse(`"${match[1]}"`); } catch { continue; }
      if (!match[2]) en = en.replace(/\S+$/, "").trimEnd();
      if (en.split(/\s+/).length < 2 || !checkEn(en)) continue;
      options.push({ en, translation: "" });
    }
    return options;
  }
  private deliver(job: Job, final: boolean) {
    if (this.closed || this.current !== job || job.abort.signal.aborted) return;
    if (this.deps.enabled?.() === false) { this.invalidate("hints_disabled"); return; }
    if (!final && job.repairing) return; // retain valid text during the ONE repair
    let options;
    try { options = this.options(job.raw, final, job.effective); } catch (error) {
      if (final) this.reject(job, cardReason(job.raw, error));
      return;
    }
    if (!options.length) return;
    if (ownerDataQuestion(job.text)) {
      const englishClosed = final || options.every(o => job.raw.includes(JSON.stringify(o.en)));
      if (!englishClosed) return; // don't expose a role-reversed prefix
      if (options.some(o => {
        // A question mark INSIDE [when?]/[your ZIP?] is an owner fill-in,
        // not a question to the guest. Apply role checks to spoken text only.
        const spoken = o.en.replace(/\[[^\]]*\]/g, "");
        return /\b(address|location|name|number|city|phone|truck|status|zip|postcode)\b/i.test(o.en) &&
          (/^(please\s+)?(repeat|spell|share|provide|tell|confirm|give)\b/i.test(spoken) ||
            /\b(can|could|would|will)\s+you\b/i.test(spoken) || /\?/.test(spoken));
      })) {
        if (final) this.reject(job, "owner_data_role_reversed");
        return;
      }
    }
    for (const o of options) {
      const k = key(o.en), check = /\blet me (check|verify|confirm) that\b/i.test(o.en);
      const duplicate = job.blockedHints.some(h => h === k || (!final && h.startsWith(k)));
      // Existing Hint near-duplicate/self-overlap policy, shared by both brains.
      // Never consume exemptions on stream prefixes or exempt a repeated guest
      // question from the owner's explicit "no repeats while unanswered" rule.
      const closed = final || job.raw.includes(JSON.stringify(o.en));
      const nearDuplicate = closed && this.dedup.evaluate({ suggestionText: o.en,
        guestText: this.latest, recentSuggestions: job.blockedHints,
        recentOwnerUtterances: this.ownerQuestions }).action === "drop";
      const reusedCheck = !job.checkAllowed && (check || "let me check that".startsWith(k));
      if (duplicate || nearDuplicate || reusedCheck) {
        this.audit({ stage: "duplicate_suppressed", text: o.en, attemptId: job.id });
        if (final) this.restore(job);
        return;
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
      provider: job.effective, model: models[job.effective], callSid: this.callSid,
      sourceTurnIndex: this.turn,
      utteranceId: this.utteranceId, epoch: job.epoch, hintId: job.id,
      hintRevision: ++job.revision,
      englishComplete: final || (job.raw.match(/"en"\s*:\s*"(?:[^"\\]|\\.)*"/g)?.length ?? 0) >= options.length,
      hintPhase: final ? "final" : "streaming", contractVersion: 2 };
    this.deps.emit(frame);
    if (final) {
      this.lastValid = frame;
      if (job.effective === "katHint") this.katHintDeliveredIds.add(job.id);
    }
    this.audit({ stage: "card_sent", attemptId: job.id, utteranceId: this.utteranceId, epoch: job.epoch,
      provider: job.effective, model: models[job.effective],
      text: compatible.en, phase: frame.hintPhase, hintRevision: frame.hintRevision, first,
      translation: frame.translation, options: frame.options ?? null,
      hintId: frame.hintId, sourceTurnIndex: frame.sourceTurnIndex,
      englishComplete: frame.englishComplete,
      requestToCardMs: this.now() - job.started, phoneLatencyMs: null });
    for (const o of options) {
      if (frame.englishComplete) this.unanswered.add(key(o.en));
      if (/let me (check|verify|confirm) that/i.test(o.en)) this.checkUsed = true;
    }
  }
  private reject(job: Job, reason: string) {
    job.invalid = reason;
    const record = { stage: "card_rejected", code: "HINT_CARD_INVALID", reason,
      attemptId: job.requestId ?? job.id, hintId: job.id, model: models[job.effective], sourceTurnIndex: this.turn,
      repair: job.repairing, rawResponse: job.raw.slice(0, 16000), rawTruncated: job.raw.length > 16000 };
    // Existing call metadata is owner/private. NEVER emit/console this record.
    this.audit(record);
    if (this.deps.diagnostic) {
      const write = Promise.resolve().then(() => this.deps.diagnostic!(record)).catch(() =>
        this.audit({ stage: "diagnostic_persistence_pending", attemptId: job.id }))
        .finally(() => this.progressWrites.delete(write));
      this.progressWrites.add(write);
    }
    this.restore(job);
  }
  private restore(job: Job) {
    if (!job.sent || !this.lastValid || this.current !== job || this.closed || job.abort.signal.aborted) return;
    // The old phone ID is retired: restore as a revision of the current slot,
    // not an old-epoch frame. Do NOT count this retained card as a new hint.
    const frame = { ...this.lastValid, hintId: job.id, epoch: job.epoch,
      utteranceId: this.utteranceId, hintRevision: ++job.revision,
      retainedFromHintId: this.lastValid.hintId };
    this.deps.emit(frame);
    job.sent = JSON.stringify({ en: frame.en, translation: frame.translation });
    this.audit({ stage: "card_restored", attemptId: job.id, hintRevision: frame.hintRevision,
      hintId: frame.hintId, utteranceId: frame.utteranceId, epoch: frame.epoch,
      sourceTurnIndex: this.turn, contentSourceTurnIndex: this.lastValid.sourceTurnIndex,
      text: frame.en, translation: frame.translation, options: frame.options ?? null,
      phase: frame.hintPhase,
      retainedFromHintId: frame.retainedFromHintId });
  }
  private launch(text: string, final: boolean) {
    // Remember before an await/old cancellation: a brief next turn must not
    // consume an empty pending question.
    const effective = this.question.apply(text, this.now());
    if (effective.carried) this.audit({ stage: "question_carried", sourceTurnIndex: this.turn });
    if (this.tasks.size >= 2) { this.queued = { text, final, turn: this.turn }; return; }
    const task = this.run(effective.text, final, text).finally(() => {
      this.tasks.delete(task);
      const q = this.queued; this.queued = undefined;
      if (q && !this.closed && q.turn === this.turn) this.launch(q.text, q.final);
    });
    this.tasks.add(task);
  }
  private async run(text: string, final: boolean, sourceText: string) {
    if (this.closed || this.current || this.total >= 100) return;
    if (!final) this.speculative++;
    this.total++; this.lastLaunch = this.now();
    const job: Job = { id: randomUUID(), epoch: ++this.epoch, text, abort: new AbortController(),
      raw: "", sent: "", sourceText, revision: 0, repairing: false, effective: this.provider,
      started: this.now(), final, checkAllowed: !this.checkUsed,
      blockedHints: Array.from(this.unanswered) };
    this.current = job;
    const timer = setTimeout(() => job.abort.abort(), 15_000);
    this.audit({ stage: "request_started", attemptId: job.id, epoch: job.epoch,
      sourceTurnIndex: this.turn, speculative: !final });
    try {
      const prompt = this.deps.profile === "before" ? legacyEagerPrompt : eagerPrompt;
      let rejected = "", reason = "", brain = this.brain;
      for (let round = 0; round < 2; round++) {
      const requestId = round ? randomUUID() : job.id;
      job.requestId = requestId;
      if (this.current !== job || job.abort.signal.aborted || this.closed) return;
      if (round) {
        job.repairing = true;
        this.audit({ stage: "request_started", attemptId: requestId, parentHintId: job.id, repair: true,
          epoch: job.epoch, sourceTurnIndex: this.turn, model: models[job.effective] });
      }
      await this.deps.reserve(requestId);
      if (job.abort.signal.aborted || this.closed || this.current !== job) {
        await this.deps.settle(requestId, { microUsd: 0, estimated: false, model: models[job.effective], cancelled: true });
        return;
      }
      job.invalid = undefined; job.raw = "";
      const activePrompt = job.effective === "katHint" ? katHintPrompt : prompt;
      const activeRepair = job.effective === "katHint" ? katHintRepairInstruction : repairInstruction;
      const result = await brain({ system: activePrompt(this.deps.context(), job.blockedHints, !job.checkAllowed, text) +
          (round && rejected ? activeRepair(reason, rejected) : ""),
        cache: this.deps.profile !== "before", text, signal: job.abort.signal,
        progress: charge => {
          this.audit({ stage: "request_estimate", attemptId: requestId, ...charge });
          if (!this.deps.progress) return;
          const write = this.deps.progress(requestId, charge).catch(() => {
            this.audit({ stage: "estimate_persistence_pending", attemptId: requestId });
          }).finally(() => this.progressWrites.delete(write));
          this.progressWrites.add(write);
        },
        delta: d => { job.raw += d; this.deliver(job, false); } });
      this.audit({ stage: "request_settled", attemptId: requestId, ...result.charge, error: result.error });
      await this.deps.settle(requestId, result.charge);
      if (this.current !== job || job.abort.signal.aborted || this.closed) return;
      if (result.completed) { job.raw = result.raw; this.deliver(job, true); }
      if (result.completed && !job.invalid) { job.finished = true; return; }
      rejected = result.completed ? result.raw : "";
      reason = job.invalid ?? (result.error ? `brain_error:${result.error.slice(0, 120)}` : "generation_incomplete");
      if (round) break;
      if (!result.completed && (this.provider === "liveHint" || (this.provider === "katHint" && katHintFallbackEnabled()))) {
        brain = this.deps.fallbackBrain ?? brainFor("deepHint"); job.effective = "deepHint";
        this.audit({ stage: "fallback_started", parentHintId: job.id, provider: "deepHint" });
      } else if (!result.completed && this.provider === "katHint" && !katHintFallbackEnabled()) {
        // Fallback disabled for KatHint experiment: do NOT substitute with DeepHint.
        break;
      }
      this.restore(job);
      }
      job.finished = true;
      if (this.provider === "katHint" && !katHintFallbackEnabled()) {
        const failure = { at: this.now(), attemptId: job.requestId ?? job.id, turnIndex: this.turn, reason };
        this.katHintFailures.push(failure);
        if (this.katHintFailures.length > 200) this.katHintFailures.shift();
        this.audit({ stage: "kathint_failure", ...failure });
        this.deps.emit({
          type: "hint_status",
          status: "kathint_error",
          text: "KatHint: сбой",
          provider: "katHint",
          callSid: this.callSid,
          utteranceId: this.utteranceId,
          epoch: job.epoch,
          hintId: job.id,
          reason,
          contractVersion: 2,
        });
        if (this.deps.diagnostic) {
          const write = Promise.resolve().then(() => this.deps.diagnostic!({
            katHint: this.katHintStats,
          })).catch(() => {}).finally(() => this.progressWrites.delete(write));
          this.progressWrites.add(write);
        }
      }
      this.deps.emit({ type: "hint_provider_error", recoverable: true, provider: this.provider,
        callSid: this.callSid, code: job.invalid ? "HINT_CARD_INVALID" : "HINT_GENERATION_INCOMPLETE" });
    } catch (err: any) {
      this.audit({ stage: "request_refused", attemptId: job.id });
      if (this.provider === "katHint" && !katHintFallbackEnabled()) {
        const reason = `exception:${String(err?.message ?? "unavailable").slice(0, 120)}`;
        const failure = { at: this.now(), attemptId: job.requestId ?? job.id, turnIndex: this.turn, reason };
        this.katHintFailures.push(failure);
        this.audit({ stage: "kathint_failure", ...failure });
        if (!this.closed && this.current === job) {
          this.deps.emit({
            type: "hint_status",
            status: "kathint_error",
            text: "KatHint: сбой",
            provider: "katHint",
            callSid: this.callSid,
            utteranceId: this.utteranceId,
            epoch: job.epoch,
            hintId: job.id,
            reason,
            contractVersion: 2,
          });
        }
      }
      if (!this.closed && this.current === job) this.deps.emit({ type: "hint_provider_error",
        provider: this.provider, callSid: this.callSid, recoverable: true, code: "HINT_GENERATION_UNAVAILABLE" });
    } finally { clearTimeout(timer); }
  }
  stop() { this.closed = true; this.queued = undefined; this.clearPending(); this.invalidate("call_ended"); this.brain.close?.(); }
  async drain() { await Promise.all(Array.from(this.tasks)); await Promise.all(Array.from(this.progressWrites)); }
}
