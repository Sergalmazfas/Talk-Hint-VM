import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { builtinModules } from "node:module";
import { readFile } from "node:fs/promises";
import { build, type Plugin } from "esbuild";
import { publishedBaseline } from "./baseline";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
type BlobReader = (path: string) => string;
type Lock = { packages: Record<string, { version?: string; integrity?: string; dependencies?: Record<string, string> }> };
export const gitBaselineBlob: BlobReader = path => {
  if (!/^(?:server|shared)\/[a-zA-Z0-9_./-]+\.(?:ts|js|json)$/.test(path) &&
    path !== "package-lock.json") throw Error("VOICE_LAB_SOURCE_PATH_REJECTED");
  if (posix.normalize(path) !== path || path.includes("..")) throw Error("VOICE_LAB_SOURCE_PATH_REJECTED");
  return execFileSync("git", ["show", `${publishedBaseline.commit}:${path}`], {
    encoding: "utf8", maxBuffer: 1_048_576, timeout: 5000, stdio: ["ignore", "pipe", "pipe"],
  });
};
function packageName(path: string) {
  if (path.startsWith("@")) return path.split("/").slice(0, 2).join("/");
  return path.split("/")[0];
}
/** Check selected runtime package closure, not unrelated dev/test dependencies.
 * No npm install, checkout, worktree mutation, source substitution or execution.
 */
export function validateRuntimePackages(names: string[], frozen: Lock, current: Lock) {
  const visited = new Set<string>();
  const visit = (name: string, parent = "") => {
    let prefix = parent;
    let path = "";
    while (true) {
      const candidate = `${prefix ? prefix + "/" : ""}node_modules/${name}`;
      if (frozen.packages[candidate]) { path = candidate; break; }
      if (!prefix) throw Error(`VOICE_LAB_LOCK_PACKAGE_MISSING:${name}`);
      const index = prefix.lastIndexOf("/node_modules/");
      prefix = index < 0 ? "" : prefix.slice(0, index);
    }
    if (visited.has(path)) return;
    visited.add(path);
    const a = frozen.packages[path], b = current.packages[path];
    if (!b || a.version !== b.version || a.integrity !== b.integrity ||
      JSON.stringify(a.dependencies ?? {}) !== JSON.stringify(b.dependencies ?? {}))
      throw Error(`VOICE_LAB_RUNTIME_PACKAGE_DRIFT:${path}`);
    Object.keys(a.dependencies ?? {}).forEach(child => visit(child, path));
  };
  names.forEach(n => visit(n));
  return Array.from(visited).sort().map(path => ({ path, version: frozen.packages[path].version ?? null }));
}

export type FrozenCompilation = Awaited<ReturnType<typeof compilePublishedBaseline>>;
/**
 * Pure build output in memory. The git namespace resolves ALL application imports
 * at the observed published commit, never against current Dev files. No compiled
 * code is executed and no frozen class is installed into working voice routes.
 */
