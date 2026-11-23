import type { CrewState } from "./domain";

export const secretaryMariaMonthlyCeiling = 20_000_000;
export const secretaryMariaLowBalance = 3_000_000;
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
  const limit = Math.min(secretaryMariaMonthlyCeiling, amount(c.monthlyLimitMicroUsd),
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
  const id = `budget-low:682@2:${month}`;
  if (p.notices.some(n => n.id === id)) return;
  p.notices.push({ id, at, kind: "budget", subject: "Мария и Секретарь: осталось меньше $3 месячного бюджета",
    body: `Карточка 682@2. Месяц ${month} (UTC, как в действующих журналах расходов).\n` +
      `Общий предел: $${(wallet.limit / 1e6).toFixed(2)}.\n` +
      `Известный расход: $${(wallet.spent / 1e6).toFixed(6)}; удержанные резервы: $${(wallet.reserved / 1e6).toFixed(6)}.\n` +
      `Доступно: $${(wallet.remaining / 1e6).toFixed(6)}. Новые запросы сверх остатка не запускаются. ` +
      "Это предупреждение, не разрешение повысить лимит или повторить неизвестный расход.",
    sourceIds: [`budget:secretary:${month}`, `budget:maria:${month}`], mail: "draft" });
  return true;
}

export function jointMonthlyReserveFits(s: CrewState, month: string, reserve: number, at: string) {
  const wallet = jointMonthlyBudget(s, month);
  queueMonthlyBudgetWarning(s, month, at);
  return !wallet || amount(reserve) <= wallet.remaining;
}
