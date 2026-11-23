import type { Pool } from "pg";
import type { ModelRepository } from "../projectModel/repository";
import type { StateStore } from "./store";
import type { CrewProvider } from "./anthropic";
import { DeploymentCycle } from "./deploymentCycle";
import { persistProductEvent } from "./productEffects";
import { readProductSources, reportForProduct } from "./productSources";
import { digest, assignedDeployment } from "./deployPacket";
import { GmailLabMail } from "../callLab/mail";
import { ownerCallsSql } from "../callLab/policy";

export function bindDeploymentCycle(o: {
  environment: string; owner: string; store: StateStore; company: ModelRepository; pool: Pool; provider: CrewProvider;
}) {
  const mail = new GmailLabMail();
  const permitted = async (permission: "books" | "mail") => {
    const s = await o.store.read(), c = s.deploymentCycle;
    return o.environment === "production" && !!s.control.enabled && !s.control.testSeriesId && c?.ownerId === o.owner &&
      !!c.enabled && !!c.product?.permissions[permission];
  };
  const binding = async () => {
    if (!await permitted("mail")) throw Error("DEPLOYMENT_EFFECTS_NOT_APPROVED");
    const row = (await o.pool.query(`SELECT recipient,connection_id,enabled FROM call_lab_controls
      WHERE key=$1 AND owner_id=$2 AND environment=$3`, [`production:${o.owner}`, o.owner, "production"])).rows[0];
    if (!row?.enabled || !row.recipient || !row.connection_id) throw Error("EXISTING_OWNER_MAIL_BINDING_REQUIRED");
    return row;
  };
  let cachedRevision = -1, cachedRows: Promise<any[]> | undefined;
  const readRows = async () => {
    const s = await o.store.read(), c = s.deploymentCycle;
    if (!c?.enabled || !c.packets.length) return [];
    if (cachedRevision !== s.revision) {
      cachedRevision = s.revision;
      cachedRows = o.pool.query(`SELECT j.key,c.user_id,c.lab_mode,c.metadata,c.started_at,c.ended_at,j.report
        FROM (${ownerCallsSql}) c JOIN call_lab_jobs j ON j.call_sid=c.call_sid
          AND j.owner_id=c.user_id AND j.environment=$2
        WHERE c.user_id=$1 AND c.lab_mode IN ('secretary','hint') AND j.status='report_ready'
          AND c.ended_at >= $3::timestamptz ORDER BY c.ended_at DESC LIMIT 30`,
      [o.owner, "production", c.packets[0].createdAt]).then(r => r.rows);
    }
    return cachedRows!;
  };
  return new DeploymentCycle({
    ...o,
    persistProduct: e => persistProductEvent({ repo: o.company, owner: o.owner, canWrite: async () => {
      if (!await permitted("books")) return false;
      const c = (await o.store.read()).deploymentCycle!.product!.cards[e.card.key];
      return !!c && c.criteriaHash === e.card.criteriaHash && !["superseded", "rejected"].includes(c.phase);
    } }, e),
    deliverProduct: async e => mail.sendNotice(await binding(), `${digest(["maria", e.id])}@talkhint-lab.invalid`,
      e.subject, e.body, () => permitted("mail")),
    readProductReply: async e => e.gmailId ? mail.ownerDecision(await binding(), e.gmailId) : null,
    collectSources: async () => {
      const s = await o.store.read(), c = s.deploymentCycle!;
      if (!Object.keys(c.product?.cards ?? {}).length) return c.product!.sources;
      const rows = await readRows();
      return readProductSources({ repo: o.company, owner: o.owner, at: new Date().toISOString(),
        reports: rows.flatMap(row => { const report = reportForProduct(row, c); return report ? [report] : []; }) });
    },
    collectFacts: async () => {
      const s = await o.store.read(), c = s.deploymentCycle;
      if (!c?.enabled || !c.packets.length) return [];
      const rows = await readRows();
      return rows.flatMap(row => {
        const packet = assignedDeployment(c, row);
        if (!packet) return []; // Never attach an older call to the newest hypothesis.
        const report = row.report;
        const letter = report?.team_review?.letter;
        const facts = letter?.planFact ?? (row.lab_mode === "hint" && letter ? [{
          expectation: packet.change.hypothesis, checks: packet.change.checks.pasha,
          fact: letter.execution, limitations: letter.limitations_ru ?? [],
          classification: "План-факт Паши по переданному пакету; QA входных фактов не является приёмкой владельца",
        }] : []);
        return [{ id: row.key, department: row.lab_mode, at: new Date(row.ended_at).toISOString(),
          releaseId: packet.id, retrospective: report?.team_review?.retrospective === true,
          confirmed: report?.qa_status === "QA: принято" && report?.team_review?.confirmed === true &&
            report?.team_review?.deploymentAssignmentId === packet.id && facts.length > 0,
          facts, source: `protected-call-report:${row.key}` }];
      });
    },
  });
}
