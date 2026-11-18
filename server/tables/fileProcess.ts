import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tableError } from "./contracts";
import { ChatError } from "../chat/contracts";
import { existsSync } from "node:fs";

export function fileProcess(payload: unknown): Promise<any> {
  const production = process.env.NODE_ENV === "production";
  const path = production ? "dist/table-file-worker.cjs" : fileURLToPath(new URL("./fileWorker.ts", import.meta.url));
  if (!existsSync(path)) return Promise.reject(new ChatError("TABLE_FILE_WORKER_MISSING", 503));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--max-old-space-size=512", ...(production ? [] : ["--import", "tsx"]), path], {
      // Do not inherit keys, database credentials or provider billing credentials.
      env: { PATH: process.env.PATH, HOME: "/tmp", NODE_ENV: production ? "production" : "development" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    let size = 0, ended = false;
    const end = (error?: Error, result?: unknown) => {
      if (ended) return; ended = true; clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    };
    const timer = setTimeout(() => { child.kill("SIGKILL"); end(new ChatError("TABLE_FILE_TIME_LIMIT")); }, 45_000);
    child.stdout.on("data", (b: Buffer) => {
      size += b.length;
      if (size > 100 * 1024 * 1024) { child.kill("SIGKILL"); end(new ChatError("TABLE_FILE_RESULT_LIMIT")); }
      else chunks.push(b);
    });
    // Reader diagnostics can contain document data: consume but NEVER log stderr.
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.on("error", () => end(new ChatError("TABLE_FILE_WORKER_UNAVAILABLE", 503)));
    child.on("close", code => {
      if (ended) return;
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (code || result.error) {
          try { tableError(result.error ?? "TABLE_FILE_RESOURCE_LIMIT"); } catch (e) { end(e as Error); }
        } else end(undefined, result);
      } catch { end(new ChatError("TABLE_FILE_RESOURCE_LIMIT")); }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}
