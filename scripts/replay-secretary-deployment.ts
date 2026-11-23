/**
 * Explicit owner-approved Dev replay. No database, phone or mail transport.
 * --paid permits ONE durable series, maximum $2 including Maria/delegated acknowledgements.
 * Existing ledger forbids re-running a paid series, even after a crash.
 */
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { initialModel } from "../server/projectModel/seed";
import { applyCommand } from "../server/projectModel/domain";
import { ProductCrewService } from "../server/productCrew/service";
import { deployRoleCommands, releaseRoles, releaseRoleHash } from "../server/productCrew/deployRoles";
import { orgHash } from "../server/productCrew/approvedOrgR1324";
import * as CompactProtocol from "../server/aiCrew/secretaryCompact";
import * as DeployProtocol from "../server/aiCrew/deployPacket";
import { textHash } from "../server/productCrew/knowledgeAppend";
import { AnthropicCrewProvider, CrewProviderError, CREW_SYSTEM, type CrewProvider } from "../server/aiCrew/anthropic";
import { initialState, type CrewState } from "../server/aiCrew/domain";
import { compactIntakeInput, compactIntakeValidator, compactInput, compactFailures,
  compactSchema, nativeShape, attachSpeechAudit, compactMailLines } from "../server/aiCrew/secretaryCompact";
import { intakeJsonSchema, normalizeIntakeWire } from "../shared/teamReview";
import { secretaryHash, secretaryCharacters, SECRETARY_AGENTS } from "../server/aiCrew/secretaryReview";
import { DeploymentCycle, configureDeploymentCycle, observeDeployment, mariaLetter } from "../server/aiCrew/deploymentCycle";
import { previewLearning } from "../server/aiCrew/deploymentEffects";
import release from "../docs/releases/current.json";
import type { ModelCommand } from "../shared/projectModel";

const out = process.argv.includes("--final-free") ? "generated-artifacts/secretary-682/final-free" :
  "generated-artifacts/secretary-682", paid = process.argv.includes("--paid") && !process.argv.includes("--final-free");
