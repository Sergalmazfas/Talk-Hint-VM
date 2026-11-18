import { readFile } from "node:fs/promises";
import { dbReady, pool } from "../server/db";

if (process.env.NODE_ENV === "production" || process.env.REPLIT_DEPLOYMENT === "1")
  throw new Error("Document schema setup is Dev-only. Production schema belongs to owner's Publish.");
await dbReady;
if (!pool) throw new Error("Development database unavailable");
try {
  await pool.query(await readFile(new URL("../docs/document-specialist-schema.sql", import.meta.url), "utf8"));
  console.log("[documents-schema] Additive Dev schema ready.");
} finally { await pool.end(); }
