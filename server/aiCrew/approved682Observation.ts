import type { CrewState } from "./domain";

/** Only calls attributed to the launched release and received from the existing
 * owner-only report collector count. Retrospective Dev evidence never counts.
 */
export function approved682Observation(s: CrewState) {
  const c = s.deploymentCycle, p = c?.product;
  const activation = s.journal.find(j => j.kind === "approved_682_owner_operation" &&
    (j.detail as any)?.receipt?.action === "activate")?.detail as
    { receipt?: { requestId: string; at: string } } | undefined;
  const receipt = activation?.receipt;
  const card = p?.cards["682@2"];
  if (!c?.enabled || !p || !receipt || card?.phase !== "released") return null;
  const releases = new Set(card.publications.map(x => x.id));
  const seen = new Set<string>();
  const reports = p.sources.reports.filter(r => {
    if (seen.has(r.id) || r.cardKey !== "682@2" || r.department !== "secretary" ||
        r.retrospective || !releases.has(r.releaseId) || !Number.isFinite(Date.parse(r.at)) ||
        Date.parse(r.at) < Date.parse(receipt.at)) return false;
    seen.add(r.id); return true;
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id)).slice(0, 3);
  return { id: `observation:682@2:${receipt.requestId}`, since: receipt.at, target: 3,
    reports, ready: reports.length === 3 };
}