const json = async (name: string, value: unknown) => writeFile(`${out}/${name}`, JSON.stringify(value, null, 2) + "\n");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
async function exists(path: string) { try { await access(path); return true; } catch { return false; } }
const sanitize = (value: unknown) => JSON.parse(JSON.stringify(value)
  .replace(/Quinson Davis/g, "[CONTACT_1]").replace(/Sergey Korobeynikov/g, "Sergey")
  .replace(/\+1\d{10}/g, "[PHONE_1]").replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[EMAIL]"));
async function prepareOrg() {
  const prefix = "generated-artifacts/talkhint-org-1340/package";
  const source = await Promise.all(["raw-structure", "raw-documents", "raw-elements"].map(f =>
    readFile(`${prefix}/${f}.json`, "utf8").then(JSON.parse)));
  let state = { ...initialModel(), revision: 1340, documents: source[1], elements: source[2],
    hypothesisContext: { selectedId: "new-country", primaryId: "new-country",
      options: [{ id: "new-country", title: "Read-only source snapshot, isolated preview" }] },
    operatingModel: { revisions: [{ version: 124, at: "2026-11-18T17:36:27.425884Z", actor: "readonly snapshot",
      data: source[0] }] } };
  const original = structuredClone(state), requests: unknown[] = [];
  for (const roleId of Object.keys(releaseRoles)) {
    const select = (s: typeof state) => s.documents.find((d: any) => {
      try { return JSON.parse(d.text).visualPassport?.roleId === roleId; } catch { return false; } });
    const before = select(state), nodeBefore = state.operatingModel.revisions.at(-1)!.data.nodes.find((n: any) => n.id === roleId);
    const request = { revision: state.revision, requestId: randomUUID(), reason: "Preview only — no real repository",
      ownerDecisionRef: "PENDING_OWNER_APPROVAL_NOT_EXECUTED", roleId, packageHash: releaseRoleHash,
      documentHash: before ? textHash(before.text) : null, nodeHash: nodeBefore ? orgHash(nodeBefore) : null };
    // This export is deliberately NOT a repository-write test: the read-only
    // structure/docs subset excludes competitor/analyst namespace and history.
    // Real domain/atomic receipt validation is covered by deployLearning.test.ts.
    const change = deployRoleCommands(state, request);
    for (const command of change.commands) {
      if (command.type === "saveDocument" || command.type === "createDocument") {
        const d = { ...command, updatedAt: new Date().toISOString() } as any; delete d.type;
        const i = state.documents.findIndex((d: any) => d.id === command.id);
        if (i < 0) state.documents.push(d); else state.documents[i] = d;
      } else if (command.type === "saveOperatingModel") {
        state.operatingModel.revisions = [{ version: command.baseVersion + 1, at: new Date().toISOString(),
          actor: "PREVIEW_NOT_COMMITTED", data: command.data }];
      }
      state.revision++;
    }
    state.revision++; // The normal tool would add one atomic receipt, not generated here.
    const receipt = { simulated: true, realWrites: 0, expectedRevisionOnly: state.revision,
      notARepositoryValidation: true };
    await json(`role-${roleId}.json`, { previewOnly: true, realRevisionUnchanged: 1340,
      before: { node: nodeBefore ?? null, passport: before ? JSON.parse(before.text) : null },
      after: { node: state.operatingModel.revisions.at(-1)!.data.nodes.find((n: any) => n.id === roleId),
        passport: JSON.parse(select(state)!.text) }, request, simulatedReceipt: receipt });
    requests.push(request);
  }
  await json("org-package.json", { sourceRevision: 1340,
    sourceRootHash: "b0a62ce284a691ec947dca2e96ef89f0306df97d0398a73ad782e47e4ce48d2c",
    realWrites: 0, simulatedRevisionAfter: state.revision, packageHash: releaseRoleHash, requests });
  return original;
}
async function main() {
  await mkdir(out, { recursive: true });
  if (paid && await exists(`${out}/ledger.json`)) throw Error("PAID_SERIES_ALREADY_EXISTS_NO_RETRY");
  const org = await prepareOrg();
  const sourceText = await readFile("generated-artifacts/secretary-team-audit/source-evidence.json", "utf8");
  const source = JSON.parse(sourceText), evidence = sanitize(source.crewTask.secretaryReview.evidence);
  delete evidence.teamIntake; delete evidence.expectations; delete evidence.measurements;
  evidence.retrospective = true;
  attachSpeechAudit(evidence, ["Sergey", "Katya", "Катя", "[CONTACT_1]"]);
  await json("code-audit.json", evidence.speechAudit);
  await json("source.json", { originalFileHash: sha(sourceText), scope: "Saved, already available transcript only; no new call/audio",
    startedAt: source.call.started_at, endedAt: source.call.ended_at, codeVersion: evidence.codeVersion,
    originalCallSid: source.call.call_sid, redactedEvidence: evidence,
    legacyValidationFailures: source.crewTask.secretaryReview.validationFailures,
    note: "New standard evaluated retrospectively; not a post-Publish causal comparison." });
  await json("old-report.json", sanitize({ succeeded: source.storedReport?.secretaryReview?.succeeded ??
    source.storedReport?.secretary_review?.succeeded ?? source.storedReport?.succeeded,
    team: source.storedReport?.team_review, summary: source.storedReport?.secretary_summary }));
  const p = { ...sanitize(source.crewTask.secretaryReview), evidence,
    evidenceHash: secretaryHash(evidence), characters: secretaryCharacters(org), status: "author",
    outputVersion: 3, validationFailures: {} } as any;
  delete p.authorId; delete p.reviewId; delete p.summaryId; delete p.error;
  const state = initialState(), taskId = "isolated-dev-replay";
  const now = new Date().toISOString();
  const build = { commit: null, dirty: true, sourceHash: sha(JSON.stringify(release)), builtAt: now,
    taskRef: "682", deployment: release.deployment, provenance: "Dev replay package, not a production build" };
  const packet = (await import("../server/aiCrew/deployPacket")).deploymentPacket(build, now);
  await json("deployment-packet.json", packet);
  await json("gleb-input.json", JSON.parse(compactIntakeInput(evidence)));
  if (!paid) {
    const savedIntakePath = "generated-artifacts/secretary-682/gleb-result.json";
    if (await exists(savedIntakePath)) {
      const actual = JSON.parse(await readFile(savedIntakePath, "utf8")).raw;
      const valid = compactIntakeValidator(evidence.intakeSource).safeParse(normalizeIntakeWire(JSON.parse(actual.text)));
      evidence.teamIntake = { output: valid.success ? valid.data : null, primary: JSON.parse(actual.text),
        note: "Previously paid Gleb output reused read-only, no new model request." };
      p.evidenceHash = secretaryHash(evidence);
    }
    await json("protocol-gleb.json", { executed: false, system: CREW_SYSTEM,
      input: JSON.parse(compactIntakeInput(evidence)), wireSchema: intakeJsonSchema });
    for (const stage of ["author", "review", "summary"]) {
      p.status = stage;
      await json(`protocol-${stage}.json`, { executed: false, upstreamComplete: stage === "author",
        note: "Current fixed protocol; QA/Seva input is incomplete because Leva has no confirmed result. DO NOT execute as a ready job.",
        system: CREW_SYSTEM, inputTemplate: JSON.parse(CompactProtocol.compactInput(state, p, taskId)),
        wireSchema: CompactProtocol.nativeShape(CompactProtocol.compactSchema(stage)) });
    }
    await json("protocol-maria.json", { executed: false, system: CREW_SYSTEM,
      wireSchema: DeployProtocol.mariaNativeSchema,
      fullDynamicInstructionsSource: "server/aiCrew/deploymentCycle.ts; supplied in source-code/",
      note: "Maria was NOT run. There is no factual Maria journal/passport entry or departmental acknowledgement." });
    await json("prepare-result.json", { paid: false, actualCostMicroUsd: 0, orgWrites: 0,
      firstProbe: evidence.speechAudit.firstPhrase, longest: evidence.speechAudit.longest }); return;
  }
  type PaidEntry = { id: string; model: string; input: string; schema: unknown; at: string; maxTokens: number; reserve: number;
    status: string; raw?: string; usage?: unknown; cost?: number; http?: unknown; stopReason?: string };
  const ledger: { limitMicroUsd: number; spent: number; reserved: number; entries: PaidEntry[] } =
    { limitMicroUsd: 2_000_000, spent: 0, reserved: 0, entries: [] };
  // Exclusive creation is the durable series lock, before any provider request.
  await writeFile(`${out}/ledger.json`, JSON.stringify(ledger, null, 2), { flag: "wx" });
  const flush = () => json("ledger.json", ledger), api = new AnthropicCrewProvider();
  let sequence = 0;
  const checked: CrewProvider = { listModels: () => api.listModels(),
    async message(model, input, maxTokens, signal, options) {
      const inRate = model === "claude-opus-5-5" ? 4 : 2, outRate = inRate * 5;
      if (!["claude-opus-5-5", "claude-sonnet-5-5"].includes(model)) throw Error("UNAPPROVED_MODEL");
      const reserve = (Buffer.byteLength(input + CREW_SYSTEM + JSON.stringify(options?.schema)) + 4096) * inRate + maxTokens * outRate;
      if (ledger.spent + ledger.reserved + reserve > ledger.limitMicroUsd) throw Error("SERIES_BUDGET_NOT_RESERVED");
      const entry: PaidEntry = { id: String(++sequence), model, input, schema: options?.schema, maxTokens,
        at: new Date().toISOString(), reserve, status: "running" };
      ledger.entries.push(entry); ledger.reserved += reserve; await flush();
      try {
        const result = await api.message(model, input, maxTokens, signal, options);
        Object.assign(entry, { raw: result.text, usage: result.usage, http: result.http, stopReason: result.stopReason });
        if (result.model !== model || !Number.isSafeInteger(result.usage.input_tokens) || result.usage.input_tokens < 0 ||
          !Number.isSafeInteger(result.usage.output_tokens) || result.usage.output_tokens < 0) throw Error("ACTUAL_USAGE_UNKNOWN");
        const cost = result.usage.input_tokens * inRate + result.usage.output_tokens * outRate;
        ledger.reserved -= reserve; ledger.spent += cost;
        Object.assign(entry, { status: "known", raw: result.text, usage: result.usage, cost,
          http: result.http, stopReason: result.stopReason });
        await flush();
        if (cost > reserve || ledger.spent + ledger.reserved > ledger.limitMicroUsd) throw Error("RESERVE_EXCEEDED_STOP");
        return result;
      } catch (error) {
        if (error instanceof CrewProviderError) Object.assign(entry, { failure: error.category, http: error.http });
        if (entry.status === "running") entry.status = "unknown_no_retry_reserve_retained";
        await flush(); throw Error("PAID_SERIES_STOPPED_NO_RETRY");
      }
    } };
  const available = await checked.listModels();
  if (!SECRETARY_AGENTS.every(a => available.some(m => m.id === a.modelId))) throw Error("APPROVED_MODELS_NOT_AVAILABLE_NO_PAID_CALL");
  const intakeResponse = await checked.message("claude-sonnet-5-5", compactIntakeInput(evidence), 2600,
    AbortSignal.timeout(120000), { schema: intakeJsonSchema });
  const intake = compactIntakeValidator(evidence.intakeSource).safeParse(normalizeIntakeWire(JSON.parse(intakeResponse.text)));
  evidence.teamIntake = { output: intake.success ? intake.data : null,
    primary: JSON.parse(intakeResponse.text), note: intake.success ? "Dev replay" : intake.error.issues.map(i => `${i.path}:${i.message}`).join("; ") };
  await json("gleb-result.json", { raw: intakeResponse, validation: intake.success ? [] : intake.error.issues });
  for (const stage of ["author", "review", "summary"]) {
    p.status = stage; p.evidenceHash = secretaryHash(evidence);
    const input = compactInput(state, p, taskId);
    const index = stage === "author" ? 0 : stage === "review" ? 1 : 2, a = SECRETARY_AGENTS[index];
    const r = await checked.message(a.modelId, input, stage === "review" ? 3600 : 2800,
      AbortSignal.timeout(150000), { schema: nativeShape(compactSchema(stage)) });
    const output = JSON.parse(r.text), failures = compactFailures(stage, output, evidence);
    p.validationFailures[stage] = failures;
    const id = `document-${stage}`;
    state.documents.push({ id, taskId, runId: stage, agentId: a.agentId, at: now, text: JSON.stringify(output), status: "proposed" });
    if (stage === "author") { p.authorId = id; p.authorValid = failures.length === 0; }
    if (stage === "review") { p.reviewId = id; p.verdict = !failures.length && p.authorValid && intake.success &&
      output.checks.every((c: any) => c.confirmed === true) ? "confirmed" : "not_confirmed"; }
    if (stage === "summary") p.summaryId = id;
    await json(`${stage}-result.json`, { input: JSON.parse(input), schema: nativeShape(compactSchema(stage)), raw: r, failures });
  }
  const last = JSON.parse(state.documents.find(d => d.id === p.summaryId)!.text);
  const team = { version: 3, letter: last, confirmed: p.verdict === "confirmed" && !p.validationFailures.summary.length };
  await writeFile(`${out}/seva-letter.txt`, compactMailLines(team).join("\n") +
    "\nЭто сохранённый старый звонок, не новый звонок и не эффект нового Publish. Письмо не отправлено.\n");
  await json("seva-plan-fact.json", last.planFact);
  const memory = { async read() { return structuredClone(state); },
    async change<T>(fn: (s: CrewState) => T) { const result = fn(state); state.revision++; await json("isolated-runtime.json", state); return result; } };
  state.control.enabled = true; state.control.dailyLimitMicroUsd = 2_000_000;
  configureDeploymentCycle(state, "isolated-dev-owner", { revision: state.revision, enabled: true,
    writesApproved: false, compactSecretaryEnabled: true, approvalRef: "Owner approved one Dev replay ≤$2, no real effects",
    monthlyLimitMicroUsd: 2_000_000 });
  observeDeployment(state, build, now);
  state.deploymentCycle!.facts.push({ id: taskId, releaseId: packet.id, department: "secretary", at: now,
    confirmed: team.confirmed, retrospective: true, facts: last.planFact, source: "Saved McDonalds 2026-11-23 01:47Z, tested against NEW standard" });
  await new DeploymentCycle({ environment: "production", store: memory, provider: checked, now: () => new Date(now) }).tick();
  // Environment here is an isolated in-memory harness required to exercise the production-only worker.
  // No Postgres/normalized repo/Gmail/Retell is passed to this worker.
  const event = state.deploymentCycle!.events[0];
  await json("maria-result.json", event);
  if (event.status !== "done" || !event.output) throw Error("MARIA_NOT_CONFIRMED_NO_RETRY");
  await writeFile(`${out}/maria-letter.txt`, mariaLetter(event) + "\nЧерновик Dev, не отправлен.\n");
  await json("proposed-existing-document-records.json", { previewOnly: true, realWrites: 0,
    records: previewLearning(org, event) });
  await json("result.json", { actualCostMicroUsd: ledger.spent, reserveMicroUsd: ledger.reserved, limitMicroUsd: ledger.limitMicroUsd,
    paidCalls: ledger.entries.length, validationFailures: p.validationFailures, intakeValid: intake.success,
    ownerAcceptance: null, noPublish: true, newCountryWrites: 0, mailSent: 0, phoneCalls: 0, retrospective: true });
}
main().catch(async (error) => {
  await mkdir(out, { recursive: true });
  await json("stopped.json", { status: "stopped-no-retry", reason: error instanceof Error ? error.message.slice(0, 1200) : "UNVERIFIED_ERROR",
    note: "Inspect durable ledger and partial outputs. No production, mail or new-country effects." });
  console.error(`DEV_REPLAY_STOPPED: see ${out}/stopped.json and ledger.json if a paid series was started`); process.exitCode = 1;
});
