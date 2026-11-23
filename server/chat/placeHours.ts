import type { CallPlan } from "../../shared/callPlan";

export type MapsHours = {
  source: string; fetchedAt: string;
  places: { phone?: string | null; hours?: string[] | null; periods?: {
    open: { day: number; hour?: number; minute?: number };
    close?: { day: number; hour?: number; minute?: number };
  }[] | null }[];
};
const minute = (x: { day: number; hour?: number; minute?: number }) =>
  x.day * 1440 + (x.hour ?? 0) * 60 + (x.minute ?? 0);
/** Weekly Google periods are destination LOCAL time. Unknown/exceptional hours never prove closure. */
export function mapsHoursConflict(plan: CallPlan, evidence: MapsHours, now = Date.now()) {
  const v = plan.taskFrame?.visit;
  if (!v || v.kind !== "visit" || !v.timeZone || !v.localTime || !v.dates.length ||
    evidence.source !== "Google Maps" || !Number.isFinite(Date.parse(evidence.fetchedAt)) ||
    Math.abs(now - Date.parse(evidence.fetchedAt)) > 15 * 60_000) return;
  const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
  const place = evidence.places.find(p => !!p.phone && digits(p.phone) === digits(plan.targetPhone));
  if (!place?.periods?.length) return;
  const [hour, min] = v.localTime.split(":").map(Number);
  const closed = v.dates.filter(date => {
    const t = new Date(date + "T12:00:00Z").getUTCDay() * 1440 + hour * 60 + min;
    return !place.periods!.some(p => {
      if (!p.close) return true; // 24/7 or incomplete schedule: do not declare closed.
      const from = minute(p.open);
      let to = minute(p.close);
      if (to <= from) to += 7 * 1440;
      return [t, t + 7 * 1440].some(x => from <= x && x < to);
    });
  });
  if (closed.length) return { dates: closed, localTime: v.localTime, timeZone: v.timeZone,
    hours: place.hours ?? [], source: evidence.source, fetchedAt: evidence.fetchedAt,
    warning: "Regular Maps hours conflict; confirm special-date opening and handover with staff. Not a guarantee of closure." };
}

/** Bounded, ephemeral, owner+conversation scoped reuse; never a durable user fact. */
export class PlacesEvidenceCache {
  private rows = new Map<string, { value: MapsHours; at: number }>();
  key(history: { userId?: string; conversationId?: string }[]) {
    const m = history.at(-1);
    return m?.userId && m.conversationId ? JSON.stringify([m.userId, m.conversationId]) : undefined;
  }
  put(key: string | undefined, result: unknown) {
    const x = result as MapsHours;
    if (!key || x?.source !== "Google Maps" || !Array.isArray(x.places)) return;
    const minimal = { source: x.source, fetchedAt: x.fetchedAt,
      places: x.places.slice(0, 5).map(p => ({ phone: p.phone, hours: p.hours, periods: p.periods })) };
    if (JSON.stringify(minimal).length > 20_000) return;
    this.rows.delete(key); this.rows.set(key, { value: minimal, at: Date.now() });
    while (this.rows.size > 100) this.rows.delete(this.rows.keys().next().value!);
  }
  get(key: string | undefined) {
    if (!key) return;
    const row = this.rows.get(key);
    if (!row) return;
    if (Date.now() - row.at > 15 * 60_000) { this.rows.delete(key); return; }
    return row.value;
  }
}
