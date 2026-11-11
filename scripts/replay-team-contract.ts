/**
 * Explicit, bounded diagnostic of TWO saved owner calls. No phone/mail/DB clients.
 * State is persisted between requests. Never delete state to retry an unknown.
 * Run only with the owner's permission to analyse these snapshots.
 */
import fs from "node:fs";
import path from "node:path";
import { initialState, type CrewState } from "../server/aiCrew/domain";
import { AnthropicCrewProvider } from "../server/aiCrew/anthropic";
import { CrewRuntime } from "../server/aiCrew/runtime";
import { configureSecretary, secretaryEvidence, queueSecretaryReview, SECRETARY_AGENTS } from "../server/aiCrew/secretaryReview";
import { reviewSecretaryCall } from "../server/aiCrew/secretaryAutomation";
import { runTeamStage } from "../server/aiCrew/teamStage";
import { runHintTeamReview } from "../server/callLab/teamReview";
import { labAnalysisFailure } from "../server/callLab/process";
import { renderProcessLetter } from "../server/callLab/processReport";
import { intakeJsonSchema, intakeForSource, teamIntakeInput, teamDuties, teamMailHeader } from "../shared/teamReview";
import type { StateStore } from "../server/aiCrew/store";

const dir = path.resolve(process.argv[2] ?? "generated-artifacts/team-standards-2026-11-11");
if (!process.argv.includes("--paid-analysis-approved")) {
  throw Error("Explicit --paid-analysis-approved required. This analyses saved text, never calls a telephone.");
}
const owner = "offline-owner-snapshot"; // Not a credential or real user ID.
const sources: any[] = JSON.parse(fs.readFileSync(path.join(dir, "private-replay-input.json"), "utf8"));
const provider = new AnthropicCrewProvider();
const stateFile = path.join(dir, "private-replay-state.json");
let state: CrewState;
if (fs.existsSync(stateFile)) state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
else {
  state = initialState(); state.control.enabled = true; state.control.dailyLimitMicroUsd = 1e6;
  configureSecretary(state, true, 20e6, owner, "2000-01-01T00:00:00Z", SECRETARY_AGENTS.map(a => a.modelId));
}
const save = (name: string, value: any) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2) + "\n");
const store: StateStore = { read: async () => structuredClone(state), change: async fn => {
  const value = fn(state); state.revision++; save("private-replay-state.json", state); return value;
} };
save("private-replay-state.json", state);
function step(role: string, duties: readonly string[], output: any, checker: string, checks?: any[], note?: string) {
  return { role, input_summary: "Сохранённый снимок этого звонка; другие звонки не использованы",
    output, duties_done: duties.map((duty, i) => {
      const d = output?.duties_done?.find((x: any) => x.duty === i+1) ??
        output?.teamReview?.duties_done?.find((x: any) => x.duty === i+1);
      return { duty, done: d?.done ?? null, evidence: d?.evidence ?? null,
        note: d?.note ?? (d ? null : "Модель не выдала отдельную отметку об этом действии; см. сырой output.") };
    }), checked_by: checker, check_result: checks ? {
      confirmed: checks.filter(x => x.confirmed === true), rejected: checks.filter(x => x.confirmed === false),
      missed: checks.filter(x => x.confirmed === null),
    } : { confirmed: null, rejected: null, missed: null, note: "Нет отдельной сохранённой проверки этих действий." },
    note: note ?? null };
}
for (const mode of ["secretary", "hint"] as const) {
  const src = sources.find(x => x.mode === mode);
  if (!src) throw Error("SAVED_CALL_MISSING");
  if (fs.existsSync(path.join(dir, `run_${mode}.json`))) continue; // No blind reruns.
  let report: any, steps: any[], intake: any;
  if (mode === "secretary") {
    const evidence = { ...src.secretary_evidence,
      ...secretaryEvidence(src.instruction, src.transcript_turns, src.secretary_evidence?.codeVersion ?? "unknown") };
    const receipt = await runTeamStage({ store, provider, environment: "production", owner, sourceOwner: owner,
      callId: src.call_id, mode, stage: "intake", input: teamIntakeInput(mode, evidence.intakeSource),
      schema: intakeJsonSchema, validator: intakeForSource(evidence.intakeSource!) });
    evidence.teamIntake = { output: receipt.output, note: receipt.note }; intake = receipt.output;
    const task = await store.change(s => queueSecretaryReview(s, owner, src.call_id, evidence,
      src.secretary_characters ?? {}, new Date().toISOString()));
    const runtime = new CrewRuntime(store, provider, "production");
    for (let n=0; n<3 && !["reported","blocked"].includes(state.tasks.find(t => t.id === task.id)!.secretaryReview!.status); n++)
      await runtime.tick();
    runtime.stopLocal();
    const p = state.tasks.find(t => t.id === task.id)!.secretaryReview!;
    const raw = (id?: string) => {
      const text = state.documents.find(d => d.id === id)?.text;
      if (!text) return null; try { return JSON.parse(text); } catch { return text; }
    };
    const author = raw(p.authorId), qa = raw(p.reviewId), letter = raw(p.summaryId);
    const review = await reviewSecretaryCall({ user_id: owner, call_sid: src.call_id, ended_at: new Date().toISOString(),
      started_at: "2026-11-10T21:13:00Z", lab_mode: "secretary", metadata: {} },
    { user_id: owner, call_sid: src.call_id }, owner, "production", new Date(),
    { environment: "production", store: () => store, model: async () => ({ documents: [] } as any) });
    const complete = review && !review.pending ? review : null;
    report = { mode, environment: "development", synthetic: false, execution: "offline_saved_call_review",
      qa_status: p.verdict === "confirmed" ? "QA: принято" : "НЕ ПРОВЕРЕНО QA",
      secretary_summary: complete?.summaryTop, secretaryReview: complete,
      team_review: complete?.teamReview ?? { intake, confirmed: false, qa: null, note: p.error ?? "Цепочка не завершена" },
      action_reports: [{ id: "offline-review", role: "SECRETARY", at: new Date().toISOString(),
        assigned: "Разобрать сохранённый Walmart", outcome: "partial", succeeded: complete?.succeeded ?? [],
        failed: complete?.failed ?? [p.error ?? "Цепочка не завершена"], needsOwner: [], source: "saved-call" }] };
    steps = [step("Глеб", teamDuties.gleb, receipt.output, "Тома", qa?.teamReview?.intake_checks, receipt.note),
      step("Лёва", teamDuties.leva, author, "Тома", qa?.teamReview?.author_checks),
      step("Тома", teamDuties.toma, qa, "владелец"), step("Сева", teamDuties.seva, letter, "Тихон + владелец")];
  } else {
    try {
      report = await runHintTeamReview(null as any, src.source, owner, "production", {}, { store, provider });
    } catch (error) {
      const saved = Object.values(state.postCallStages ?? {}).find(r => r.mode === "hint" && r.stage === "intake");
      let previous = null; try { if (saved?.status === "done") previous = JSON.parse(saved.text!); } catch {}
      report = { mode: "hint", execution: "analysis_not_completed", qa_status: "НЕ ПРОВЕРЕНО QA",
        qa_issues: [labAnalysisFailure(error).code], team_review: { intake: previous, qa: null, confirmed: false,
          note: labAnalysisFailure(error).code, raw: {} } };
    }
    const t = report.team_review; intake = t.intake;
    steps = [step("Паша", teamDuties.pashaIntake, t.intake, "Фома", t.qa?.intake_checks, t.note),
      step("Замир", teamDuties.zamir, t.raw?.author ?? report.analysis, "Фома", t.qa?.author_checks),
      step("Фома", teamDuties.foma, t.raw?.qa ?? null, "владелец"),
      step("Паша", teamDuties.pashaEmail, t.letter, "Тихон + владелец", undefined, t.note)];
  }
  report.email_header = teamMailHeader(report);
  const mail = renderProcessLetter(report);
  fs.writeFileSync(path.join(dir, `email_${mode}.txt`), mail.subject + "\n\n" + mail.body + "\n");
  save(`report_${mode}.json`, report);
  save(`run_${mode}.json`, { call_id: src.call_id, entry: intake?.entry ?? null,
    plan_found: intake?.plan_found ?? null, steps, email_first_lines: report.email_header,
    note: "Новый AI-разбор сохранённого звонка. Не телефонный replay, не новое письмо Gmail. Вход без метаданных — null; состояние QA не является приёмкой владельцем.",
    phone_calls: 0, mails_sent: 0 });
  console.log(JSON.stringify({ mode, saved_call: src.call_id, stages: steps.map(s => ({ role: s.role, has_output: s.output !== null })),
    qa_status: report.qa_status, phone_calls: 0 }));
}
save("usage.json", { daily: state.budget, secretary: state.secretaryBudget,
  receivers: Object.values(state.postCallStages ?? {}).map(r => ({
    role: r.role, mode: r.mode, status: r.status, model: r.model, usage: r.usage ?? null, costMicroUsd: r.cost ?? null,
    note: r.note ?? null })),
  note: "Это изолированный Dev-разбор. Тарифы Anthropic заморожены в коде. Стоимость Python-worker не выдумывалась; его usage — в report_hint.json." });
