import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export type Charge = { microUsd: number; estimated: boolean; usage?: unknown; model: string; cancelled: boolean;
  bounded?: boolean; basis?: string; evidenceRank?: number; observation?: import("./accounting").Observation;
  testCeilingMicroUsd?: number; recordedMicroUsd?: number };
type State = { limit: number; occupied: number; attempts: Record<string, { held: number; label: string; charge?: Charge }> };
/** Separate approved $15 series. Never edits/refunds the previous LiveHint ledger. */
export class EagerTestBudget {
  constructor(readonly path = "generated-artifacts/hint-eager/budget.json", readonly limit = 15_000_000) {}
  async read(): Promise<State> {
    try {
      const s = JSON.parse(await readFile(this.path, "utf8"));
      if (s.limit !== this.limit || !Number.isSafeInteger(s.occupied) || s.occupied < 0 ||
        s.occupied > s.limit || !s.attempts) throw Error("HINT_BUDGET_INVALID");
      return s;
    } catch (e: any) { if (e.code !== "ENOENT") throw e;
      return { limit: this.limit, occupied: 0, attempts: {} }; }
  }
  private async change<T>(fn: (s: State) => T) {
    await mkdir(dirname(this.path), { recursive: true });
    let lock;
    for (let i = 0; !lock; i++) {
      try { lock = await open(this.path + ".lock", "wx", 0o600); }
      catch (e: any) { if (e.code !== "EEXIST" || i >= 100) throw e;
        await new Promise(r => setTimeout(r, 10)); }
    }
    try {
      const s = await this.read(), value = fn(s), tmp = this.path + "." + randomUUID();
      const f = await open(tmp, "wx", 0o600);
      try { await f.writeFile(JSON.stringify(s)); await f.sync(); } finally { await f.close(); }
      await rename(tmp, this.path);
      const d = await open(dirname(this.path), "r"); try { await d.sync(); } finally { await d.close(); }
      return value;
    } finally { await lock.close(); await unlink(this.path + ".lock"); }
  }
  async reserve(id: string, label: string, held = 500_000) {
    if (!Number.isSafeInteger(held) || held < 1 || held > 500_000) throw Error("HINT_HOLD_INVALID");
    return this.change(s => {
      if (s.attempts[id]) throw Error("HINT_ATTEMPT_REUSED");
      if (s.occupied + held > s.limit) throw Error("HINT_TEST_BUDGET_BLOCKED");
      s.occupied += held; s.attempts[id] = { held, label };
    });
  }
  async settle(id: string, charge: Charge) {
    return this.change(s => {
      const a = s.attempts[id];
      if (!a) throw Error("HINT_ATTEMPT_MISSING");
      if (a.charge && (!a.charge.estimated || charge.estimated)) return;
      if (!Number.isSafeInteger(charge.microUsd) || charge.microUsd < 0 || charge.microUsd > a.held)
        throw Error("HINT_COST_OUTSIDE_BOUND");
      // Unknown remains fully charged; only known token usage refunds a hold.
      const cost = charge.estimated && !charge.bounded ? a.held :
        Math.max(charge.microUsd, charge.testCeilingMicroUsd ?? 0);
      if (!Number.isSafeInteger(cost) || cost > a.held) throw Error("HINT_COST_OUTSIDE_BOUND");
      s.occupied += cost - (a.charge?.microUsd ?? a.held);
      a.charge = { ...charge, recordedMicroUsd: charge.microUsd, microUsd: cost };
    });
  }
}
/** New approval, separate file. Never rewrites the previous $15 series. */
export const refinementBudget = () => new EagerTestBudget("generated-artifacts/hint-eager/refinement/budget.json", 5_000_000);
