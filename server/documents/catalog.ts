import type { Pool } from "pg";
import seed from "./catalog.seed.json";
import { documentDefinition, type DocumentDefinition } from "./contracts";
import { createHash } from "node:crypto";

export class DocumentCatalog {
  private seeded?: Promise<void>;
  constructor(private pool: Pool) {}
  async all(user?: string): Promise<DocumentDefinition[]> {
    // Data seed only, no startup DDL or overwrite of owner-maintained records.
    await (this.seeded ??= this.seed().catch(e => { this.seeded = undefined; throw e; }));
    const rows = await this.pool.query(`SELECT DISTINCT ON(id) definition
      FROM document_types WHERE user_id IS NULL OR user_id=$1 ORDER BY id,version DESC LIMIT 200`, [user ?? null]);
    return rows.rows.map(r => documentDefinition.parse(r.definition));
  }
  private async seed() {
    for (const raw of seed) {
      const d = documentDefinition.parse(raw);
      await this.pool.query(`INSERT INTO document_types(id,version,definition) VALUES($1,$2,$3::jsonb)
        ON CONFLICT(id,version) DO NOTHING`, [d.id, d.version, JSON.stringify(d)]);
    }
  }
  async active(user?: string) { return (await this.all(user)).filter(d => d.enabled); }
  async version(id: string, version: number, user?: string) {
    const r = await this.pool.query("SELECT definition FROM document_types WHERE id=$1 AND version=$2 AND (user_id IS NULL OR user_id=$3)", [id, version, user ?? null]);
    return r.rows[0] ? documentDefinition.parse(r.rows[0].definition) : null;
  }
  async learn(user: string, type: DocumentDefinition, db: Pick<Pool, "query"> = this.pool) {
    if (!type.id.startsWith("other_")) return;
    const count = await db.query(`SELECT count(DISTINCT content_hash) AS n FROM user_documents
      WHERE user_id=$1 AND hidden_at IS NULL AND status='saved' AND saved_result->'definition'->>'id'=$2`, [user, type.id]);
    if (Number(count.rows[0]?.n) < 2) return;
    // Private, versioned generic field layout only. Never copy extracted values into the catalog.
    const id = `personal_${createHash("sha256").update(`${user}:${type.id}`).digest("hex")}`;
    const definition = { ...type, id };
    await db.query(`INSERT INTO document_types(id,version,user_id,definition) VALUES($1,1,$2,$3::jsonb)
      ON CONFLICT(id,version) DO NOTHING`, [id, user, JSON.stringify(definition)]);
  }
}
