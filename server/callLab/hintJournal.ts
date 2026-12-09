import { ReplitConnectors } from "@replit/connectors-sdk";
import type { Pool } from "pg";
import { chicagoDate, hintCallFacts, percentile, summarizeHintCall } from "./hintSummary";

const ROOT = "/repos/Sergalmazfas/Talk-Hint-VM";
const BRANCH = "xcode-chat-actions-2026-11-09";
const PATH = "team/hint-calls.md";
const BEGIN = "<!-- HINT_CALLS:BEGIN -->", END = "<!-- HINT_CALLS:END -->";
type Summary = ReturnType<typeof summarizeHintCall>;
export type LedgerRow = ReturnType<typeof ledgerRow>;

/** Deliberate allowlist: no recipient, goal text, transcript, recording URL or owner speech in GitHub. */
export function ledgerRow(s: Summary) {
  return { id: s.id, date: s.date, environment: s.environment, provider: s.provider, fallback: !!s.fallback,
    total: s.total, used: s.used, percent: s.percent, p50: s.p50, p95: s.p95,
    latencySamples: s.latencySamples, goal: s.goal, costUsd: s.costUsd,
    costEstimated: s.costEstimated, codeVersion: s.codeVersion };
}
const cell = (x: any) => x == null ? "неизвестно" : String(x).replace(/[|\r\n<>]/g, " ").slice(0, 80);
const sec = (x: any) => x == null ? "не измерено" : (x / 1000).toFixed(2) + "с";
const callRow = (r: LedgerRow) =>
  `| ${cell(r.date)} | ${r.environment} | ${r.provider}${r.fallback ? " → прежний DeepHint" : ""} | ${cell(r.total)} / ${cell(r.used)} / ${r.percent === null ? "неясно" : r.percent + "%"} | ${sec(r.p50)} | ${r.goal} | ${r.costUsd === null ? "неизвестно" : "$" + r.costUsd.toFixed(4) + (r.costEstimated ? " оценка" : "")} | ${cell(r.codeVersion)} |`;

