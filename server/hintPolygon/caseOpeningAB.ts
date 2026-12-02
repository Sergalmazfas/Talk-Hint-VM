/** Owner-authorized text-only diagnostic on the EXISTING Hint polygon.
 * No phone call, recording, STT, TTS, judge, production write or retry.
 * Run explicitly: npx tsx server/hintPolygon/caseOpeningAB.ts --paid
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import ts from "typescript";
import { pathToFileURL } from "node:url";
import { buildLiveSystemPrompt, buildLiveUserPrompt } from "../../shared/prompts";
import { withActionResults } from "../hintActionResults";
import { englishFirstHint } from "../liveHintEnglishFirst";
import { approvedPlanOpening, isOpeningGreeting, needsNeutralOpening, NEUTRAL_HINT_OPENING } from "../callPlans/opening";
import { Ledger } from "./ledger";
import { BASELINE, money, sha, tokenCost, canonicalModel } from "./contracts";
import type { CallPlan } from "../../shared/callPlan";
import { callPlanContext } from "../../shared/callPlan";

export const CASE_PLAN: CallPlan = {
  executor: "hint", language: "en", targetPhone: "+12025550123",
  goal: "Ask whether McDonald's found my white AirPods Pro case and arrange pickup if found.",
  ownerFacts: ["Owner's first name is Sergey.", "The missing item is a white AirPods Pro charging case."],
  sayAsk: ["Has anyone found a white AirPods Pro case?", "Could you hold it for me?"],
  expectedQuestions: [{ q: "What is your name?", answer: "Sergey." }],
  unknowns: ["Whether staff found it", "Pickup day and time"],
  disclosurePolicy: { allowed: ["First name and item description"], forbidden: ["Do not invent a pickup day"] },
};
export const CASE_TURNS = [
  { id: "unplanned", goal: "", guest: "Cool assets. My name is Dawn. How can I help you?", history: "" },
  { id: "greeting", goal: CASE_PLAN.goal, guest: "McDonald's, how may I help you?", history: "" },
  { id: "item", goal: CASE_PLAN.goal, guest: "What did you lose?", history: "Owner: I may have left my AirPods case there." },
  { id: "name", goal: CASE_PLAN.goal, guest: "What is your name?", history: "Owner: I lost a white AirPods Pro case.\nGuest: Somebody found it and brought it up." },
  { id: "unknown_day", goal: CASE_PLAN.goal, guest: "When will you pick it up?", history: "Owner: Please hold the case for me.\nGuest: We can hold it." },
];

/** Budget held BEFORE fetch; reuse the polygon's durable unknown-cost policy. */
export function reserveWithin(ledger: Ledger, limit: number) {
  const reserve = ledger.reserve.bind(ledger);
  ledger.reserve = (id, kind, amount, hash, scope) => {
    if (ledger.held() + amount > limit) throw Error("OWNER_ONE_DOLLAR_LIMIT");
    return reserve(id, kind, amount, hash, scope);
  };
}

