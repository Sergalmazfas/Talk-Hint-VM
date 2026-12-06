import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { providerSchema, SERIES_LIMIT, TURN_HOLD, BOUNDED_TEXT_TEST_HOLD, type HintProvider } from "./policy";

type State = { version: 1; preferences: Record<string, HintProvider>; chargedMicroUsd: number;
  attempts: Array<{ id: string; heldMicroUsd: number; at: string; settledUpperMicroUsd?: number }>;
  receipts: Record<string, { usage: unknown; reason: string }> };
/** Dev-only durable server journal. No DB changes, no reuse/mutation of Crew state.
 * Exclusive cross-process lock + fsync + atomic rename BEFORE paid connection.
 * A lost lock/corrupt journal FAILS CLOSED; never resets the $20 budget.
 */
export class LiveHintStore {
  constructor(private path = resolve("generated-artifacts/livehint/server-state.json")) {}
  private async read(): Promise<State> {
    try {
      const s = JSON.parse(await readFile(this.path, "utf8"));
      if (s.version !== 1 || !Number.isSafeInteger(s.chargedMicroUsd) || s.chargedMicroUsd < 0 ||
        !s.preferences || !Array.isArray(s.attempts) || !s.receipts) throw Error("LIVEHINT_JOURNAL_INVALID");
      return s;
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
      return { version: 1, preferences: {}, chargedMicroUsd: 0, attempts: [], receipts: {} };
    }
  }
  private async change<T>(fn: (state: State) => T): Promise<T> {
    await mkdir(dirname(this.path), { recursive: true });
    const lock = await open(`${this.path}.lock`, "wx", 0o600);
    try {
      const state = await this.read(), result = fn(state), temp = `${this.path}.${randomUUID()}.tmp`;
      const fd = await open(temp, "wx", 0o600);
      try { await fd.writeFile(JSON.stringify(state)); await fd.sync(); } finally { await fd.close(); }
      await rename(temp, this.path);
      const directory = await open(dirname(this.path), "r");
      try { await directory.sync(); } finally { await directory.close(); }
      return result;
    } finally {
      await lock.close();
      const { unlink } = await import("node:fs/promises"); await unlink(`${this.path}.lock`);
    }
  }
  private ownerKey(owner: string) { return createHash("sha256").update(owner).digest("hex"); }
  async preference(owner: string): Promise<HintProvider> {
    return providerSchema.catch("deepHint").parse((await this.read()).preferences[this.ownerKey(owner)]);
  }
  async status() {
    const s = await this.read();
    return { chargedMicroUsd: s.chargedMicroUsd, remainingMicroUsd: SERIES_LIMIT - s.chargedMicroUsd };
  }
  async set(owner: string, value: HintProvider) {
    return this.change(s => { s.preferences[this.ownerKey(owner)] = value; return value; });
  }
  async hold(id: string, upperMicroUsd = TURN_HOLD): Promise<void> {
    if (upperMicroUsd !== TURN_HOLD && upperMicroUsd !== BOUNDED_TEXT_TEST_HOLD)
      throw Error("LIVEHINT_INVALID_ENVELOPE");
    return this.change(s => {
      if (s.chargedMicroUsd + upperMicroUsd > SERIES_LIMIT || s.attempts.some(a => a.id === id))
        throw Error("LIVEHINT_TEST_BUDGET_BLOCKED");
      s.chargedMicroUsd += upperMicroUsd;
      s.attempts.push({ id, heldMicroUsd: upperMicroUsd, at: new Date().toISOString() });
    });
  }
  async receipt(id: string, usage: unknown, reason: string) {
    return this.change(s => {
      // Preserve a real terminal receipt across subsequent unknown close callbacks.
      if (s.receipts[id]?.usage != null && usage == null) return;
      s.receipts[id] = { usage: usage ?? null, reason };
    });
  }
  /** Only the newly approved diagnostic series. NEVER release the prior $4.50
   * carry, unknown usage, partial/Realtime response receipts or an open session.
   * Native Live published $0.05/min; round UP to a whole minute as an upper bound.
   * No Responses backend/tools were configured on these client-delegation sockets.
   */
  async reconcileClosedNativeLive(id: string) {
    return this.change(s => {
      const marker = s.attempts.findIndex(a => a.id.startsWith("diagnose-") && a.id.endsWith("-tts-envelope"));
      const index = s.attempts.findIndex(a => a.id === id), r = s.receipts[id];
      if (marker < 0 || index <= marker || r?.reason !== "session.closed") throw Error("LIVEHINT_RECONCILE_NOT_PROVEN");
      const usage = r.usage as any, seconds = usage?.seconds;
      if (!Number.isInteger(seconds) || seconds < 0 || seconds > 35 || Object.keys(usage).some(k => k !== "seconds"))
        throw Error("LIVEHINT_RECONCILE_NOT_PROVEN");
      const a = s.attempts[index];
      const upper = Math.ceil(Math.max(1, seconds) / 60) * 50_000;
      const prior = a.settledUpperMicroUsd ?? a.heldMicroUsd;
      if (upper > prior) throw Error("LIVEHINT_RECEIPT_CHANGED");
      s.chargedMicroUsd -= prior - upper;
      a.settledUpperMicroUsd = upper;
      return { releasedMicroUsd: prior - upper, chargedUpperMicroUsd: upper, seconds };
    });
  }
}
