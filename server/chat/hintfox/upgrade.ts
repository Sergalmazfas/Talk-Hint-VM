import { WebSocketServer } from "ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { ChatError } from "../contracts";
import type { HintFoxRuntime } from "./runtime";
import { requireHintFoxAccess } from "./policy";
import { randomUUID } from "node:crypto";
import { hintFoxDiagnostic } from "./diagnostics";

type Identity = { id: string; owner: boolean };
let load: (() => Promise<HintFoxRuntime>) | undefined;
let identify: ((token: string) => Promise<Identity | undefined>) | undefined;
export function configureHintFox(loader: () => Promise<HintFoxRuntime>,
  identity: (token: string) => Promise<Identity | undefined>) { load = loader; identify = identity; }
const server = new WebSocketServer({ noServer: true, maxPayload: 65536 });
export async function upgradeHintFox(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const connectionId = randomUUID();
  try {
    requireHintFoxAccess();
    if (req.url !== "/chat-hintfox-stream" || req.headers.origin) throw new ChatError("INVALID_REQUEST", 400);
    const token = /^Bearer ([^\s]+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!token || !identify || !load) throw new ChatError("UNAUTHORIZED", 401);
    const identity = await identify(token);
    if (!identity) throw new ChatError("UNAUTHORIZED", 401);
    const runtime = await load();
    await runtime.requireAvailable(identity.owner);
    const ticket = req.headers["x-talkhint-voice-token"];
    if (typeof ticket !== "string") throw new ChatError("TOKEN_EXPIRED_OR_USED", 410);
    const row = await runtime.store.consume(identity.id, ticket);
    runtime.validateSessionContract(row);
    if (socket.destroyed) { await runtime.store.finish(identity.id, row.id, "upgrade_cancelled", null); return; }
    server.handleUpgrade(req, socket, head, ws => {
      hintFoxDiagnostic({ event: "ws_upgrade_accepted", sessionId: row.id, connectionId, httpStatus: 101 });
      runtime.attach(ws, row);
    });
  } catch (e) {
    const status = e instanceof ChatError ? e.status : 503;
    hintFoxDiagnostic({ event: "ws_upgrade_rejected", connectionId, httpStatus: status,
      code: e instanceof ChatError ? e.code : "HINTFOX_UNAVAILABLE",
      originPresent: !!req.headers.origin, authorizationPresent: !!req.headers.authorization,
      voiceTokenPresent: typeof req.headers["x-talkhint-voice-token"] === "string" });
    const body = JSON.stringify({ error: e instanceof ChatError ? e.code : "HINTFOX_UNAVAILABLE", retryable: false });
    if (!socket.destroyed) socket.end(`HTTP/1.1 ${status} Rejected\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
  }
}
