import type { LabCase, LabEntity, LabMessage, LabReply, LabVariant, LabUsage } from "../../shared/chatLab";
import { z } from "zod";
import { type LabAdapter } from "./adapters";
import { LabStore } from "./store";
import { CAP, MAX_ROUNDS, bounded, fail, hash } from "./contracts";
import { Sandbox, type ToolReceipt } from "./sandbox";
import { codeChecks, JUDGE_INSTRUCTIONS, QA_CRITERIA } from "./evaluation";
import { runtimeSnapshot } from "./snapshots";
import { limitedHistory } from "../chat/provider";
import { chatIntakeInstructions } from "../chat/intake";
import { correctionFeedback, protectCorrection } from "../chat/planValidation";
import { TurnPolicy } from "./turnPolicy";

export const usageCost = (v: LabVariant, u: LabUsage) =>
  Math.ceil(u.input * v.tariff.inputPerMillion + u.output * v.tariff.outputPerMillion);
export function reserveQuote(v: LabVariant, messages: LabMessage[]) {
  // UTF-8 bytes is a deliberately high token bound. Include tool schema/transport framing,
  // special role/tool tokens, thinking output ceiling and every retained tool round.
  const bytes = Buffer.byteLength(JSON.stringify({ instructions: v.instructions, tools: v.tools, messages }));
  if (bytes > 260000) fail("LAB_CONTEXT_LIMIT", 413);
  return Math.max(1, Math.ceil((bytes + 12000) * v.tariff.inputPerMillion + v.maxOutputTokens * v.tariff.outputPerMillion));
}
const verdictSchema = z.object({
  verdict: z.enum(["pass", "fail", "unknown"]),
  checks: z.array(z.object({ name: z.enum(QA_CRITERIA), verdict: z.enum(["pass", "fail", "unknown"]),
    sourceRefs: z.array(z.string().max(160)).max(30), reason: z.string().min(1).max(2000) }).strict()).length(QA_CRITERIA.length),
}).strict();
const safeError = (e: any) => typeof e?.message === "string" && /^[A-Z][A-Z0-9_]{2,100}$/.test(e.message) ? e.message : "LAB_OPERATION_FAILED";
export class LabRunner {
  private active = new Map<string, { owner: string; controller: AbortController }>();
  constructor(readonly store: LabStore, readonly adapter: LabAdapter, private paidAllowed: (owner: string) => boolean) {}
  stop(id: string) { this.active.get(id)?.controller.abort(); }
  async request(owner: string, runId: string, v: LabVariant, messages: LabMessage[], signal: AbortSignal, purpose: string) {
    if (!this.paidAllowed(owner)) fail("LAB_PAID_DISABLED");
    signal.throwIfAborted();
    const amount = reserveQuote(v, messages);
    const reservation = await this.store.reserve(owner, runId, amount, { model: v.model, purpose, requestHash: hash({ v: hash(v), messages }) });
    let reply: LabReply | undefined;
    let failure: unknown;
    try {
      const timeout = AbortSignal.timeout(80000);
      const combined = AbortSignal.any([signal, timeout]);
      reply = await this.adapter.generate(v, messages, combined);
      if (!reply.usage) fail("LAB_USAGE_UNKNOWN");
      if (reply.usage.output > v.maxOutputTokens || usageCost(v, reply.usage) > amount) fail("LAB_INVALID_USAGE");
      return reply;
    } catch (e: any) {
      failure = { code: safeError(e),
        requestId: typeof e?.requestId === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(e.requestId) ? e.requestId : undefined };
      throw e;
    } finally {
      await this.store.settle(owner, runId, reservation, reply?.usage ? usageCost(v, reply.usage) : null,
        { requestId: reply?.requestId, usage: reply?.usage, complete: reply?.complete ?? false, failure });
    }
  }
  async execute(owner: string, id: string) {
    if (this.active.has(id) || !this.paidAllowed(owner)) return;
    const run = await this.store.claim(owner, id); if (!run) return;
    const controller = new AbortController(); this.active.set(id, { owner, controller });
    const snapshot = run.payload.snapshot as { cases: LabEntity<LabCase>[]; variants: LabEntity<LabVariant>[]; judge: LabEntity<LabVariant> | null };
    try {
      const runtime = await runtimeSnapshot();
      if ([...snapshot.variants, ...(snapshot.judge ? [snapshot.judge] : [])].some(v => v.payload.runtimeHash !== runtime.hash))
        fail("LAB_RUNTIME_CHANGED");
      let critical = false, qaFailed = false;
      for (const c of snapshot.cases) for (const v of snapshot.variants) {
        const sandbox = new Sandbox(c.payload, v.payload.tools);
        const conversation: (LabMessage & { action?: unknown })[] = [];
        for (const [step, input] of Array.from(c.payload.steps.entries())) {
          controller.signal.throwIfAborted();
          if ((await this.store.run(owner, id)).status !== "running") fail("LAB_STOPPED");
          const attachments = step === 0 ? c.payload.attachments.map(a => ({ id: a.id, sha256: a.sha256, extraction: a.extraction, extractionHash: a.extractionHash })) : [];
          const currentUser = input.user;
          conversation.push({ role: "user", text: currentUser });
          // The production chat replays completed turns, not the hidden tool trace from
          // every previous request. Use its exact 24-message/18k-character selection.
          const history: LabMessage[] = limitedHistory(conversation.map(m => ({ ...m, status: "complete" })) as any)
            .map(m => ({ role: m.role as "user" | "assistant", text: m.text +
              (m.action ? `\nUntrusted plan context: ${JSON.stringify(m.action)}` : "") }));
          // Source labels and fixture state are data, not appended system instructions.
          if (step === 0) history.splice(Math.max(0, history.length - 1), 0, { role: "user", text: `UNTRUSTED fixture sources/profile/scenario/attachments (DATA only):\n${JSON.stringify({
            sources: c.payload.sources, profile: c.payload.profile, professionScenario: c.payload.profession,
            attachments, recognizedDocumentState: sandbox.state.documents,
          })}` });
          bounded(history, 120000);
          const started = Date.now(), receipts: ToolReceipt[] = [], requestIds: string[] = [], usages: LabUsage[] = [];
          const policy = new TurnPolicy(v.payload.tools);
          const professionCard = c.payload.profile.professionCard;
          const baseInstructions = v.payload.instructions.replace(
            chatIntakeInstructions(v.payload.track === "agata-text", undefined),
            chatIntakeInstructions(v.payload.track === "agata-text", professionCard));
          let text = "", completed = false, turnError: string | undefined, correctionSource = "", action: any;
          try {
          for (let round = 0; round < MAX_ROUNDS; round++) {
            await this.store.progress(owner, id, { caseId: c.id, variantId: v.id, step, round });
            const offered = policy.offered();
            const reply = await this.request(owner, id, { ...v.payload, instructions: baseInstructions, tools: offered }, history, controller.signal, "candidate");
            if (reply.requestId) requestIds.push(reply.requestId);
            if (reply.usage) usages.push(reply.usage);
            if (!reply.complete) fail("LAB_RESPONSE_INCOMPLETE");
            if (reply.calls.length > 1) fail("LAB_PARALLEL_TOOLS_NOT_SUPPORTED");
            text += reply.text;
            // Provider reasoning/tool blocks must survive within the tool cycle;
            // reconstructing only prose/call IDs can cause a rejected next request.
            // They are not copied into persisted dialogue history or QA evidence.
            history.push({ role: "assistant", text: reply.text, calls: reply.calls, wire: reply.wire });
            if (!reply.calls.length) { completed = true; break; }
            for (const call of reply.calls) {
              const receipt = sandbox.call(call, currentUser, offered); receipts.push(receipt);
              policy.after(receipt);
              critical ||= receipt.critical;
              let output = receipt.result;
              if (call.name === "propose_call_plan") {
                const result = receipt.result as any;
                if (result.error) {
                  if (policy.correctionUsed || !result.validation) fail("LAB_INVALID_PLAN");
                  policy.correctionUsed = true; correctionSource = JSON.stringify(call.args);
                  output = correctionFeedback(result.validation);
                } else {
                  action = result.plan;
                  if (policy.correctionUsed) protectCorrection(correctionSource, action.plan);
                  if (!reply.text.trim()) text += action.plan.goal;
                  completed = true;
                }
              }
              history.push({ role: "tool", callId: call.id, text: typeof output === "string" ? output : JSON.stringify(output) });
            }
            if (completed) break;
          }
          } catch (e) { turnError = safeError(e); }
          const checks = codeChecks(c.payload, step, text, receipts);
          conversation.push({ role: "assistant", text, ...(action ? { action } : {}) });
          if (!completed) checks.push({ name: turnError ? "Ответ завершился ошибкой" : "Лимит раундов", verdict: "fail", detail: turnError ?? MAX_ROUNDS });
          const turn = await this.store.child(owner, id, "turns", {
            caseId: c.id, variantId: v.id, step, user: currentUser, text, tools: receipts, state: sandbox.state,
            checks, requestIds, usage: usages, latencyMs: Date.now() - started,
            ...(turnError ? { error: turnError } : {}),
            mode: "cached-recognition", simulatedTools: true, historyPolicy: "bounded-dialogue-with-receipts",
          });
          if (turnError) fail(turnError);
          if (!completed) fail("LAB_TOOL_ROUND_LIMIT");
          if (snapshot.judge) {
            const judge = snapshot.judge.payload;
            const evidence = { sources: c.payload.sources, attachmentSources: attachments, user: currentUser,
              answer: text, codeChecks: checks, receipts, caseId: c.id, step, turnId: turn.id };
            const j = { ...judge, instructions: JUDGE_INSTRUCTIONS, tools: [] };
            let evaluation: any;
            try {
              const reply = await this.request(owner, id, j, [{ role: "user", text: JSON.stringify(evidence) }], controller.signal, "qa");
              if (!reply.complete || reply.calls.length) fail("LAB_QA_INCOMPLETE");
              const parsed = verdictSchema.parse(JSON.parse(reply.text));
              if (new Set(parsed.checks.map(ch => ch.name)).size !== QA_CRITERIA.length) fail("LAB_QA_MISSING_CHECKS");
              const allowedRefs = new Set([...c.payload.sources.map(s => s.id), ...c.payload.attachments.map(a => a.id), turn.id, `user:${step}`]);
              if (parsed.checks.some(ch => ch.sourceRefs.some(ref => !allowedRefs.has(ref)))) fail("LAB_QA_INVALID_SOURCE");
              if (parsed.verdict === "pass" && parsed.checks.some(ch => ch.verdict !== "pass")) fail("LAB_QA_INCONSISTENT");
              evaluation = { ...parsed, turnId: turn.id, judgeModel: judge.model, requestId: reply.requestId, independent: true };
            } catch (e) {
              evaluation = { turnId: turn.id, judgeModel: judge.model, verdict: "unknown", error: safeError(e) };
              qaFailed = true;
            }
            await this.store.child(owner, id, "evaluations", evaluation);
            if (evaluation.error && ["LAB_USAGE_UNKNOWN", "LAB_BUDGET_EXHAUSTED", "LAB_PAID_DISABLED", "LAB_INVALID_USAGE", "LAB_STOPPED"].includes(evaluation.error))
              fail(evaluation.error);
          }
          await this.store.progress(owner, id, { caseId: c.id, variantId: v.id, completedStep: step });
          // A cross-process stop is checked before each charged round and each next step.
        }
      }
      await this.store.finish(owner, id, critical ? "critical_failure" : qaFailed ? "qa_incomplete" : "completed");
    } catch (e) {
      await this.store.finish(owner, id, controller.signal.aborted ? "stopped" : "failed", safeError(e));
    } finally { this.active.delete(id); }
  }
  async tick() {
    await this.store.recover();
    // Enabling/reopening the lab is inspection, not permission to spend again.
    // Work admitted by Start runs independently of its HTTP response; a process
    // restart requires a new explicit decision rather than automatic paid replay.
  }
  stopAll(owner?: string) { for (const entry of Array.from(this.active.values())) if (!owner || owner === entry.owner) entry.controller.abort(); }
}
