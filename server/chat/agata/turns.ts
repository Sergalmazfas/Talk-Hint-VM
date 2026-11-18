import { digest } from "./policy";

/** Hashes only, bounded in the existing session evidence; no extra transcript in logs. */
export class AgataTurnLedger {
  private seen: string[];
  constructor(evidence: any) {
    this.seen = Array.isArray(evidence?.handledTurnKeys)
      ? evidence.handledTurnKeys.filter((v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v)).slice(-64)
      : [];
    if (typeof evidence?.turnKey === "string" && !this.seen.includes(evidence.turnKey))
      this.seen.push(evidence.turnKey);
  }
  key(userTurns: number, text: string) {
    // Preserve the historical key for installed sessions and reconnects.
    return digest(JSON.stringify([userTurns, text]));
  }
  has(key: string) { return this.seen.includes(key); }
  remember(key: string) {
    this.seen = [...this.seen.filter(k => k !== key), key].slice(-64);
    return [...this.seen];
  }
}
