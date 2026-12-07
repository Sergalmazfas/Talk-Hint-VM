/** Owner-approved Dev-only paid FRONT classification. No PG, voice provider,
 * actual helper/file/GPS/web call, or phone call. Runs once, logs no speech.
 * Quote reserved before model; unknown usage stops further calls. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { generateAssistantFront } from "../server/assistants/front";
import { meteredUsageMicro, type ChatRoundMeter } from "../server/chat/roundMeter";
import type { Message } from "../server/chat/contracts";

const out = "generated-artifacts/mint-step6/probe.json";
if (process.env.NODE_ENV !== "development" || process.env.REPLIT_DEPLOYMENT === "1" ||
    process.env.MINT_STEP6_SMOKE !== "OWNER_APPROVED_SHARED_3_USD" || existsSync(out))
  throw Error("DEV_ONCE_OPT_IN_REQUIRED");
mkdirSync("generated-artifacts/mint-step6", { recursive: true });
const inputs = [
  ["grace", "Сверь отчёт фирмы Grace с нашим планом по топливу и милям.", "tables"],
  ["cab", "Ключ в кабине. Где ближайшее место и сколько миль до него?", "maps"],
  ["hint", "Катя договорилась, теперь мастер хочет говорить со мной. Подготовь Hint.", "hint_prep"],
  ["massage", "Сделай таблицу магазинов массажных столов: цена, отзывы и доставка.", "tables"],
  ["confirmation", "Прочитай confirmation: адрес, pickup number и ставка.", "documents"],
] as const;
const state: any = { scope: "Dev paid front-only; synthetic text/Retell; no helper execution",
  limitMicro: 3_000_000, usedMicro: 0, heldMicro: 0, unknown: false, rows: [] };
const persist = () => writeFileSync(out, JSON.stringify(state, null, 2));
persist();
try {
  for (const persona of ["text", "agata"] as const) for (const [name, phrase, expected] of inputs) {
    const row: any = { persona, name, expected, selected: false, complete: false, usageMicro: null };
    state.rows.push(row);
    const meter: ChatRoundMeter = {
      reserve: async q => {
        if (state.unknown || state.usedMicro + state.heldMicro + q.reserveMicro > state.limitMicro)
          throw Error("TEST_BUDGET_STOP");
        state.heldMicro += q.reserveMicro; persist(); return "single-round";
      },
      settle: async (_, receipt) => {
        const micro = meteredUsageMicro(receipt?.usage);
        if (micro === null) state.unknown = true;
        else state.usedMicro += micro;
        row.usageMicro = micro; row.providerState = receipt?.responseState ?? null;
        state.heldMicro = 0; persist();
      },
    };
    const history = [{ id: "synthetic", userId: "synthetic", conversationId: "synthetic",
      sequence: 1, role: "user", status: "complete", text: phrase,
      clientRequestId: "synthetic", attachmentIds: [], createdAt: new Date().toISOString() }] as Message[];
    const front = { dispatch: async () => { row.selected = true; return { caseId: "synthetic" }; },
      status: async () => { throw Error("UNEXPECTED_STATUS"); } };
    try {
      for await (const event of generateAssistantFront("gpt-6-sol", history, new AbortController().signal,
        "ru", persona === "agata", front, meter)) if (event.complete) row.complete = true;
    } catch (e) {
      row.error = e instanceof Error && /^(TEST_BUDGET_STOP|ASSISTANT_FRONT_[A-Z_]+)$/.test(e.message)
        ? e.message : "PROVIDER_OR_FRONT_FAILED"; persist(); throw e;
    }
    persist();
    if (!row.selected || !row.complete || state.unknown) throw Error("FRONT_PROBE_INCOMPLETE_STOP");
  }
} finally {
  persist();
  console.log(JSON.stringify({ rows: state.rows.map((r: any) => ({
    persona: r.persona, name: r.name, selected: r.selected, complete: r.complete,
    usageMicro: r.usageMicro, providerState: r.providerState, error: r.error })),
    usedMicro: state.usedMicro, heldMicro: state.heldMicro, unknown: state.unknown }));
}
