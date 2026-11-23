import type { CrewState } from "./domain";

export const secretaryMariaMonthlyCeiling = 20_000_000;
export const secretaryMariaLowBalance = 3_000_000;
/** The owner-approved production cycle only; unrelated labs keep their limits. */
export function monthlyOnly(s: CrewState, activating = false) {
  const c = s.deploymentCycle, card = c?.product?.cards["682@2"];
  return !!(c && (c.enabled || activating) && card && ["accepted", "released"].includes(card.phase) &&
    card.departments.join(",") === "secretary" && !s.control.testSeriesId);
}
function amount(value: number | undefined) {
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || value < 0) throw Error("MONTHLY_BUDGET_INVALID");
  return value;
}
/** One admission bound over the TWO existing ledgers; never copy or reset money.
 * Secretary's ledger already includes Gleb/team stages and Leva/Toma/Seva.
 * Product's ledger already includes Maria and the manager acknowledgements.
 * The global daily ledger overlaps both, so it must NOT be added again.
 */
export function jointMonthlyBudget(s: CrewState, month: string) {
  const c = s.deploymentCycle;
  if (!c?.enabled) return null;
  if (s.secretarySettings?.enabled && s.secretarySettings.ownerId !== c.ownerId)
    throw Error("MONTHLY_BUDGET_OWNER_MISMATCH");
  const product = c.budget[month], secretary = s.secretaryBudget?.[month];
  const additions = (s.sharedMonthlyTopups?.[month] ?? []).reduce((sum, x) => sum + amount(x.amount), 0);
  const limit = monthlyOnly(s) ? secretaryMariaMonthlyCeiling + additions :
    Math.min(secretaryMariaMonthlyCeiling, amount(c.monthlyLimitMicroUsd),
    s.secretarySettings?.enabled ? amount(s.secretarySettings.monthlyLimitMicroUsd) : secretaryMariaMonthlyCeiling);
  const spent = amount(product?.spent) + amount(secretary?.spent);
  const reserved = amount(product?.reserved) + amount(secretary?.reserved);
  return { month, limit, spent, reserved, remaining: limit - spent - reserved };
}

/** Safe to call inside the existing state-store lock before/after any charge.
 * Drafting an alert is free, delivery uses the separate existing mail permission.
 */
export function queueMonthlyBudgetWarning(s: CrewState, month: string, at: string) {
  const wallet = jointMonthlyBudget(s, month), p = s.deploymentCycle?.product;
  const card = p?.cards["682@2"];
  if (!wallet || !wallet.limit || wallet.remaining >= secretaryMariaLowBalance || !p ||
      !card || !["accepted", "released"].includes(card.phase) || card.departments.join(",") !== "secretary") return;
  const round = s.sharedMonthlyTopups?.[month]?.length ?? 0;
  const base = `budget-low:682@2:${month}${round ? `:${round}` : ""}`;
  // A pre-upgrade warning did not offer top-ups. Do not rewrite a sent letter.
  const id = p.notices.some(n => n.id === base && !n.budgetMonth) ? `${base}:topup` : base;
  if (p.notices.some(n => n.id === id)) return;
  const date = new Date(at), nextMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  const daysLeft = Math.ceil((nextMonth - +date) / 86400000);
  const average = wallet.spent / (date.getUTCDate() - 1 + (date.getUTCHours() * 3600 + date.getUTCMinutes() * 60 + date.getUTCSeconds()) / 86400 || 1);
  p.notices.push({ id, at, kind: "budget", budgetMonth: month, budgetRound: round,
    subject: "Мария и Секретарь: осталось меньше $3 месячного бюджета",
    body: `Карточка 682@2. Месяц ${month} (UTC, как в действующих журналах расходов).\n` +
      `Общий предел: $${(wallet.limit / 1e6).toFixed(2)}.\n` +
      `Известный расход: $${(wallet.spent / 1e6).toFixed(6)}; удержанные резервы: $${(wallet.reserved / 1e6).toFixed(6)}.\n` +
      `Доступно: $${(wallet.remaining / 1e6).toFixed(6)}. Новые запросы сверх остатка не запускаются. ` +
      `До конца месяца: ${daysLeft} дн.; средний расход в день: $${(average / 1e6).toFixed(6)}.\n` +
      "Ответьте на это письмо: +10 или +20.\nЭто только предел расходов, не списание с карты.",
    sourceIds: [`budget:secretary:${month}`, `budget:maria:${month}`], mail: "draft" });
  return true;
}