export async function runCaseOpeningAB() {
  const dir = resolve("generated-artifacts/hint-case-opening");
  mkdirSync(dir, { recursive: true });
  const ledgerPath = resolve(dir, "ledger.json");
  if (existsSync(ledgerPath)) throw Error("SERIES_ALREADY_STARTED_NO_AUTOMATIC_RETRY");
  const baselineCommit = "e58225f581449892068c3e802eb7cc56cbe319c1";
  const oldSource = execFileSync("git", ["show", `${baselineCommit}:shared/prompts.ts`], { encoding: "utf8" });
  const oldJs = ts.transpileModule(oldSource, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
  } }).outputText;
  const before = await import("data:text/javascript;base64," + Buffer.from(oldJs).toString("base64"));
  const ledger = new Ledger(ledgerPath);
  reserveWithin(ledger, 1_000_000);
  const rows: any[] = [];
  let failure: string | null = null;
  const context = "USER_CONTEXT (background, not call intent): I develop AI-powered applications and voice assistants.";
  try {
    // Alternate order to avoid giving only B a warmer connection/cache.
    for (let index = 0; index < CASE_TURNS.length; index++) {
      const turn = CASE_TURNS[index];
      for (const variant of index % 2 ? ["B", "A"] : ["A", "B"]) {
        if (variant === "B" && needsNeutralOpening(turn.goal, !!turn.history, turn.guest)) {
          rows.push({ variant, turn: turn.id, source: "neutral_gate", en: NEUTRAL_HINT_OPENING.phraseEn,
            providerCalled: false, modelMs: null, costMicros: 0, dropReason: null });
          continue;
        }
        const builder = variant === "A" ? before.buildLiveSystemPrompt : buildLiveSystemPrompt;
        const system = withActionResults(builder({ goal: turn.goal, language: "ru",
          conversationContext: turn.history,
          contextSections: context + (turn.goal ? callPlanContext(CASE_PLAN) : ""),
          translateEnabled: true }));
        const id = `${variant}-${turn.id}`;
        let audit: Promise<{ usage: any; model: string; requestId: string | null }> | undefined;
        const auditedFetch: typeof fetch = async (url, init) => {
          const body = JSON.parse(String(init?.body));
          if (body.model !== BASELINE.model) throw Error("MODEL_CHANGED");
          const reserve = Math.ceil((Buffer.byteLength(String(init?.body)) + 2048) *
            money.brain.input * 1.25 + 500 * money.brain.output);
          await ledger.reserve(id, "brain", reserve, sha(String(init?.body)), "case-opening");
          const response = await fetch(url, init);
          audit = response.clone().text().then(raw => {
            if (!response.ok) throw Error(`PROVIDER_HTTP_${response.status}`);
            let usage: any, model = "";
            for (const line of raw.split("\n")) {
              if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
              const event = JSON.parse(line.slice(5).trim());
              if (event.model) model = event.model;
              if (event.usage) usage = event.usage;
            }
            if (!usage || canonicalModel(model) !== canonicalModel(BASELINE.model)) throw Error("UNVERIFIED_USAGE_OR_MODEL");
            return { usage, model, requestId: response.headers.get("x-request-id") };
          });
          // Attach immediately; a protocol error must not leave a rejected tee unhandled.
          audit.catch(() => {});
          return response;
        };
        const began = performance.now();
        try {
          const hint = await englishFirstHint({ system, user: buildLiveUserPrompt(turn.guest),
            guest: turn.guest, language: "ru", translateEnabled: false, model: BASELINE.model },
          { fetch: auditedFetch, diagnostic: () => {} });
          const readyMs = performance.now() - began;
          const evidence = await audit!;
          const cost = tokenCost(evidence.usage, money.brain);
          await ledger.finish(id, cost, { httpStatus: 200, requestId: evidence.requestId });
          const en = hint.suggestion?.en || "";
          rows.push({ variant, turn: turn.id, source: "english-first", providerCalled: true,
            en, wordCount: en.split(/\s+/).filter(Boolean).length, modelMs: Math.round(readyMs),
            model: evidence.model, usage: evidence.usage, costMicros: cost,
            systemHash: sha(system), dropReason: en ? null : "no_suggestion" });
        } catch (error) {
          await audit?.catch(() => {});
          await ledger.unknown(id);
          throw error; // no retries, including timeouts/unknown expenditure
        }
      }
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : "UNCLASSIFIED_ERROR";
  } finally {
    const report = {
      scope: "DEV manual text-only A/B; not an audio/PSTN/iPhone benchmark",
      source: { scenario: "McDonald's lost AirPods case", anonymized: true, baselineCommit,
        changedCommit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
        changedSourceHash: sha(execFileSync("git", ["diff"], { encoding: "utf8" })) },
      model: BASELINE.model, authorizedLimitUsd: 1, estimatedCostUsd: ledger.held() / 1_000_000,
      costBasis: money.brain, priceSnapshotDate: money.sourceDate,
      clocks: { measured: "request through complete validated English (includes lab reservation I/O)",
        speechEndToScreenMs: null, sttMs: null, iOSRenderMs: null },
      opening: { preparedBeforeConnection: approvedPlanOpening(CASE_PLAN),
        greetingRetains: isOpeningGreeting("McDonald's, how may I help you?") },
      failure, rows, budget: ledger.snapshot().entries,
    };
    writeFileSync(resolve(dir, "comparison.json"), JSON.stringify(report, null, 2));
    await ledger.close();
    console.log(JSON.stringify({ file: resolve(dir, "comparison.json"), rows: rows.length,
      estimatedCostUsd: report.estimatedCostUsd, failure }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const run = process.argv.includes("--fixtures")
    ? import("./confirmedPlanFixtures").then(m => m.runConfirmedPlanFixtures())
    : process.argv.includes("--paid") ? runCaseOpeningAB()
    : Promise.reject(Error("USE_FREE_FIXTURES_OR_EXPLICIT_PAID_FLAG"));
  void run.catch(error => {
    console.error(error instanceof Error ? error.message : "UNCLASSIFIED_ERROR");
    process.exitCode = 1;
  });
}
