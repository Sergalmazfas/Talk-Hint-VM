import { randomUUID, createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { ChatError } from "../contracts";
import { professionCardFromProfile } from "../../../shared/taskIntake";
import { cardInput, descriptionInput, memoryInput, memoryNotice, memoryWritesEnabled,
  TRUCK_DRIVER_TEMPLATE, type MemoryAction, type MemoryPatch, type MemorySnapshot } from "./contracts";
import { professionSeeds, scenarioData, withPackagedScenarios } from "../scenarios/catalog";

const legacy = () => ({ status: "active", source: null, certainty: null, revision: null });
/** Work profession stays outside account-wide user_context, which live Hint already consumes. */
export async function professionInMemory(db: Pick<PoolClient, "query">, user: string, raw: unknown) {
  const profile = (await db.query(`SELECT state FROM user_memory_states WHERE user_id=$1 AND kind='profile' AND record_id=$1`, [user])).rows[0]?.state;
  if (!profile || !Object.hasOwn(profile, "professionCardId")) return professionCardFromProfile(raw);
  if (!profile.professionCardId) return null;
  const card = (await db.query(`SELECT s.state FROM user_memory_states s JOIN knowledge_cards k
    ON k.user_id=s.user_id AND k.id=s.record_id WHERE s.user_id=$1 AND s.kind='card' AND s.record_id=$2
    AND s.state->>'status'='active' AND k.profile_scope='work'`, [user, profile.professionCardId])).rows[0];
  return card?.state?.profession ?? null;
}
function stable(value: any): any {
  return Array.isArray(value) ? value.map(stable) : value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])])) : value;
}
export const memoryDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(stable(value))).digest("hex");
export function structuredProfile(raw: unknown): Record<string, any> {
  if (typeof raw === "string") {
    try { const parsed = JSON.parse(raw); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed; } catch {}
  }
  return raw ? { about: raw } : {};
}
const publicAction = (row: any): MemoryAction => {
  const status = row.status === "proposed" && new Date(row.expires_at).getTime() <= Date.now() ? "expired" : row.status;
  return { id: row.id, memoryHash: row.memory_hash, status,
    createdAt: new Date(row.created_at).toISOString(), expiresAt: new Date(row.expires_at).toISOString(),
    patches: row.patches, notice: memoryNotice(status) };
};
export class UserMemory {
  constructor(private pool: Pool) {}
  async transaction<T>(user: string, fn: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SET LOCAL statement_timeout='5000ms'");
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,92731))", [user]);
      if (!(await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user])).rowCount) throw new ChatError("NOT_FOUND", 404);
      const result = await fn(db);
      await db.query("COMMIT"); return result;
    } catch (e) { await db.query("ROLLBACK").catch(() => {}); throw e; }
    finally { db.release(); }
  }
  async snapshot(db: PoolClient, user: string, kind: "profile" | "card", id: string): Promise<MemorySnapshot> {
    const state = (await db.query(`SELECT state FROM user_memory_states WHERE user_id=$1 AND kind=$2 AND record_id=$3`,
      [user, kind, id])).rows[0]?.state ?? legacy();
    if (kind === "profile") {
      return { content: { raw: (await db.query("SELECT user_context FROM users WHERE id=$1", [user])).rows[0]?.user_context ?? null }, state };
    }
    const card = (await db.query(`SELECT card_type AS "cardType",title,body,profile_scope AS "profileScope",sort_order AS "sortOrder"
      FROM knowledge_cards WHERE user_id=$1 AND id=$2`, [user, id])).rows[0];
    return { content: card ?? null, state };
  }
  private async ownConversation(db: PoolClient, user: string, conversation: string) {
    if (!(await db.query("SELECT id FROM chat_conversations WHERE user_id=$1 AND id=$2", [user, conversation])).rowCount)
      throw new ChatError("NOT_FOUND", 404);
  }
  private async source(db: PoolClient, user: string, conversation: string, sourceMessage: string, input: z.infer<typeof memoryInput>["source"]) {
    let row: any;
    if (input.kind === "user") {
      if (input.id && input.id !== sourceMessage) throw new ChatError("MEMORY_SOURCE_INVALID", 422);
      row = (await db.query(`SELECT id,text,created_at FROM chat_messages
        WHERE id=$1 AND user_id=$2 AND conversation_id=$3 AND role='user' AND status='complete'`,
      [sourceMessage, user, conversation])).rows[0];
    } else if (input.kind === "chat") {
      row = (await db.query(`SELECT id,text,created_at FROM chat_messages WHERE id=$1 AND user_id=$2
        AND status='complete' AND role IN ('user','assistant')
        AND COALESCE(usage->>'visibility','user')<>'admin' AND COALESCE(usage->>'agataSuperseded','false')<>'true'`,
      [input.id ?? "", user])).rows[0];
    } else {
      row = (await db.query(`SELECT id,transcript AS text,started_at AS created_at FROM calls WHERE id=$1 AND user_id=$2`,
        [input.id ?? "", user])).rows[0];
    }
    if (!row || typeof row.text !== "string" || !row.text.includes(input.quote)) throw new ChatError("MEMORY_SOURCE_INVALID", 422);
    return { kind: input.kind, id: row.id, quote: input.quote, date: new Date(row.created_at).toISOString() };
  }
  async templates() {
    // Built-in versioned seed is a data fallback for a new installation; no startup INSERT/DDL.
    const rows = (await this.pool.query("SELECT id,version,definition FROM profession_templates ORDER BY id LIMIT 100")).rows;
    return [...professionSeeds.filter(d => !rows.some(r => r.id === d.id))
      .map(definition => ({ id: definition.id, version: definition.version, definition })),
      ...rows.map(row => ({ ...row,definition:withPackagedScenarios(row.definition) }))];
  }
  async scenario(user: string) {
    const row = (await this.pool.query(`SELECT s.state,k.title FROM user_memory_states p
      JOIN user_memory_states s ON s.user_id=p.user_id AND s.kind='card' AND s.record_id=p.state->>'professionCardId'
      JOIN knowledge_cards k ON k.user_id=s.user_id AND k.id=s.record_id
      WHERE p.user_id=$1 AND p.kind='profile' AND p.record_id=$1 AND s.state->>'status'='active'
      AND s.state->>'certainty'='confirmed' AND k.profile_scope='work'`, [user])).rows[0];
    if (!row?.state?.templateId) return null;
    const template = (await this.templates()).find(t => t.id === row.state.templateId)?.definition;
    // A free-text renamed/edited card cannot keep asserting a prior profession's scenario.
    if (!template || template.title !== row.title || row.state.profession?.profession !== template.title) return null;
    try { return scenarioData(template); }
    catch {
      console.warn("[Chat] invalid profession scenario; common policy remains active",{professionId:template.id});
      return null;
    }
  }
  async list(user: string, conversation: string, args: unknown) {
    const { offset, versionOffset } = z.object({
      offset: z.number().int().min(0).max(10000).default(0),
      versionOffset: z.number().int().min(0).max(100000).default(0),
    }).strict().parse(args);
    return this.transaction(user, async db => {
      await this.ownConversation(db, user, conversation);
      const profile = await this.snapshot(db, user, "profile", user);
      const ids = (await db.query(`SELECT id FROM knowledge_cards WHERE user_id=$1 AND NOT EXISTS(
        SELECT 1 FROM user_memory_states s WHERE s.user_id=$1 AND s.kind='card' AND s.record_id=knowledge_cards.id
        AND s.state->>'documentId' IS NOT NULL AND s.state->>'status'='deleted')
        ORDER BY profile_scope,sort_order,id LIMIT 21 OFFSET $2`,
        [user, offset])).rows;
      const cards = [];
      for (const { id } of ids.slice(0, 20)) cards.push({ kind: "card", id, ...await this.snapshot(db, user, "card", id) });
      const versions = (await db.query(`SELECT id,kind,record_id,created_at FROM user_memory_versions
        WHERE user_id=$1 ORDER BY created_at DESC,id LIMIT 31 OFFSET $2`, [user, versionOffset])).rows;
      return { profile: { kind: "profile", id: user, ...profile }, professionCard: await professionInMemory(db, user, profile.content.raw),
        cards, versions: versions.slice(0, 30),
        nextVersionOffset: versions.length > 30 ? versionOffset + 30 : null,
        nextOffset: ids.length > 20 ? offset + 20 : null,
        note: "Own saved DATA, all scopes. Profile is account-wide. Deleted/inactive records are NOT current facts. Null provenance means unknown. No execution permission." };
    });
  }
  async propose(user: string, conversation: string, message: string, sourceMessage: string, args: unknown,
    assistantGeneration?: number): Promise<MemoryAction> {
    if (!memoryWritesEnabled()) throw new ChatError("MEMORY_READ_ONLY", 409);
    const input = memoryInput.parse(args);
    return this.transaction(user, async db => {
      await this.ownConversation(db, user, conversation);
      if (!(await db.query(`SELECT id FROM chat_messages WHERE user_id=$1 AND conversation_id=$2 AND id=$3
        AND role='assistant' AND lease_until>now()
        AND (($4::int IS NULL AND status IN ('queued','generating')) OR
          ($4::int IS NOT NULL AND status='complete' AND usage->'assistantCase'->>'assistant'='memory'
           AND usage->'assistantCase'->>'state'='running'
           AND (usage->'assistantCase'->>'generation')::int=$4))
        FOR UPDATE`, [user, conversation, message, assistantGeneration ?? null])).rowCount)
        throw new ChatError("MEMORY_REPLY_NOT_READY", 409);
      const previous = (await db.query(`SELECT * FROM user_memory_proposals WHERE user_id=$1 AND conversation_id=$2 AND message_id=$3`,
        [user, conversation, message])).rows[0];
      if (previous) throw new ChatError("MEMORY_PROPOSAL_ALREADY_EXISTS", 409);
      const source = await this.source(db, user, conversation, sourceMessage, input.source);
      const stateFor = (before: MemorySnapshot, status = "active", extra: object = {}) => ({
        ...before.state, status, source, certainty: input.source.certainty, revision: randomUUID(), ...extra,
      });
      const patches: MemoryPatch[] = [];
      const add = async (kind: "profile" | "card", id: string, content: any, status = "active", extra: object = {}) => {
        const before = await this.snapshot(db, user, kind, id);
        if (before.state.documentId) throw new ChatError("DOCUMENT_USE_DOCUMENT_CONTROLS", 422);
        if (kind === "card" && input.id === id && !before.content) throw new ChatError("NOT_FOUND", 404);
        patches.push({ kind, id, before, after: { content, state: stateFor(before, status, extra) } });
      };
      if (input.operation === "set_description") {
        if (input.description === undefined) throw new ChatError("MEMORY_DESCRIPTION_REQUIRED", 422);
        const before = await this.snapshot(db, user, "profile", user);
        const raw = before.content.raw;
        let parsed: any;
        try { parsed = JSON.parse(raw); } catch {}
        // Preserve free text and unknown JSON fields; never truncate the JSON wrapper.
        const updated = parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? JSON.stringify({ ...parsed, about: input.description }) : input.description;
        await add("profile", user, { raw: updated || null });
      } else if (input.operation === "set_card") {
        const value = cardInput.parse(input.card), id = input.id ?? randomUUID();
        if (!input.id && (await this.snapshot(db, user, "card", id)).content) throw new ChatError("MEMORY_CONFLICT");
        if (input.id && (await this.snapshot(db, user, "card", id)).state.templateId)
          throw new ChatError("MEMORY_USE_PROFESSION_TEMPLATE", 422);
        if (input.id && (await this.snapshot(db, user, "card", id)).state.documentId)
          throw new ChatError("DOCUMENT_USE_DOCUMENT_CONTROLS", 422);
        await add("card", id, value);
      } else if (input.operation === "switch_profession") {
        const template = (await this.templates()).find(t => t.id === input.templateId)?.definition as typeof TRUCK_DRIVER_TEMPLATE | undefined;
        if (!template) throw new ChatError("MEMORY_TEMPLATE_NOT_FOUND", 422);
        const existing = input.id ? await this.snapshot(db, user, "card", input.id) : null;
        const previousFields = existing?.state.templateId === template.id
          ? Object.fromEntries(Object.entries(existing.state.profession?.requirements ?? {}).map(([k, v]) => [k, (v as string[])[0] ?? ""])) : {};
        const fields = { ...previousFields, ...input.fields };
        if (Object.keys(fields).some(k => !template.fields.some(f => f.id === k))) throw new ChatError("MEMORY_TEMPLATE_FIELD_INVALID", 422);
        const requirements = Object.fromEntries(Object.entries(fields).filter(([, v]) => v.trim()).map(([k, v]) => [k, [v.trim()]]));
        const id = input.id ?? randomUUID(), before = await this.snapshot(db, user, "profile", user);
        const oldId = before.state.professionCardId;
        if (oldId && oldId !== id && input.replaceCardId !== oldId)
          throw new ChatError("MEMORY_PREVIOUS_PROFESSION_REQUIRED", 422);
        if (input.replaceCardId && input.replaceCardId !== id) {
          const old = await this.snapshot(db, user, "card", input.replaceCardId);
          if (!old.content || old.content.profileScope !== "work") throw new ChatError("MEMORY_WORK_CARD_REQUIRED", 422);
          await add("card", input.replaceCardId, old.content, "inactive",
            { profession: old.state.profession ?? { profession: old.content.title } });
        }
        const title = template.id === "custom" ? fields.profession?.trim() : template.title;
        if (!title) throw new ChatError("MEMORY_PROFESSION_NAME_REQUIRED",422);
        const profession = { profession: title, requirements };
        const value = cardInput.parse({ title, cardType: "company", profileScope: "work",
          body: template.fields.filter(f => fields[f.id]?.trim()).map(f => `${f.label}: ${fields[f.id].trim()}`).join("\n") || template.title });
        await add("card", id, value, "active", { profession, templateId: template.id,
          missingFields: template.fields.filter(f => f.required && !fields[f.id]?.trim()).map(f => f.id) });
        // Do not leak Work details into the account-wide live-call self-description.
        await add("profile", user, before.content, "active", { professionCardId: id });
      } else {
        const kind = input.kind;
        if (!kind || kind === "card" && !input.id) throw new ChatError("MEMORY_TARGET_REQUIRED", 422);
        const id = kind === "profile" ? user : input.id!;
        const before = await this.snapshot(db, user, kind, id);
        if (kind === "card" && !before.content) throw new ChatError("NOT_FOUND", 404);
        if (before.state.documentId) throw new ChatError("DOCUMENT_USE_DOCUMENT_CONTROLS", 422);
        if (input.operation === "rollback") {
          const v = (await db.query(`SELECT "before",proposal_id FROM user_memory_versions WHERE id=$1 AND user_id=$2 AND kind=$3 AND record_id=$4`,
            [input.versionId ?? "", user, kind, id])).rows[0];
          if (!v) throw new ChatError("MEMORY_VERSION_NOT_FOUND", 404);
          const group = v.proposal_id ? (await db.query(`SELECT kind,record_id,"before" FROM user_memory_versions
            WHERE user_id=$1 AND proposal_id=$2 ORDER BY kind,record_id`, [user, v.proposal_id])).rows
            : [{ kind, record_id: id, before: v.before }];
          // A profession switch is undone as one reviewed atomic group.
          for (const item of group) {
            const current = await this.snapshot(db, user, item.kind, item.record_id);
            const target = item.before as MemorySnapshot;
            patches.push({ kind: item.kind, id: item.record_id, before: current, after: {
              content: target.content ?? current.content,
              state: { ...target.state, status: target.content ? target.state.status : "deleted", source, revision: randomUUID() },
            } });
          }
        } else if (input.operation === "forget") {
          await add(kind, id, kind === "profile" ? { raw: null } : before.content, "deleted");
        } else if (input.operation === "restore") {
          const v = (await db.query(`SELECT "before" FROM user_memory_versions WHERE user_id=$1 AND kind=$2 AND record_id=$3
            AND "before" IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT 1`, [user, kind, id])).rows[0];
          await add(kind, id, kind === "profile" ? v?.before?.content ?? before.content : before.content, "active");
        }
        // Restoring/deactivating a profession card also changes the structured profile atomically.
        if (kind === "card" && input.operation !== "rollback") {
          const p = await this.snapshot(db, user, "profile", user);
          const after = patches[0].after;
          if (before.state.profession || p.state.professionCardId === id) {
            if (after.state.status === "active" && after.state.profession) {
              if (p.state.professionCardId && p.state.professionCardId !== id) {
                const old = await this.snapshot(db, user, "card", p.state.professionCardId);
                if (old.content) await add("card", p.state.professionCardId, old.content, "inactive");
              }
            }
            await add("profile", user, p.content, "active",
              { professionCardId: after.state.status === "active" ? id : null });
          }
        }
      }
      if (!patches.length) throw new ChatError("MEMORY_EMPTY_PROPOSAL", 422);
      const id = randomUUID(), memoryHash = memoryDigest(["user-memory-v1", user, conversation, message, patches]);
      const r = await db.query(`INSERT INTO user_memory_proposals(id,user_id,conversation_id,message_id,memory_hash,patches,expires_at)
        VALUES($1,$2,$3,$4,$5,$6::jsonb,now()+interval '24 hours') RETURNING *`,
      [id, user, conversation, message, memoryHash, JSON.stringify(patches)]);
      return publicAction(r.rows[0]);
    });
  }
  async decide(user: string, conversation: string, message: string, expectedHash: string, operation: "save" | "cancel") {
    const result = await this.transaction(user, async db => {
      await this.ownConversation(db, user, conversation);
      const row = (await db.query(`SELECT * FROM user_memory_proposals WHERE user_id=$1 AND conversation_id=$2 AND message_id=$3 FOR UPDATE`,
        [user, conversation, message])).rows[0];
      if (!row) throw new ChatError("NOT_FOUND", 404);
      if (row.memory_hash !== expectedHash || memoryDigest(["user-memory-v1", user, conversation, message, row.patches]) !== expectedHash)
        throw new ChatError("MEMORY_HASH_MISMATCH", 409);
      if (row.status === "saved" && operation === "save" || row.status === "cancelled" && operation === "cancel") return publicAction(row);
      if (row.status !== "proposed") return publicAction(row);
      if (operation === "save" && !memoryWritesEnabled()) throw new ChatError("MEMORY_READ_ONLY", 409);
      const reply = (await db.query(`SELECT status,usage FROM chat_messages WHERE id=$1 AND user_id=$2 AND conversation_id=$3`,
        [message, user, conversation])).rows[0];
      if (!reply || reply.status !== "complete" || reply.usage?.agataSuperseded || reply.usage?.visibility === "admin")
        throw new ChatError("MEMORY_REPLY_NOT_READY", 409);
      let status = operation === "cancel" ? "cancelled" : "saved";
      if (new Date(row.expires_at).getTime() <= Date.now()) status = "expired";
      if (status === "saved") {
        if (row.patches.some((p: MemoryPatch) => p.after.state.documentId)) {
          const { documentProposalState } = await import("../../documents/memory");
          if (!await documentProposalState(db, user, row.patches, null)) status = "stale";
        }
      }
      if (status === "saved") {
        for (const p of row.patches as MemoryPatch[]) {
          if (memoryDigest(await this.snapshot(db, user, p.kind, p.id)) !== memoryDigest(p.before)) { status = "stale"; break; }
        }
      }
      if (status === "saved") {
        if (row.patches.some((p: MemoryPatch) => p.after.state.documentId)) {
          const { documentProposalState } = await import("../../documents/memory");
          await documentProposalState(db, user, row.patches, row.id);
        }
        for (const p of row.patches as MemoryPatch[]) {
          await this.write(db, user, p.kind, p.id, p.after);
          await this.version(db, user, p.kind, p.id, p.before, p.after, row.id);
        }
      }
      await db.query("UPDATE user_memory_proposals SET status=$2 WHERE id=$1", [row.id, status]);
      row.status = status;
      const action = publicAction(row);
      await db.query(`UPDATE chat_messages SET usage=COALESCE(usage,'{}'::jsonb)||jsonb_build_object('memoryAction',$3::jsonb),updated_at=now()
        WHERE user_id=$1 AND id=$2`, [user, message, JSON.stringify(action)]);
      return action;
    });
    if (["expired", "stale", "cancelled"].includes(result.status) && operation === "save")
      throw new ChatError(`MEMORY_${result.status.toUpperCase()}`, 409);
    return result;
  }
  private async write(db: PoolClient, user: string, kind: "profile" | "card", id: string, snapshot: MemorySnapshot) {
    if (kind === "profile") {
      await db.query("UPDATE users SET user_context=$2 WHERE id=$1", [user, snapshot.content.raw]);
    } else if (snapshot.content) {
      const c = snapshot.content;
      await db.query(`INSERT INTO knowledge_cards(id,user_id,card_type,title,body,profile_scope,sort_order)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET card_type=$3,title=$4,body=$5,
        profile_scope=$6,sort_order=$7,updated_at=now() WHERE knowledge_cards.user_id=$2`,
      [id, user, c.cardType, c.title, c.body, c.profileScope, c.sortOrder]);
    }
    await db.query(`INSERT INTO user_memory_states(user_id,kind,record_id,state) VALUES($1,$2,$3,$4::jsonb)
      ON CONFLICT(user_id,kind,record_id) DO UPDATE SET state=excluded.state,updated_at=now()`,
    [user, kind, id, JSON.stringify(snapshot.state)]);
  }
  private async version(db: PoolClient, user: string, kind: string, id: string, before: MemorySnapshot, after: MemorySnapshot, proposal: string | null) {
    await db.query(`INSERT INTO user_memory_versions(id,user_id,kind,record_id,proposal_id,"before","after")
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`,
    [randomUUID(), user, kind, id, proposal, JSON.stringify(before), JSON.stringify(after)]);
  }
  /** Existing explicit form saves are also versioned and serialized. No model calls. */
  async editProfile(user: string, text: string) {
    descriptionInput.parse(text);
    return this.transaction(user, async db => {
      const before = await this.snapshot(db, user, "profile", user);
      const profile = structuredProfile(before.content.raw);
      // The old editor displays raw context. Preserve profession/unknown fields when it submits plain description.
      let raw = text || null;
      try { const v = JSON.parse(text); if (!v || typeof v !== "object" || Array.isArray(v)) throw Error(); }
      catch { if (professionCardFromProfile(before.content.raw)) raw = JSON.stringify({ ...profile, about: text }); }
      const after = { content: { raw }, state: { ...before.state, status: "active", revision: randomUUID(),
        source: { kind: "user_form", date: new Date().toISOString() }, certainty: "confirmed" } };
      await this.write(db, user, "profile", user, after);
      await this.version(db, user, "profile", user, before, after, null);
      return raw ?? "";
    });
  }
  async editCard(user: string, id: string | undefined, fields: any, remove = false) {
    return this.transaction(user, async db => {
      const record = id ?? randomUUID(), before = await this.snapshot(db, user, "card", record);
      if (id && !before.content) return undefined;
      if (before.state.documentId) throw new ChatError("DOCUMENT_USE_DOCUMENT_CONTROLS", 422);
      const editable = before.content
        ? cardInput.extend({ cardType: z.string().min(1).max(80) })
        : cardInput;
      const content = remove ? before.content : editable.parse({ ...(before.content ?? {}), ...fields });
      const after = { content, state: { ...before.state, status: remove ? "deleted" : before.state.status === "inactive" ? "inactive" : "active",
        revision: randomUUID(), source: { kind: "user_form", date: new Date().toISOString() }, certainty: "confirmed" } };
      if (before.state.templateId && (fields.body !== undefined || fields.title !== undefined)) {
        // A free-text editor cannot validate structured unit/MC/etc. Don't continue asserting old fields.
        after.state.profession = { profession: content.title };
        const template = (await this.templates()).find(t => t.id === before.state.templateId)?.definition;
        after.state.missingFields = template?.fields?.filter((f: any) => f.required).map((f: any) => f.id) ?? [];
      }
      await this.write(db, user, "card", record, after);
      await this.version(db, user, "card", record, before, after, null);
      const dates = (await db.query("SELECT created_at,updated_at FROM knowledge_cards WHERE user_id=$1 AND id=$2", [user, record])).rows[0];
      return { id: record, userId: user, ...content, createdAt: dates.created_at, updatedAt: dates.updated_at };
    });
  }
}
