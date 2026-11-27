import { initialState } from "./domain";
import { secretaryEvidence } from "./secretaryReview";
import { attachSpeechAudit } from "./secretaryCompact";
import { correctionCandidate } from "./correctionCandidate";
import { ReportCorrectionService, type CorrectionScope } from "./reportCorrection";
import type { StateStore } from "./store";
import { productHash } from "./productHash";

/** Redacted saved Hyatt turns. No audio/provider or paid replay. */
export const hyattTurns = [
  ["guest", "Thank you for calling Hyatt Place, Albuquerque Uptown. If you know your party's extension, please dial it now. For the sales department, press two. For reservations, press three. For the front desk, press zero. Thank you. Have a good day."],
  ["secretary", "Катя нажала 3 (команда отправлена; принятие меню пока неизвестно)."],
  ["secretary", "Hi, do you have a"],
  ["guest", "Hello?"],
  ["secretary", "standard room available for one person tonight?"],
  ["guest", "Yes. I have a king and a double, which was thick."],
  ["secretary", "How much is it for one night?"],
  ["guest", "Let me see."],
  ["guest", "And then are you a HiRewards member?"],
  ["secretary", "I don’t know. What’s the rate for a nonmember for one night?"],
  ["guest", "I have it at one fifty nine before tax."],
  ["secretary", "Okay, thank you. I'll call you back."],
].map(([speaker, text]) => ({ speaker, text }));
export function correctionFixture() {
  const state = initialState();
  // Serialize transactions like CrewStore FOR UPDATE, including concurrent calls.
  let lock: Promise<unknown> = Promise.resolve();
  const store: StateStore = {
    read: async () => structuredClone(state),
    change: work => {
      const result = lock.then(() => {
        const before = structuredClone(state);
        try { return work(state); } catch (e) { Object.assign(state, before); throw e; }
      });
      lock = result.catch(() => {});
      return result;
    },
  };
  const e = secretaryEvidence("Узнать наличие и цену. Не бронировать.", hyattTurns, "saved-hyatt");
  e.intakeSource = { plan_found: true, entry: "gpt_plain", opening_ready: null,
    plan: { goal: "Узнать наличие и цену на одну ночь 26–27 ноября. Не бронировать.",
      sayAsk: ["Hi, do you have a standard room available for one person tonight?", "How much is it for one night?"] } } as any;
  attachSpeechAudit(e);
  e.points = ["Наличие", "Цена", "Прощание и завершение"]; e.pointKinds = ["ask", "ask", "unknown"];
  e.teamIntake = { output: null, note: "TEAM_STAGE_OUTPUT_OR_AUTHORIZATION_NOT_CONFIRMED", primary: {
    entry: "gpt_plain", plan_found: true, status: "не по стандарту", opening_ready: null,
    missing: { point1: "Нет утверждения: source.plan.openingApproval отсутствует.", point2: null,
      point3: null, point4: null, point5: null },
    unanswered: { point1: null, point2: null, point3: null, point4: null, point5: null },
    duties_done: [1, 2, 3, 4].map(duty => ({ duty, done: null,
      evidence: null, note: "Нужна независимая проверка источника" })), note: "Сохранённый ответ, не принят автоматически.",
  } };
  const author = { version: 3, points: [5, 10, 11].map((turn, index) => ({
    index, kind: e.pointKinds![index], status: "выполнено", turn, quote: e.transcript[turn].text,
    reason: "Сохранённый ответ" })),
    naturalness: { verdict: "не проверено", turn: -1, quote: "", reason: "Аудио не проверялось" },
    boundary: [], rapport: "Проверка сохранённого разговора." };
  const review = { version: 3, checks: ["gleb", "leva"].flatMap(role => [0, 1, 2, 3].map(action => ({
    role, action, confirmed: null, turn: -1, quote: "", planPath: null, planQuote: null,
    metric: null, reason: "Проверка не закончена" }))), rapport: "Не принято." };
  const summary = { version: 3, learned: [
    { text: "King и Double доступны.", turn: 5, quote: e.transcript[5].text },
    { text: "$159 за ночь до налогов, после вопроса о nonmember.", turn: 10, quote: e.transcript[10].text },
    { text: "Катя обещала перезвонить; вне разговора действия не проверены.", turn: 11, quote: e.transcript[11].text },
  ], broken: { text: "Не проверено: соблюдение всего стандарта.", turn: -1, quote: "" }, improvement: null,
    planFact: [{ expectation: "Утверждение первой фразы", fact: "Нет данных об утверждении",
      status: "не проверено", turn: -1, quote: "" }] };
  const saved = { author, review, summary }, draft = correctionCandidate(e, saved);
  Object.assign(draft.candidate, { scopeNotes: [{ kind: "full_transcript_assessment",
    text: "В сохранённом разговоре бронирование не оформлялось; действия вне него не проверялись.",
    turns: e.transcript.map((_, turn) => turn) }] });
  const scope: CorrectionScope = { ownerId: "owner", environment: "development", reportKey: productHash("hyatt") };
  const service = new ReportCorrectionService(store, scope, () => new Date("2026-11-27T01:00:00Z"));
  const prepare = () => service.prepare("owner", { reviewerId: "independent-fixture-reviewer",
    callSid: "fixture-hyatt", original: { qa_status: "QA: расхождения не устранены", saved },
    evidence: e, candidate: draft.candidate });
  // TEST-ONLY trusted reviewer simulation; never used to accept the real call.
  const reviewOf = (r: Awaited<ReturnType<typeof prepare>>) => ({
    evidenceHash: r.evidenceHash, candidateHash: r.candidateHash, originalHash: r.originalHash,
    qa: { version: 3, checks: ["gleb", "leva"].flatMap(role => [1, 2, 3, 4].map(action => ({
      role, action, confirmed: true, turn: 5, quote: e.transcript[5].text, planPath: null,
      planQuote: null, metric: null, reason: "Fixture independent review; not actual Hyatt acceptance." }))),
      rapport: "Simulated independent reviewer." },
    summaryAccepted: true, resolutions: r.candidate.review.checks.map(c => ({
      role: c.role, action: c.action, explanation: "Fixture reviewer compared the source and the corrected candidate." })),
    note: "Test-only independent assessment, no real QA performed.",
  });
  return { state, store, e, saved, draft, scope, service, prepare, reviewOf };
}
