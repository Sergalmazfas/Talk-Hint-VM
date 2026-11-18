import type { Pool } from "pg";
import seed from "./catalog.seed.json";
import { documentDefinition, type DocumentDefinition } from "./contracts";

export class DocumentCatalog {
  private seeded?: Promise<void>;
  constructor(private pool: Pool) {}
  async all(): Promise<DocumentDefinition[]> {
    // Data seed only, no startup DDL or overwrite of owner-maintained records.
    await (this.seeded ??= this.seed().catch(e => { this.seeded = undefined; throw e; }));
    const rows = await this.pool.query(`SELECT DISTINCT ON(id) definition
      FROM document_types ORDER BY id,version DESC LIMIT 200`);
    return rows.rows.map(r => documentDefinition.parse(r.definition));
  }
  private async seed() {
    for (const raw of seed) {
      const d = documentDefinition.parse(raw);
      await this.pool.query(`INSERT INTO document_types(id,version,definition) VALUES($1,$2,$3::jsonb)
        ON CONFLICT(id,version) DO NOTHING`, [d.id, d.version, JSON.stringify(d)]);
    }
  }
  async active() { return (await this.all()).filter(d => d.enabled && d.category === "identity"); }
  async version(id: string, version: number) {
    const r = await this.pool.query("SELECT definition FROM document_types WHERE id=$1 AND version=$2", [id, version]);
    return r.rows[0] ? documentDefinition.parse(r.rows[0].definition) : null;
  }
}
