import { randomUUID } from "node:crypto";
import { meteredUsageMicro, type ChatRoundMeter } from "../server/chat/roundMeter";

/** A test allowance, never a production reservation or invoice. Unknown stops. */
export class Step6Budget {
  state: any = { priorMicro: 12417, spentMicro: 12417, heldMicro: 0, capMicro: 3000000,
    unknown: false, rounds: [], fees: [] };
  constructor(private persist: () => void) {}
  hold(n: number) {
    if (this.state.unknown || this.state.spentMicro + this.state.heldMicro + n > this.state.capMicro)
      throw Error("STEP6_TEST_BUDGET_STOP");
    this.state.heldMicro += n; this.persist();
  }
  pay(held: number, cost: number) {
    this.state.heldMicro -= held; this.state.spentMicro += cost; this.persist();
  }
  meter(label: string, real?: ChatRoundMeter): ChatRoundMeter {
    return { reserve: async q => {
      this.hold(q.reserveMicro);
      let id: string;
      try { id = real ? await real.reserve(q) : randomUUID(); }
      catch (e) { this.pay(q.reserveMicro, 0); throw e; } // No model request sent.
      this.state.rounds.push({ id, label, held: q.reserveMicro, settled: false }); this.persist(); return id;
    }, settle: async (id, receipt) => {
      const row = this.state.rounds.find((r: any) => r.id === id);
      if (!row || row.settled) return;
      const micro = meteredUsageMicro(receipt?.usage);
      row.micro = micro; row.usage = receipt?.usage; row.state = receipt?.responseState ?? null;
      row.settled = true;
      if (micro === null) { this.state.unknown = true; this.persist(); }
      else this.pay(row.held, micro);
      await real?.settle(id, receipt);
      this.persist();
    } };
  }
  fee(key: string, cost: number, state: "attempt" | "reported" | "unknown" | "rejected") {
    if (state === "attempt") { this.hold(cost); this.state.fees.push({ key, held: cost, settled: false }); }
    else {
      const row = this.state.fees.find((r: any) => r.key === key && !r.settled);
      if (!row) throw Error("FEE_WITHOUT_ATTEMPT");
      row.state = state; row.micro = state === "rejected" ? 0 : cost; row.settled = true;
      if (state === "unknown") this.state.unknown = true;
      else this.pay(row.held, row.micro);
    }
    this.persist();
  }
}