export function lastCompleteHintWeek(now: Date) {
  const today = chicagoDate(now)!;
  const date = new Date(today + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  const end = date.toISOString().slice(0, 10);
  date.setUTCDate(date.getUTCDate() - 7);
  return { start: date.toISOString().slice(0, 10), end };
}

export function renderWeeklyHintComparison(rows: LedgerRow[], week: { start: string; end: string }) {
  const lines = [`### Неделя ${week.start} — ${week.end} (America/Chicago, правая граница не включена)`,
    "", "| Среда | Подсказчик | Звонков в журнале | Использовано / всего | p50 / p95 до экрана | Цель да / нет / неясно | Учтено Hint |",
    "|---|---|---:|---|---|---|---|"];
  for (const environment of ["production", "development"]) for (const provider of ["DeepHint", "RealHint"]) {
    const group = rows.filter(r => !r.fallback && r.environment === environment && r.provider === provider &&
      r.date != null && r.date >= week.start && r.date < week.end);
    if (!group.length) continue;
    const measured = group.filter(r => r.used !== null && r.total !== null && r.percent !== null);
    const sum = (key: "used" | "total") => measured.reduce((n, r) => n + (r[key] ?? 0), 0);
    const total = sum("total"), used = sum("used");
    const samples = group.flatMap(r => r.latencySamples);
    const priced = group.filter(r => r.costUsd !== null);
    const cost = priced.reduce((n, r) => n + r.costUsd!, 0);
    lines.push(`| ${environment} | ${provider} | ${group.length} | ${used}/${total} (${total ? Math.round(1000 * used / total) / 10 + "%" : "неясно"}; измерено ${measured.length}/${group.length}) | ${sec(percentile(samples, .5))} / ${sec(percentile(samples, .95))}, n=${samples.length} | ${group.filter(r => r.goal === "достигнута").length} / ${group.filter(r => r.goal === "нет").length} / ${group.filter(r => r.goal === "неясно").length} | ${priced.length ? "$" + cost.toFixed(4) : "неизвестно"} (${priced.length}/${group.length}${priced.some(r => r.costEstimated) ? "; есть оценки" : ""}) |`);
  }
  if (lines.length === 4) lines.push("", "Нет сопоставимых строк DeepHint/RealHint без fallback за эту неделю. Это не доказательство отсутствия звонков.");
  const fallback = rows.filter(r => r.fallback && r.date != null && r.date >= week.start && r.date < week.end).length;
  if (fallback) lines.push("", `Звонков с fallback: ${fallback}; оставлены в журнале, исключены из чистого сравнения моделей.`);
  lines.push("", "Квантили рассчитаны из сохранённых телефонных замеров, не усреднением p50 звонков. Стоимость — только учтённый Hint.");
  return lines.join("\n");
}

/** Preserve manual text outside our one managed region. Malformed data fails closed. */
export function updateHintLedger(content: string, additions: LedgerRow[], now: Date) {
  const start = content.indexOf(BEGIN), end = content.indexOf(END);
  if (start < 0 || end < start || content.indexOf(BEGIN, start + BEGIN.length) >= 0 ||
    content.indexOf(END, end + END.length) >= 0) throw new Error("HINT_JOURNAL_MARKERS_INVALID");
  const region = content.slice(start + BEGIN.length, end), byId = new Map<string, LedgerRow>();
  const comments = region.match(/<!-- hint-call:[^\n]*-->/g) ?? [];
  for (const comment of comments) {
    const match = /^<!-- hint-call:([A-Za-z0-9+/=]+) -->$/.exec(comment);
    if (!match) throw new Error("HINT_JOURNAL_ROW_INVALID");
    let value: any;
    try { value = JSON.parse(Buffer.from(match[1], "base64").toString("utf8")); }
    catch { throw new Error("HINT_JOURNAL_ROW_INVALID"); }
    // Re-allowlist on read: do not propagate arbitrary fields inserted in GitHub.
    if (!/^[a-f0-9]{24}$/.test(value.id) ||
      !["development", "production", "unknown"].includes(value.environment) ||
      !["DeepHint", "RealHint", "KatHint", "LiveHint (исторический)", "неизвестен"].includes(value.provider) ||
      !(value.date === null || /^\d{4}-\d{2}-\d{2}$/.test(value.date)) ||
      !["достигнута", "нет", "неясно"].includes(value.goal) ||
      !["total", "used", "percent", "costUsd"].every(k =>
        value[k] === null || typeof value[k] === "number" && Number.isFinite(value[k]) && value[k] >= 0) ||
      !["p50", "p95"].every(k => value[k] === null ||
        typeof value[k] === "number" && Number.isFinite(value[k]) && Math.abs(value[k]) <= 60_000) ||
      !Array.isArray(value.latencySamples) || value.latencySamples.length > 200 ||
      !value.latencySamples.every((n: any) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 60_000) ||
      !(value.codeVersion === null || /^[a-f0-9]{7,40}$/.test(value.codeVersion)) ||
      typeof value.costEstimated !== "boolean") throw new Error("HINT_JOURNAL_ROW_INVALID");
    if (byId.has(value.id)) throw new Error("HINT_JOURNAL_DUPLICATE_ID");
    byId.set(value.id, ledgerRow(value));
  }
  const visibleRows = region.split("\n### ")[0].split("\n").filter(x => x.startsWith("|")).slice(2);
  const expectedRows = new Set(Array.from(byId.values()).map(callRow));
  if (visibleRows.length !== comments.length || visibleRows.some(x => !expectedRows.has(x)))
    throw new Error("HINT_JOURNAL_VISIBLE_ROW_MISMATCH");
  for (const row of additions) byId.set(row.id, ledgerRow(row as any));
  const rows = Array.from(byId.values()).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.id.localeCompare(b.id));
  const table = ["", "| Дата Chicago | Среда | Подсказчик | Всего / использовано / % | p50 до экрана | Цель | Стоимость Hint | Версия |",
    "|---|---|---|---|---|---|---|---|"];
  for (const r of rows) {
    table.push(callRow(r),
      `<!-- hint-call:${Buffer.from(JSON.stringify(r)).toString("base64")} -->`);
  }
  // Completed weeks are recomputed when late call evidence arrives. Nothing is deleted.
  const currentWeek = lastCompleteHintWeek(now);
  const weeks = new Map([[currentWeek.start, currentWeek]]);
  for (const r of rows) if (r.date && r.date < currentWeek.end) {
    const d = new Date(r.date + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + 7);
    const w = lastCompleteHintWeek(d);
    weeks.set(w.start, w);
  }
  for (const week of Array.from(weeks.values()).sort((a, b) => b.start.localeCompare(a.start)))
    table.push("", renderWeeklyHintComparison(rows, week));
  const next = content.slice(0, start + BEGIN.length) + table.join("\n") + "\n" + content.slice(end);
  if (Buffer.byteLength(next) > 750_000) throw new Error("HINT_JOURNAL_SIZE_LIMIT");
  return next;
}

