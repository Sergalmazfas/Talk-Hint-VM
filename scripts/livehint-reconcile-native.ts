import { readFileSync, writeFileSync } from "node:fs";
import { LiveHintStore } from "../server/liveHint/store";
import { liveHintDev } from "../server/liveHint/policy";
async function main() {
  if (!liveHintDev() || !process.argv.includes("--proven-closed-only")) throw Error("DEV_APPROVAL_REQUIRED");
  const path = "generated-artifacts/livehint/server-state.json", before = JSON.parse(readFileSync(path, "utf8"));
  const marker = before.attempts.findIndex((a: any) => a.id.startsWith("diagnose-") && a.id.endsWith("-tts-envelope"));
  if (marker < 0) throw Error("NO_NEW_APPROVED_SERIES");
  const store = new LiveHintStore(), items: any[] = [];
  for (const a of before.attempts.slice(marker + 1)) {
    const r = before.receipts[a.id];
    if (r?.reason === "session.closed" && Number.isInteger(r?.usage?.seconds)) {
      items.push({ id: a.id, ...(await store.reconcileClosedNativeLive(a.id)) });
    }
  }
  const after = JSON.parse(readFileSync(path, "utf8"));
  const result = { tariffSource: "https://developers.openai.com/api/docs/models/gpt-live-1.1",
    nativeUsdPerMinute: .05, method: "ceil duration to whole minute; prior carry and unknown retained",
    beforeMicroUsd: before.chargedMicroUsd, afterMicroUsd: after.chargedMicroUsd, items };
  writeFileSync("generated-artifacts/livehint/diagnosis/reconciliation.json", JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ count: items.length, beforeUsd: before.chargedMicroUsd / 1e6,
    afterUsd: after.chargedMicroUsd / 1e6, remainingUsd: (20e6 - after.chargedMicroUsd) / 1e6 }));
}
void main();
