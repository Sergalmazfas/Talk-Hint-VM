/**
 * Explicit, single-attempt Dev text probe of the real telephone engine.
 * No Retell call, phone route, recording or production writes.
 * --paid permits model calls, total conservative model envelope <= $1.
 * This does NOT measure end-of-speech or audible first sound.
 */
import OpenAI from "openai";
import { mkdir, writeFile } from "node:fs/promises";
import { SecretaryConversationEngine, type EngineStream, type SpokenTurn } from "../server/secretary/conversationEngine";
import { secretaryInstruction, type CallPlan } from "../shared/callPlan";
import { releaseKatyaV2 } from "../server/secretary/personalities/katyaV2";
import type { PersonalityBinding } from "../server/secretary/personalities/types";
import { PURPOSE_FIRST_CORE, spokenAssignment } from "../server/secretary/purposeFirst";

if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1")
  throw Error("DEV_ONLY");
const paid = process.argv.includes("--paid");
const folder = "generated-artifacts/katya-purpose-first";
await mkdir(folder, { recursive: true });
const file = folder + (paid ? "/model-probe.json" : "/fixtures.json");
const cap = 1_000_000;
const result: any = {
  version: 1, scope: paid ? "paid_model_text_only_not_Retell_audio" : "free_scripted_transport_fixture",
  budget: { limitUsd: 1, reservedMicroUsd: 0, conservativeKnownMicroUsd: 0, unknown: false,
    rates: { inputUsdPerMillion: 5, outputUsdPerMillion: 10, kind: "existing_lab_protective_envelope_not_invoice" },
    retellCalls: 0, retellCostUsd: 0 },
  model: "gpt-6-sol", voiceConfiguration: "retell-Merritt — not invoked",
  t0EndOfSpeech: null, t5FirstSound: null, audioMeasurement: "not measured; text input is not acoustic T0",
  cases: [], startedAt: new Date().toISOString(),
};
if (paid) {
  // Persist admission BEFORE any provider call. Existing/unknown run is never retried.
  await writeFile(file, JSON.stringify({ ...result, status: "admitted_no_retry" }, null, 2), { flag: "wx" });
}
const save = () => writeFile(file, JSON.stringify(result, null, 2));
const plan: CallPlan = {
  goal: "Find out whether a lost white AirPods case was found.",
  ownerFacts: ["The owner lost a white AirPods case."],
  sayAsk: ["Hi, I'm calling about a lost AirPods case.", "Has anyone turned it in?"],
  expectedQuestions: [{ q: "What color?", answer: "White." }],
  unknowns: ["Whether staff found the case."],
  disclosurePolicy: { allowed: ["Describe the case."], forbidden: ["No payment or pickup promises."] },
  language: "en", executor: "secretary", targetPhone: "+19185550123", voicemail: "skip",
  secretaryOpening: { firstPhrase: "Hi, I'm calling about a lost AirPods case.",
    recipient: "Fictional shop", address: null, phoneSource: "Synthetic fixture, not a real dial target" },
};
const binding: PersonalityBinding = { personalityId: "fixture-katya", version: 2, mode: "personal",
  snapshot: { ...releaseKatyaV2, id: "fixture-katya", version: 2, status: "available" } };
