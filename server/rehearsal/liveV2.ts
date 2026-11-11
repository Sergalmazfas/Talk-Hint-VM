import { createHash } from "node:crypto";
import type { EngineStream } from "../secretary/conversationEngine";

export const LIVE_V2_ID = "live-v2";
export const LIVE_V2_DURATION_MS = 300_000;
/** Owner's exact, single style paragraph. No manners-v1 policy or text filter. */
export const LIVE_V2_STYLE = "Говори как живой человек по телефону: коротко, одной-двумя фразами, тепло. Отвечай сразу на то, что спросили. Если тебя перебили — замолчи и слушай. Сама веди разговор к цели поручения, пункт за пунктом, не повторяйся. Говори на языке собеседника.";
export const LIVE_V2_HASH = createHash("sha256").update(LIVE_V2_STYLE).digest("hex");
export function withLiveV2Style(stream: EngineStream): EngineStream {
  return request => stream({ ...request, instructions: request.instructions + "\n\n" + LIVE_V2_STYLE });
}
