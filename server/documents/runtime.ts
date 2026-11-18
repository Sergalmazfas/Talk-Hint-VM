import type { Pool } from "pg";
import { Client } from "@replit/object-storage";
import { ChatError } from "../chat/contracts";
import { DocumentService } from "./service";

const runtimes = new WeakMap<Pool, DocumentService>();
export function documentRuntime(pool: Pool) {
  let runtime = runtimes.get(pool);
  if (runtime) return runtime;
  const objects = new Client();
  runtime = new DocumentService(pool, async (user, id) => {
    const row = (await pool.query(`SELECT a.mime_type,a.storage_key,a.status FROM chat_attachments a WHERE a.id=$1 AND a.user_id=$2
      AND NOT EXISTS(SELECT 1 FROM document_files f JOIN user_documents d ON d.id=f.document_id AND d.user_id=f.user_id
        WHERE f.attachment_id=a.id AND f.user_id=$2 AND (d.hidden_at IS NOT NULL OR d.file_deleted_at IS NOT NULL
          OR d.file_deletion_started_at IS NOT NULL))`, [id, user])).rows[0];
    if (!row || row.status !== "ready") throw new ChatError("DOCUMENT_FILE_UNAVAILABLE", 404);
    const downloaded = await objects.downloadAsBytes(row.storage_key);
    if (!downloaded.ok) throw new ChatError("DOCUMENT_FILE_UNAVAILABLE", 503);
    return { bytes: downloaded.value[0], attachment: { mimeType: row.mime_type, storageKey: row.storage_key } };
  }, objects);
  runtimes.set(pool, runtime);
  return runtime;
}