type Proxy = (path: string, options?: any) => Promise<Response>;
/** Only fixed codes, never provider error bodies, SQL values or credentials. */
export function hintJournalFailure(error: unknown) {
  const e = error as any;
  const known = new Set(["TIMEOUT", "CONNECTION_UNAVAILABLE", "CONTENT_INVALID", "MARKERS_INVALID",
    "ROW_INVALID", "DUPLICATE_ID", "VISIBLE_ROW_MISMATCH", "SIZE_LIMIT", "PAUSED", "CONFLICT"]);
  if (typeof e?.message === "string" && (known.has(e.message.replace(/^HINT_JOURNAL_/, "")) &&
    e.message.startsWith("HINT_JOURNAL_") || /^HINT_JOURNAL_(READ|WRITE)_[1-5][0-9]{2}$/.test(e.message)))
    return e.message;
  if (typeof e?.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return `SQLSTATE_${e.code}`;
  return "HINT_JOURNAL_TRANSPORT_ERROR";
}
async function journalDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("HINT_JOURNAL_TIMEOUT")), 15_000);
      timer.unref();
    })]);
  } finally { if (timer) clearTimeout(timer); }
}
export class HintGitHubJournal {
  private running?: Promise<void>;
  private connectionId?: string;
  private nextAttempt = 0;
  private completedWeek?: string;
  constructor(private sdk = new ReplitConnectors(), private injectedProxy?: Proxy) {}

  schedule(db: Pick<Pool, "query">, environment: string, owner: string) {
    if (this.running) return;
    this.running = this.flush(db, environment, owner)
      .catch(error => console.warn("[HintJournal] Export check failed", hintJournalFailure(error)))
      .finally(() => { this.running = undefined; });
  }

  private async proxy(path: string, options: any = {}) {
    if (this.injectedProxy) return this.injectedProxy(path, options);
    if (!this.connectionId) {
      const connections = await journalDeadline(this.sdk.listConnections({ connector_names: "github-source-control" }));
      for (const c of connections) {
        const r = await journalDeadline(this.sdk.proxy("github-source-control", ROOT, { method: "GET", connectionId: c.id }));
        if (!r.ok) continue;
        const repo: any = await r.json();
        if (repo.full_name?.toLowerCase() === "sergalmazfas/talk-hint-vm" && repo.permissions?.push === true) {
          this.connectionId = c.id;
          break;
        }
      }
      if (!this.connectionId) throw new Error("HINT_JOURNAL_CONNECTION_UNAVAILABLE");
    }
    return journalDeadline(this.sdk.proxy("github-source-control", path, { ...options, connectionId: this.connectionId }));
  }