const cases: { id: string; turns: SpokenTurn[]; voicemail?: boolean }[] = [
  { id: "greeting", turns: [{ role: "user", content: "How can I help you?" }] },
  { id: "identity", turns: [{ role: "user", content: "Who's calling?" }] },
  { id: "voicemail", turns: [{ role: "user", content: "Please leave your message after the beep." }], voicemail: true },
];
const client = paid ? new OpenAI({ maxRetries: 0, timeout: 25_000 }) : undefined;
try {
  for (const variant of ["before", "after"] as const) {
    process.env.SECRETARY_PURPOSE_FIRST_ENABLED = variant === "after" ? "true" : "false";
    for (const scenario of cases) {
      const row: any = { variant, scenario: scenario.id, input: scenario.turns,
        text: "", modelFirstTextMs: null, serverFirstTextMs: null, usage: null,
        t0EndOfSpeech: null, t5FirstSound: null, fixture: !paid };
      result.cases.push(row);
      const stream: EngineStream = async function* (r) {
        if (!paid) {
          yield { type: "text", text: scenario.id === "identity" ? "I'm Katya, Sergey's assistant." :
            "Hi, I'm Katya, calling for Sergey about a lost case." };
          yield { type: "complete", output: [], tools: [] }; return;
        }
        const body = { model: "gpt-6-sol", instructions: r.instructions, input: r.input,
          tools: [], reasoning: { effort: "low" as const }, max_output_tokens: 300,
          stream: true as const, store: false, service_tier: "default" as const };
        const bound = (Buffer.byteLength(JSON.stringify(body)) + 4096) * 5 + 300 * 10;
        if (result.budget.unknown || result.budget.reservedMicroUsd +
            result.budget.conservativeKnownMicroUsd + bound > cap) throw Error("PROBE_BUDGET_STOP_NO_RETRY");
        result.budget.reservedMicroUsd += bound; row.status = "request_started";
        await save();
        const started = performance.now();
        let measured = false, completed = false;
        try {
          for await (const event of await client!.responses.create(body, { signal: r.signal })) {
            if (event.type === "response.output_text.delta") {
              row.modelFirstTextMs ??= performance.now() - started;
              yield { type: "text", text: event.delta };
            }
            if (event.type === "response.completed") {
              const u = event.response.usage;
              if (!u || !Number.isSafeInteger(u.input_tokens) || !Number.isSafeInteger(u.output_tokens))
                throw Error("PROBE_USAGE_UNKNOWN");
              const debit = u.input_tokens * 5 + u.output_tokens * 10;
              if (debit > bound) throw Error("PROBE_USAGE_EXCEEDS_BOUND");
              row.usage = u; measured = true;
              result.budget.reservedMicroUsd -= bound;
              result.budget.conservativeKnownMicroUsd += debit; completed = true;
              yield { type: "usage", input: u.input_tokens,
                cachedInput: u.input_tokens_details?.cached_tokens ?? 0, output: u.output_tokens };
              yield { type: "complete", output: event.response.output, tools: [] };
            } else if (["response.failed", "response.incomplete", "error"].includes(event.type)) {
              throw Error("PROBE_PROVIDER_FAILED_NO_RETRY");
            }
          }
          if (!completed) throw Error("PROBE_STREAM_INCOMPLETE_NO_RETRY");
        } finally {
          if (!measured) result.budget.unknown = true;
          await save();
        }
      };
      const engine = new SecretaryConversationEngine("47704265", secretaryInstruction(plan), stream,
        true, binding, [], undefined, undefined, "C");
      row.runtime = engine.report.phoneRuntime;
      const started = performance.now();
      row.endResult = await engine.respond(scenario.turns, AbortSignal.timeout(30_000), text => {
        row.serverFirstTextMs ??= performance.now() - started; row.text += text;
      }, false, scenario.voicemail);
      row.status = "completed"; row.usage ??= { input_tokens: 0, output_tokens: 0, source: "no model request" };
      row.events = engine.report.events; await save();
    }
  }
  result.coreChars = PURPOSE_FIRST_CORE.length;
  result.taskChars = spokenAssignment(secretaryInstruction(plan)).length;
  result.status = "completed"; result.endedAt = new Date().toISOString();
  await save();
  console.log(JSON.stringify({ file, status: result.status, coreChars: result.coreChars, taskChars: result.taskChars,
    budget: result.budget, cases: result.cases.map((r: any) => ({ variant: r.variant, scenario: r.scenario,
      chars: r.runtime.promptChars, text: r.text, serverFirstTextMs: r.serverFirstTextMs,
      modelFirstTextMs: r.modelFirstTextMs, usage: r.usage })) }, null, 2));
} catch (e) {
  result.status = "stopped_no_retry"; result.error = e instanceof Error ? e.message : "unknown";
  await save(); console.error(JSON.stringify({ file, status: result.status, error: result.error,
    budget: result.budget })); process.exitCode = 1;
}
