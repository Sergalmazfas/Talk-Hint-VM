import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { LiveHintStore } from "../server/liveHint/store";
import { LiveTransport } from "../server/voice/liveTransport";
import { RealtimeHintTransport } from "../server/liveHint/realtimeTransport";
import { hintFixtures } from "./livehint-fixtures";
import { root, traceWriter } from "./livehint-diagnose";
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export async function runComparison(audio: Buffer[], run: string, permission: any) {
  if (permission.inspectedBaseline !== true) throw Error("BASELINE_INSPECTION_REQUIRED");
  // Baseline deliberately stayed running to retain identical audio IN MEMORY.
  // Load the inspected correction, not its already cached pre-diagnosis class.
  const url = new URL("../server/liveHint/session.ts?diagnosed-comparison-v2", import.meta.url);
  const { LiveHintSession } = await import(url.href);
  if (LiveHintSession.END_SILENCE_MS !== 1000) throw Error("STALE_COMPARISON_CODE_NO_NETWORK");
  const store = new LiveHintStore(), results: any[] = [];
  for (const variant of ["live-transcript", "realtime-text"] as const) {
    for (let i = 0; i < hintFixtures.length; i++) {
      const f = hintFixtures[i], started = performance.now(), trace = traceWriter(`${variant}-${i + 1}`, started);
      const row: any = { variant, fixture: i + 1, guest: f.guest, contextBasis: "reconstructed",
        cards: [], errors: [], phoneLatencyMs: null, audioSeconds: audio[i].length / 8000 };
      results.push(row);
      const save = () => writeFileSync(`${root}/comparison.json`, JSON.stringify({ scope: "synthetic_server_not_iPhone",
        sameAudioInBothVariants: true, run, results }, null, 2));
      let lastSpeechEnd = 0;
      const s = new LiveHintSession(`CA${String(i).padStart(32, "0")}`, {
        context: () => JSON.stringify({ goal: f.goal, actualOwnerContext: f.owner, priorHints: [] }),
        hold: id => store.hold(id), receipt: (id, usage, reason) => store.receipt(id, usage, reason),
        emit: e => {
          trace("ui", e);
          if (e.type === "suggestion") row.cards.push({ ...e,
            pacedSpeechEndToCardMs: Math.round(performance.now() - lastSpeechEnd) });
          if (e.type === "hint_provider_error") row.errors.push(e.code);
        },
        factory: (c, receive) => variant === "live-transcript" ? new LiveTransport(c, receive) :
          new RealtimeHintTransport(c.instructions, receive, (direction, event) => trace(`wire_${direction}`, event)),
        trace: (direction, e, epoch) => trace(`logical_${direction}`, e, epoch),
      });
      try {
        for (let offset = 0; offset < audio[i].length; offset += 160) {
          const b = Buffer.alloc(160, 255); audio[i].copy(b, 0, offset, Math.min(audio[i].length, offset + 160));
          let energy = 0;
          for (const v of b) { const u = ~v & 255; energy += (((((u & 15) << 3) + 132) << ((u >> 4) & 7)) - 132) ** 2; }
          if (Math.sqrt(energy / b.length) > 700) lastSpeechEnd = performance.now();
          s.append(b); await sleep(20);
          if (row.errors.length) break;
        }
        // Keep the same real-time silence and final observation window for both models.
        for (let j = 0; j < 550 && !row.errors.length; j++) {
          s.append(Buffer.alloc(160, 255)); await sleep(20);
          if (row.cards.length && j > 65) break;
        }
      } finally { s.stop(); await sleep(300); row.audit = s.events; save(); }
      console.log("COMPARE", variant, i + 1, "cards", row.cards.length, "errors", row.errors.join(","));
      if (row.errors.includes("LIVEHINT_UNAVAILABLE")) {
        // Access/budget failures cannot be called an unsuccessful model answer.
        console.log("STOPPED_VARIANT_ACCESS_OR_BUDGET"); break;
      }
    }
  }
}