  async write(rows: LedgerRow[], now: Date, canWrite: () => Promise<boolean> = async () => true) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const read = await this.proxy(`${ROOT}/contents/${PATH}?ref=${BRANCH}`, { method: "GET" });
      if (!read.ok) throw new Error(`HINT_JOURNAL_READ_${read.status}`);
      const file: any = await read.json();
      if (!file.sha || file.encoding !== "base64" || typeof file.content !== "string")
        throw new Error("HINT_JOURNAL_CONTENT_INVALID");
      const before = Buffer.from(file.content, "base64").toString("utf8");
      const after = updateHintLedger(before, rows, now);
      if (after === before) return;
      if (!await canWrite()) throw new Error("HINT_JOURNAL_PAUSED");
      const written = await this.proxy(`${ROOT}/contents/${PATH}`, { method: "PUT",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          message: "Record Hint call measurements and weekly comparison", branch: BRANCH,
          sha: file.sha, content: Buffer.from(after).toString("base64"),
        }) });
      if (written.ok) return;
      if (written.status !== 409 && written.status !== 422)
        throw new Error(`HINT_JOURNAL_WRITE_${written.status}`);
      // Re-read, merge and compare again: never force or clobber another push.
    }
    throw new Error("HINT_JOURNAL_CONFLICT");
  }

  /** Existing durable reports are the retry queue; no schema, background Git or shell. */
  async flush(db: Pick<Pool, "query">, environment: string, owner: string, now = new Date()) {
    if (+now < this.nextAttempt) return;
    this.nextAttempt = +now + 60_000;
    const pending = await db.query(`SELECT j.key,j.report,j.call_sid,c.metadata,c.started_at,c.ended_at,
      md5(j.report::text) AS report_hash,
      md5((COALESCE(c.metadata,'{}'::jsonb)-'hintCallJournal')::text) AS facts_hash
      FROM call_lab_jobs j
      JOIN calls c ON c.call_sid=j.call_sid AND c.user_id=j.owner_id
      WHERE j.environment=$1 AND j.owner_id=$2 AND j.status='report_ready'
      AND j.report->>'mode'='hint' AND j.report->>'synthetic' IS DISTINCT FROM 'true'
      AND j.report->>'mail_form_version'='5'
      AND (c.metadata#>>'{hintCallJournal,reportHash}' IS DISTINCT FROM md5(j.report::text)
        OR c.metadata#>>'{hintCallJournal,factsHash}' IS DISTINCT FROM
          md5((COALESCE(c.metadata,'{}'::jsonb)-'hintCallJournal')::text))
      ORDER BY j.created_at LIMIT 10`, [environment, owner]);
    const week = lastCompleteHintWeek(now).start;
    if (!pending.rows.length && this.completedWeek === week) return;
    try {
      const rows = pending.rows.map(c => ledgerRow(summarizeHintCall(c.report,
        hintCallFacts({ ...c, environment }))));
      await this.write(rows, now, async () => {
        const control = await db.query("SELECT enabled FROM call_lab_controls WHERE key=$1",
          [`${environment}:${owner}`]);
        return control.rows[0]?.enabled === true;
      });
      for (const row of pending.rows) await db.query(`UPDATE calls SET metadata=
        jsonb_set(COALESCE(metadata,'{}'::jsonb),'{hintCallJournal}',$3::jsonb,true)
        WHERE call_sid=$1 AND user_id=$2`, [row.call_sid, owner, JSON.stringify({
          version: 1, reportHash: row.report_hash, factsHash: row.facts_hash, at: now.toISOString(),
        })]);
      this.completedWeek = week;
    } catch (error) {
      // An ambiguous successful PUT is safe: next GET/upsert recognises the same call.
      // Never marks an export sent on failure and never blocks the per-call email.
      this.nextAttempt = +now + 5 * 60_000;
      this.connectionId = undefined;
      console.warn("[HintJournal] GitHub export pending; retry scheduled; private reports retained", hintJournalFailure(error));
    }
  }
}