export async function compilePublishedBaseline(options: {
  blob?: BlobReader; currentLock?: string;
} = {}) {
  const read = options.blob ?? gitBaselineBlob;
  const frozenLock = JSON.parse(read("package-lock.json")) as Lock;
  const currentLock = JSON.parse(options.currentLock ?? await readFile("package-lock.json", "utf8")) as Lock;
  const sources = new Map<string, { text: string; hash: string }>();
  const externals = new Set<string>();
  const get = (path: string) => {
    const cached = sources.get(path);
    if (cached) return cached;
    if (sources.size >= 128) throw Error("VOICE_LAB_SOURCE_CLOSURE_TOO_LARGE");
    const text = read(path);
    if (Buffer.byteLength(text) > 1_048_576) throw Error("VOICE_LAB_SOURCE_TOO_LARGE");
    const value = { text, hash: sha(text) };
    const expected = (publishedBaseline.sources as Record<string, string>)[path];
    if (expected && expected !== value.hash) throw Error(`VOICE_LAB_FROZEN_SOURCE_HASH_MISMATCH:${path}`);
    sources.set(path, value); return value;
  };
  const plugin: Plugin = {
    name: "agata-published-source-only",
    setup(builder) {
      builder.onResolve({ filter: /^published:/ }, args => ({ path: args.path.slice(10), namespace: "published" }));
      builder.onResolve({ filter: /.*/, namespace: "published" }, args => {
        if (args.path.startsWith(".") || args.path.startsWith("@shared/")) {
          const relative = args.path.startsWith("@shared/")
            ? "shared/" + args.path.slice(8) : posix.join(posix.dirname(args.importer), args.path);
          if (!/^(server|shared)\//.test(relative) || relative.includes("..")) throw Error("VOICE_LAB_IMPORT_ESCAPE");
          const candidates = /\.(ts|js|json)$/.test(relative) ? [relative] :
            [relative + ".ts", relative + ".js", relative + ".json", relative + "/index.ts"];
          for (const path of candidates) {
            try { get(path); return { path, namespace: "published" }; }
            catch (cause) {
              // Missing extension alternatives are expected. Any positive
              // integrity/size failure must propagate instead of using Dev.
              if (String((cause as Error)?.message).includes("VOICE_LAB_")) throw cause;
            }
          }
          throw Error(`VOICE_LAB_FROZEN_IMPORT_MISSING:${relative}`);
        }
        if (!args.path.startsWith("node:") && !builtinModules.includes(args.path)) externals.add(packageName(args.path));
        return { path: args.path, external: true };
      });
      builder.onLoad({ filter: /.*/, namespace: "published" }, args => ({
        contents: get(args.path).text, loader: args.path.endsWith(".json") ? "json" : "ts",
      }));
    },
  };
  const compiled = await build({
    stdin: {
      contents: `export {ResponsesChatProvider,CHAT_MODEL,CHAT_INSTRUCTIONS,CHAT_VOICE_INSTRUCTIONS,PLAN_PROPOSAL_TOOL}
from "published:server/chat/provider.ts";
export {AgataBridge} from "published:server/chat/agata/bridge.ts";`,
      loader: "ts", sourcefile: "agata-frozen-entry.ts",
    },
    bundle: true, write: false, platform: "node", format: "cjs", target: "node20",
    plugins: [plugin], logLevel: "silent",
    // These four effective production settings were explicitly inspected.
    // No secrets are embedded. Search availability is supplied by sandbox.
    define: {
      "process.env.CHAT_TABLES_ENABLED": "undefined",
      "process.env.CHAT_MEMORY_WRITES_ENABLED": "undefined",
      "process.env.CHAT_READABLE_ANSWERS_ENABLED": "undefined",
      "process.env.CHAT_DOCUMENT_RECOGNITION_ENABLED": "undefined",
    },
  });
  const code = compiled.outputFiles?.[0]?.text;
  if (!code) throw Error("VOICE_LAB_EMPTY_BASELINE_BUILD");
  const packages = validateRuntimePackages(Array.from(externals), frozenLock, currentLock);
  const closure = Array.from(sources.entries()).sort(([a], [b]) => a.localeCompare(b))
    .map(([path, value]) => ({ path, hash: value.hash }));
  return {
    code,
    manifest: {
      commit: publishedBaseline.commit, closureHash: sha(JSON.stringify(closure)),
      codeHash: sha(code), bytes: Buffer.byteLength(code), files: closure, packages,
      executionInstalled: false,
      productionEquivalent: false,
      note: "Compiled frozen source only. Sandbox isolation, runtime flag/tool availability and live transport still require verification.",
    },
  };
}

/** Lazy and bounded. Build is owner-triggered; no compile/network work on GET. */
export class BaselinePreparation {
  private pending?: Promise<FrozenCompilation["manifest"]>;
  private result?: FrozenCompilation;
  private failure?: string;
  private lastAttempt = 0;
  async prepare() {
    if (this.pending) return this.pending;
    if (this.result) return this.result.manifest;
    if (Date.now() - this.lastAttempt < 10_000) throw Error("VOICE_LAB_BASELINE_PREPARE_COOLDOWN");
    this.lastAttempt = Date.now();
    this.pending = compilePublishedBaseline().then(value => {
      this.result = value; this.failure = undefined; return value.manifest;
    }).catch(() => {
      this.failure = "VOICE_LAB_BASELINE_COMPILE_FAILED"; throw Error(this.failure);
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }
  status() { return { manifest: this.result?.manifest ?? null, compiling: Boolean(this.pending), error: this.failure ?? null }; }
}
