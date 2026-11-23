import type { CrewState } from "./domain";
export type ObservationCall = { callId: string; startedAt: string; releaseId: string };
export function observationActivation(s: CrewState) {
  return (s.journal.find(j => j.kind === "approved_682_owner_operation" &&
    (j.detail as any)?.receipt?.action === "activate")?.detail as
    { receipt?: { requestId: string; at: string } } | undefined)?.receipt;
}
/** Candidates come from owner call history, NOT ready reports. Freeze all three
 * IDs as soon as their starts exist, even if every report is still pending.
 */
export function pin682Calls(s: CrewState, candidates: ObservationCall[]) {
  const p = s.deploymentCycle?.product, receipt = observationActivation(s);
  if (!p || !receipt || !s.deploymentCycle?.enabled) return;
  const releases = new Set(p.cards["682@2"]?.publications.map(x => x.id) ?? []);
  const prior = p.observation682;
  if (prior && prior.activationId !== receipt.requestId) throw Error("OBSERVATION_ACTIVATION_CHANGED");
  if (prior?.sealed) return;
  const byId = new Map<string, ObservationCall>();
  for (const row of [...(prior?.slots ?? []), ...candidates]) {
    if (!row.callId || !Number.isFinite(Date.parse(row.startedAt)) ||
        Date.parse(row.startedAt) < Date.parse(receipt.at) || !releases.has(row.releaseId)) continue;
    const old = byId.get(row.callId);
    if (old && (old.startedAt !== row.startedAt || old.releaseId !== row.releaseId)) throw Error("OBSERVATION_CALL_CHANGED");
    byId.set(row.callId, row);
  }
  const slots = Array.from(byId.values()).sort((a, b) =>
    Date.parse(a.startedAt) - Date.parse(b.startedAt) || a.callId.localeCompare(b.callId)).slice(0, 3);
  p.observation682 = { activationId: receipt.requestId, slots, sealed: slots.length === 3 };
}
export function approved682Observation(s: CrewState) {
  const c = s.deploymentCycle, p = c?.product, receipt = observationActivation(s);
  const card = p?.cards["682@2"], window = p?.observation682;
  if (!c?.enabled || !p || !receipt || card?.phase !== "released") return null;
  const slots = window?.activationId === receipt.requestId ? window.slots : [];
  const reports = slots.flatMap(slot => {
    const report = p.sources.reports.find(r => r.callId === slot.callId && r.cardKey === "682@2" &&
      r.department === "secretary" && !r.retrospective && r.releaseId === slot.releaseId &&
      Date.parse(r.startedAt ?? "") === Date.parse(slot.startedAt));
    return report ? [report] : [];
  });
  return { id: `observation:682@2:${receipt.requestId}`, since: receipt.at, target: 3,
    slots, reports, ready: slots.length === 3 && reports.length === 3 };
}