export function applyMonthlyTopup(s: CrewState, noticeId: string, dollars: number, reference: string, at: string) {
  const p = s.deploymentCycle?.product, notice = p?.notices.find(n => n.id === noticeId);
  if (!monthlyOnly(s) || !p?.permissions.mail || !notice || notice.mail !== "sent" ||
      notice.kind !== "budget" || !notice.budgetMonth || notice.budgetRound === undefined ||
      ![10, 20].includes(dollars) || !reference) return false;
  if (notice.replyRecorded) return false;
  notice.replyRecorded = true;
  const month = at.slice(0, 7);
  if (notice.budgetMonth !== month) {
    p.notices.push({ id: `${notice.id}:expired`, at, kind: "budget",
      subject: "Месяц бюджета уже сменился", body: "месяц уже сменился, лимит снова $20",
      sourceIds: [reference], mail: "draft" });
    return false;
  }
  const list = (s.sharedMonthlyTopups ??= {})[month] ??= [];
  // Warning and every reminder share a round. Closing it is atomic with funding;
  // another verified reply to a different letter cannot fund it again.
  const closed = list.some(x => p.notices.find(n => n.id === x.noticeId)?.budgetRound === notice.budgetRound);
  if (closed || notice.budgetRound !== list.length) {
    p.notices.push({ id: `${notice.id}:already-added`, at, kind: "budget",
      subject: "Лимит уже увеличен", body: "уже добавлено", sourceIds: [reference], mail: "draft" });
    return false;
  }
  const warning = p.notices.find(n => n.id.startsWith("budget-low:682@2:") &&
    n.budgetMonth === month && n.budgetRound === notice.budgetRound);
  if (!warning) return false; // A reminder cannot open a funding round itself.
  if (list.some(x => x.noticeId === noticeId || x.reference === reference)) return false;
  list.push({ noticeId, amount: dollars * 1e6, reference, at });
  queueMonthlyBudgetWarning(s, month, at);
  return true;
}

export function queueBudgetWait(s: CrewState, month: string, at: string) {
  queueMonthlyBudgetWarning(s, month, at);
  const p = s.deploymentCycle?.product;
  if (!monthlyOnly(s) || !p) return;
  const id = `budget-wait:${at.slice(0, 10)}`;
  if (p.notices.some(n => n.id === id)) return;
  const round = p.notices.find(n => n.id.startsWith("budget-low:682@2:") && n.budgetMonth === month &&
    n.budgetRound === (s.sharedMonthlyTopups?.[month]?.length ?? 0))?.budgetRound;
  p.notices.push({ id, at, kind: "budget", budgetMonth: month, budgetRound: round,
    subject: "Разборы ожидают увеличения месячного лимита",
    body: "Остатка не хватает на следующий вызов. Звонки сохранены в очереди.\nОтветьте на это письмо: +10 или +20.\nЭто только предел расходов, не списание с карты.",
    sourceIds: [`budget:${month}`], mail: "draft" });
}

/** Charge NEW ambiguous calls at their full bound once. Historical holds stay intact. */
export function chargeUnknown(s: CrewState, r: { day?: string; month?: string; secretaryMonth?: string;
    reserve?: number; reserved?: number; unknownCharged?: number }, secretary: boolean) {
  if (!monthlyOnly(s) || r.unknownCharged !== undefined) return;
  const reserve = r.reserve ?? r.reserved;
  const month = r.month ?? r.secretaryMonth;
  if (!reserve || !r.day || !month) return;
  const department = secretary ? s.secretaryBudget?.[month] : s.deploymentCycle?.budget[month];
  const daily = s.budget[r.day];
  if (!department || !daily || department.reserved < reserve || daily.reserved < reserve)
    throw Error("UNKNOWN_RESERVE_MISSING");
  for (const b of [department, daily]) { b.reserved -= reserve; b.spent += reserve; }
  r.unknownCharged = reserve;
}

export function jointMonthlyReserveFits(s: CrewState, month: string, reserve: number, at: string) {
  const wallet = jointMonthlyBudget(s, month);
  queueMonthlyBudgetWarning(s, month, at);
  return !wallet || amount(reserve) <= wallet.remaining;
}
