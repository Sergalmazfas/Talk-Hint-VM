import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { performance } from "node:perf_hooks";
import type { Pool } from "pg";
import type WebSocket from "ws";
import { AgataProvider } from "../chat/agata/provider";
import { digest } from "../chat/agata/policy";
import { RetellApiError } from "../secretaryLab/retellApi";
import { compilePublishedBaseline, loadLabCompilation } from "./freeze";
import { LabOpenAI, modelScope, type ModelScope } from "./modelTransport";
import { VoiceLabLedger, labDay, labError } from "./ledger";
import { LabConversation } from "./conversation";
import { LabAgents } from "./agents";
import { publishedBaseline } from "./baseline";
import { voiceMark, summarizeVoiceTurns, type VoiceMark } from "./metrics";
import { SERIES_CAP_USD, type LiveTurn, type LiveVariant, type LiveStatus, type LiveSessionReport } from "../../shared/agataVoiceLive";
import { StableTurnGate } from "./stableTurn";

type Installed = ReturnType<typeof loadLabCompilation>;
type Running = {
  user: string; row: any; repo: LabConversation; chat: any; bridge?: any; socket?: WebSocket;
  turns: LiveTurn[]; scopes: Map<string, ModelScope>; last?: ModelScope; events: EventEmitter;
  timer?: ReturnType<typeof setTimeout>; stopping?: Promise<LiveSessionReport>; flush?: ReturnType<typeof setTimeout>;
  saving?: Promise<void>;
};
/** Dev only. Working Agata/Katya/Hint instances are never imported or reconfigured. */
export class VoiceLabLive {
  readonly ledger: VoiceLabLedger;
  readonly agents: LabAgents;
  private installed?: { A: Installed; B: Installed; ids: { A: string; B: string }; manifests: any };
  private preparing?: Promise<void>;
  private running = new Map<string, Running>();
  private lastReconcile = new Map<string, number>();
  private readonly runtimeNonce = randomUUID();
  constructor(readonly pool: Pool, readonly origin: string, agents?: LabAgents) {
    this.ledger = new VoiceLabLedger(pool); this.agents = agents ?? new LabAgents(pool);
  }
  async ensure() {
    if (this.installed) return;
    if (!this.preparing) this.preparing = (async () => {
      const [a, b, ids] = await Promise.all([
        compilePublishedBaseline({ live: true }), compilePublishedBaseline({ live: true, candidate: true }),
        this.agents.configured(this.origin),
      ]);
      const A = loadLabCompilation(a, LabOpenAI), B = loadLabCompilation(b, LabOpenAI);
      const liveManifest = (m: any) => ({ ...m, executionInstalled: true, productionEquivalent: false,
        isolation: "Ephemeral fixture repository/history/tools; live actions/storage/auth imports denied; model SDK metered and observed." });
      this.installed = { A, B, ids, manifests: { A: liveManifest(a.manifest), B: liveManifest(b.manifest) } };
    })().finally(() => { this.preparing = undefined; });
    await this.preparing;
  }
  async status(user: string): Promise<LiveStatus> {
    let error: string | undefined;
    try { await this.ensure(); } catch (e: any) { error = e?.code ?? "AGATA_LAB_SETUP_UNAVAILABLE"; }
    const root = (await this.pool.query(`SELECT * FROM chat_agata_sessions
      WHERE user_id=$1 AND day=$2 AND evidence->>'labSeriesRoot'='true' ORDER BY created_at DESC,id DESC LIMIT 1`, [user, labDay()])).rows[0];
    const last = root ? (await this.pool.query(`SELECT id FROM chat_agata_sessions
      WHERE user_id=$1 AND evidence->>'labSeries'=$2 ORDER BY created_at DESC LIMIT 1`, [user, root.id])).rows[0] : undefined;
    const session = last ? await this.report(user, last.id) : undefined;
    const budget = root ? await this.ledger.budgetForSeries(user, root.id) : undefined;
    return { ready: !!this.installed, ...(error ? { error } : {}), baselineCommit: publishedBaseline.commit,
      model: "gpt-6-sol", voice: "retell-Merritt", seriesCapUsd: budget?.capUsd ?? SERIES_CAP_USD, dailyLimitUsd: budget?.capUsd ?? 0,
      ...(this.installed ? { agents: this.installed.ids } : {}),
      ...(budget ? { series: budget, commonBudget: { ...budget, limitUsd: budget.capUsd } } : {}),
      ...(session ? { session } : {}),
      scene: ["Свободное общение: скорость и естественность ответа.",
        "Русский, испанский, английский и переключение языков.", "Естественные паузы и перебивание.",
        "A и B — одна тема для сравнения. Постановка задач сейчас не обязательна; реальных действий нет."],
    };
  }
  async approve(user: string, request: string, capUsd = SERIES_CAP_USD) {
    await this.ensure(); return this.ledger.approve(user, request, capUsd);
  }
  async reports(user: string, before?: string) {
    if (before) await this.ledger.labOwn(user, before);
    const rows = (await this.pool.query(`SELECT id,evidence->>'variant' AS variant,state,reserve_micro_usd,created_at
      FROM chat_agata_sessions WHERE user_id=$1 AND evidence ? 'labSeries'
      AND ($2::text IS NULL OR (created_at,id)<(SELECT created_at,id FROM chat_agata_sessions WHERE id=$2 AND user_id=$1))
      ORDER BY created_at DESC,id DESC LIMIT 51`, [user, before ?? null])).rows;
    return { sessions: rows.slice(0,50).map(r => ({id:r.id,variant:r.variant,state:r.state,
      committedUsd:Number(r.reserve_micro_usd)/1e6,createdAt:r.created_at})), nextCursor: rows.length>50 ? rows[49].id : null };
  }
  async create(user: string, series: string, variant: LiveVariant, request: string) {
    await this.ensure();
    // Verify the two isolated agents immediately before admission, never update.
    await this.agents.configured(this.origin);
    const agent = this.installed!.ids[variant];
    const admission = await this.ledger.admitLab(user, series, variant, request, agent);
    await this.pool.query("UPDATE chat_agata_sessions SET evidence=evidence||$2::jsonb WHERE id=$1",
      [admission.id, JSON.stringify({ labRuntimeNonce: this.runtimeNonce, labSnapshot: this.installed!.manifests[variant] })]);
    // Session override only: no agent reconfiguration, identical for A/B.
    const provider = new AgataProvider({ request: (path: string, body: any) =>
      this.agents.api.request(path, { ...body, agent_override: { agent: {
        ...body?.agent_override?.agent, end_call_after_silence_ms: 600_000,
      } } }) } as any);
    let call: any;
    try {
      call = await provider.create(agent, admission);
      if (!/^call_[A-Za-z0-9_-]+$/.test(call.call_id ?? "") || typeof call.access_token !== "string" ||
        !Array.isArray(call.ice_servers) || call.agent_id && call.agent_id !== agent)
        labError("AGATA_LAB_ADMISSION_INVALID", 502);
      await this.ledger.active(admission.id, call.call_id);
    } catch (e) {
      if (e instanceof RetellApiError && [400, 401, 402, 403, 404, 422, 429].includes(e.status)) {
        await this.pool.query(`UPDATE chat_agata_sessions SET state='ended',reserve_micro_usd=0,
          ended_at=now(),end_reason='provider_rejected' WHERE id=$1 AND state='admitting' AND evidence ? 'labSeries'`, [admission.id]);
        labError("AGATA_LAB_ADMISSION_REJECTED", 502);
      }
      await this.ledger.unknown(admission.id, "admission_outcome_unknown");
      labError("AGATA_LAB_ADMISSION_UNKNOWN_NO_RETRY", 503);
    }
    const row = await this.ledger.own(user, admission.id);
    this.session(row);
    return { id: row.id, call, agentId: agent, maxSeconds: admission.seconds, report: await this.report(user, row.id) };
  }
  private session(row: any) {
    const previous = this.running.get(row.id);
    if (previous) return previous;
    const variant = row.evidence.variant as LiveVariant;
    const module = this.installed![variant];
    const repo = new LabConversation(row.user_id, row.conversation_id, module.ChatError);
    const provider = new module.ResponsesChatProvider(repo.places());
    const denied = () => Promise.reject(new module.ChatError("AGATA_LAB_ACTION_DENIED", 403));
    const chat = new module.ChatService(repo, provider, {}, { saveHint: denied, reviewSecretary: denied });
    chat.documents = {}; chat.tables = {}; // Capability only. All actual tool dispatch is fixture-owned.
    const session: Running = { user: row.user_id, row, repo, chat, turns: [], scopes: new Map(), events: new EventEmitter() };
    session.events.setMaxListeners(8);
    const left = Math.max(1, row.max_seconds * 1000 - (Date.now() - new Date(row.created_at).getTime()));
    session.timer = setTimeout(() => void this.stop(row.user_id, row.id, "session_limit").catch(() => {}), left);
    session.timer.unref(); this.running.set(row.id, session); return session;
  }
  private changed(s: Running) {
    if (s.flush) return;
    s.flush = setTimeout(() => {
      s.flush = undefined;
      void this.persist(s).catch(() => this.stop(s.user, s.row.id, "metric_storage_error").catch(() => {}));
    }, 30);
    s.flush.unref();
  }
  private persist(s: Running) {
    const snapshot = JSON.stringify({ labTurns: s.turns });
    const saving = (s.saving ?? Promise.resolve()).catch(() => {}).then(async () => {
      await this.pool.query(`UPDATE chat_agata_sessions SET evidence=evidence||$2::jsonb
        WHERE id=$1 AND user_id=$3 AND evidence ? 'labSeries'`, [s.row.id, snapshot, s.user]);
    });
    s.saving = saving; return saving;
  }
  private scope(s: Running, event: any): ModelScope | undefined {
    if (event.interaction_type !== "response_required" || !Number.isSafeInteger(event.response_id) || event.response_id < 1) return s.last;
    const turns = Array.isArray(event.transcript) ? event.transcript : [];
    const userTurns = turns.filter((t: any) => t.role === "user");
    const last = userTurns.at(-1)?.content;
    if (typeof last !== "string" || !last.trim() || last.length > 20000) return undefined;
    const key = digest(JSON.stringify([userTurns.length, last]));
    const old = s.scopes.get(key);
    if (old) {
      // Rebind an in-flight identical response id; do not create another paid turn.
      old.turn.responseId = event.response_id;
      for (const mark of old.turn.marks) mark.responseId = event.response_id;
      s.events.emit("turn", { turn: old.turn.turn, responseId: old.turn.responseId, epoch: old.turn.epoch });
      return old;
    }
    if (s.turns.length >= 1000) labError("AGATA_LAB_TURN_LIMIT", 429);
    if (s.last?.turn.outcome === "incomplete") {
      s.last.turn.outcome = "cancelled";
      s.last.turn.cancellationReason = s.last.turn.userTurnCount === userTurns.length
        ? "same_user_turn_revision" : "new_user_turn";
    }
    const turn: LiveTurn = { turn: randomUUID(), responseId: event.response_id, epoch: s.turns.length + 1,
      variant: s.row.evidence.variant, outcome: "incomplete", warmup: false, marks: [], tools: [],
      userTurnCount: userTurns.length };
    const mark = (point: "T1" | "T2" | "T3" | "T4") => {
      if (!turn.marks.some(m => m.point === point)) turn.marks.push({ turn: turn.turn, responseId: turn.responseId,
        epoch: turn.epoch, point, clock: "server", milliseconds: performance.now(), uncertaintyMs: 1, source: "server_event" });
      this.changed(s);
    };
    mark("T1");
    const scope: ModelScope = { turn, text: last, previousUserTurns: userTurns.length - 1,
      pendingCard: Array.from(s.repo.messagesById.values()).some(m => !!m.action),
      mark, changed: () => this.changed(s) };
    s.turns.push(turn); s.scopes.set(key, scope); s.last = scope;
    s.events.emit("turn", { turn: turn.turn, responseId: turn.responseId, epoch: turn.epoch });
    return scope;
  }
  async attach(socket: WebSocket, ticket: string, callId: string) {
    await this.ensure();
    let row: any;
    for (let i = 0; i < 16; i++) {
      try { row = await this.ledger.byTicket(ticket, callId); break; }
      catch (e: any) {
        if (e?.code !== "AGATA_ADMITTING") throw e;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }
    if (!row?.evidence?.labSeries || !["A", "B"].includes(row.evidence.variant) ||
      row.agent_id !== this.installed!.ids[row.evidence.variant as LiveVariant] ||
      row.evidence.labRuntimeNonce !== this.runtimeNonce) labError("AGATA_LAB_SCOPE_REJECTED", 403);
    const call = await this.agents.api.request(`/v2/get-call/${callId}`);
    if (call.agent_id !== row.agent_id || call.call_type !== "web_call" || call.call_id !== callId)
      labError("AGATA_LAB_SCOPE_REJECTED", 403);
    const s = this.session(row);
    if (s.socket?.readyState === 1 || s.stopping) labError("AGATA_LAB_SOCKET_BUSY");
    s.socket = socket;
    const rawSend = (data: string) => {
      socket.send(data);
      const event = JSON.parse(data), scope = modelScope.getStore() ?? s.last;
      if (!scope || event.response_type !== "response" || event.response_id < 1) return;
      if (event.content?.trim() && !scope.turn.marks.some(m => m.point === "T4")) {
        scope.turn.marks.push({ turn: scope.turn.turn, epoch: scope.turn.epoch, responseId: scope.turn.responseId,
          point: "T4", clock: "server", source: "server_event", milliseconds: performance.now(), uncertaintyMs: 1 });
      }
      if (event.content_complete && !event.end_call && scope.turn.outcome === "incomplete") {
        const message = Array.from(s.repo.messagesById.values()).filter(m => m.role === "assistant").at(-1);
        scope.turn.outcome = message?.status === "complete" ? "complete" : message?.errorCode ? "failed" : "incomplete";
        if (message?.errorCode) scope.turn.failure = message.errorCode;
      }
      this.changed(s);
    };
    const proxy = {
      get readyState() { return socket.readyState; },
      send: rawSend, close: (code: number, reason: string) => socket.close(code, reason),
      on: (name: string, listener: (...args: any[]) => any) => {
        if (name !== "message") { socket.on(name as any, listener); return proxy; }
        const deliver = (event: any) => {
          if (s.stopping || socket.readyState !== 1) return;
          let scope: ModelScope | undefined;
          try { scope = this.scope(s, event); }
          catch { socket.close(1008, "Invalid laboratory event"); return; }
          if (event.turntaking === "user_turn" && s.last?.turn.outcome === "incomplete") {
            s.last.turn.cancellationReason = "user_turn_signal";
            this.changed(s);
          }
          const data = Buffer.from(JSON.stringify(event));
          if (scope) modelScope.run(scope, () => listener(data)); else listener(data);
        };
        const gate = s.row.evidence.variant === "B" ? new StableTurnGate(deliver, reason => {
          // Counters only, no transcripts or conversation hashes retained.
          const counts = s.row.evidence.labStabilization ??= {};
          counts[reason] = (counts[reason] ?? 0) + 1;
          void this.pool.query("UPDATE chat_agata_sessions SET evidence=evidence||$2::jsonb WHERE id=$1",
            [s.row.id, JSON.stringify({ labStabilization: counts })]).catch(() => {});
        }) : undefined;
        socket.on("close", () => gate?.dispose());
        socket.on("error", () => gate?.dispose());
        socket.on("message", data => {
          let event: any;
          try { event = JSON.parse(data.toString()); }
          catch { socket.close(1008, "Invalid laboratory event"); return; }
          if (gate) gate.push(event); else deliver(event);
        });
        return proxy;
      },
    };
    const provider = new AgataProvider(this.agents.api);
    const module = this.installed![row.evidence.variant as LiveVariant];
    const store = Object.create(this.ledger);
    store.modelMeter = (user: string, conversation: string, id: string) => {
      const meter = this.ledger.modelMeter(user, conversation, id);
      const convert = (e: any) => { throw new module.ChatError(e?.code ?? "AGATA_LAB_METER_FAILED", e?.status ?? 503); };
      return { reserve: (q: any) => meter.reserve(q).catch(convert),
        settle: (key: string, receipt: any) => meter.settle(key, receipt).catch(convert) };
    };
    const trace = {
      event: () => {}, sent: () => {},
      failure: (_stage: string, error: any) => {
        const scope = modelScope.getStore() ?? s.last;
        if (scope) { scope.turn.failure = /^[A-Z0-9_]+$/.test(error?.code ?? "") ? error.code : "ROUND_FAILED"; this.changed(s); }
      },
      close: (_socket: any, code: number, reason: string) => socket.close(code, reason),
    };
    s.bridge = new module.AgataBridge(proxy, row, s.chat, store, provider, () => {}, trace);
    s.bridge.start();
    socket.once("close", () => {
      if (!s.stopping) void this.stop(s.user, s.row.id, "transport_closed").catch(() => {});
    });
  }
  async marks(user: string, id: string, raw: unknown[]) {
    await this.ledger.labOwn(user, id);
    const s = this.running.get(id);
    if (!s || s.user !== user) labError("AGATA_LAB_SESSION_NOT_IN_PROCESS");
    const marks = raw.map(value => voiceMark.parse(value));
    if (marks.some(m => m.clock !== "client" || !["T0", "T5"].includes(m.point))) labError("AGATA_LAB_CLIENT_MARK_REJECTED", 400);
    const additions: { turn: LiveTurn; mark: VoiceMark }[] = [];
    for (const mark of marks) {
      const turn = s.turns.find(t => t.turn === mark.turn && t.responseId === mark.responseId && t.epoch === mark.epoch);
      if (!turn) labError("AGATA_LAB_MARK_SCOPE_REJECTED");
      const prior = turn.marks.find(m => m.point === mark.point);
      if (prior && JSON.stringify(prior) !== JSON.stringify(mark)) labError("AGATA_LAB_MARK_ALREADY_RECORDED");
      if (!prior) additions.push({ turn, mark });
    }
    for (const { turn } of additions) {
      const combined = [...turn.marks, ...additions.filter(a => a.turn === turn).map(a => a.mark)];
      if (new Set(combined.map(m => m.point)).size !== combined.length) labError("AGATA_LAB_DUPLICATE_MARK", 400);
      const a = combined.find(m => m.point === "T0"), b = combined.find(m => m.point === "T5");
      if (a && b && (b.milliseconds < a.milliseconds || b.milliseconds - a.milliseconds > 30000))
        labError("AGATA_LAB_CLIENT_SPAN_REJECTED", 400);
    }
    for (const { turn, mark } of additions) turn.marks.push(mark);
    await this.persist(s); return { accepted: true };
  }
  async report(user: string, id: string): Promise<LiveSessionReport> {
    let row = await this.ledger.labOwn(user, id);
    const s = this.running.get(id);
    if (!row.evidence?.labSeries) labError("AGATA_LAB_SCOPE_REJECTED", 403);
    if (!s && row.call_id && ["active","admitting"].includes(row.state) &&
      row.evidence.labRuntimeNonce !== this.runtimeNonce)
      return this.stop(user, id, "lab_runtime_restarted");
    if (!s && row.call_id && (row.evidence.retellCostUnreported || row.state === "unknown") &&
      Date.now() - (this.lastReconcile.get(id) ?? 0) >= 5000) {
      this.lastReconcile.set(id, Date.now());
      if (this.lastReconcile.size > 64) this.lastReconcile.delete(this.lastReconcile.keys().next().value!);
      try {
        const call = await new AgataProvider(this.agents.api).get(row.call_id);
        // Free receipt lookup only. No new call, model request or auto-resume.
        if (await this.ledger.settle(row, call)) row = await this.ledger.labOwn(user, id);
      } catch { /* Preserve the hold and the explicit unknown status. */ }
    }
    const turns: LiveTurn[] = s?.turns ?? row.evidence.labTurns ?? [];
    const active = s?.last?.turn;
    const reply = s ? Array.from(s.repo.messagesById.values()).filter(m => m.role === "assistant").at(-1)?.text : undefined;
    return { id, variant: row.evidence.variant, state: row.state, callId: row.call_id, maxSeconds: row.max_seconds,
      endReason: row.evidence.closeIntent?.reason ?? row.end_reason,
      committedUsd: Number(row.reserve_micro_usd) / 1e6,
      modelUnknownUsd: Object.values(row.evidence.modelRounds ?? {}).reduce<number>((n, r: any) =>
        n + (r.state === "reported" ? 0 : r.committedMicro), 0) / 1e6,
      turns, statistics: summarizeVoiceTurns(turns),
      seriesBudget: await this.ledger.budgetForSeries(user, row.evidence.labSeries),
      stabilization: row.evidence.labStabilization ?? {},
      ...(row.evidence.labReservation ? { budgetReservation: row.evidence.labReservation } : {}),
      activeTurn: active ? { turn: active.turn, responseId: active.responseId, epoch: active.epoch } : null,
      ...(reply ? { lastReply: reply.slice(-20000) } : {}), requestOutcomeUnknown: row.state === "unknown",
    };
  }
  async joined(user: string, id: string) {
    const row = await this.ledger.labOwn(user, id);
    if (!row.evidence?.labSeries || row.state !== "active") labError("AGATA_SESSION_NOT_ACTIVE");
    await this.pool.query("UPDATE chat_agata_sessions SET evidence=evidence||'{\"sdkLive\":true}'::jsonb WHERE id=$1 AND user_id=$2", [id, user]);
  }
  async stop(user: string, id: string, reason = "user_closed"): Promise<LiveSessionReport> {
    const row = await this.ledger.labOwn(user, id);
    if (!row.evidence?.labSeries) labError("AGATA_LAB_SCOPE_REJECTED", 403);
    const s = this.running.get(id);
    if (s?.stopping) return s.stopping;
    const done = (async () => {
      if (s?.timer) clearTimeout(s.timer);
      if (s?.bridge) await s.bridge.finish(reason).catch(() => {});
      if (row.call_id) {
        try {
          const provider = new AgataProvider(this.agents.api);
          let call = await provider.get(row.call_id);
          if (call.call_id !== row.call_id || call.agent_id !== row.agent_id || call.call_type !== "web_call")
            labError("AGATA_LAB_SCOPE_REJECTED", 403);
          if (!["ended", "error", "not_connected"].includes(call.call_status)) {
            await provider.stop(row.call_id); call = await provider.get(row.call_id);
          }
          if (!await this.ledger.settle(row, call)) await this.ledger.unknown(id, "stop_usage_not_reported");
        } catch { await this.ledger.unknown(id, "stop_usage_unknown"); }
      }
      if (s) {
        for (const turn of s.turns) if (turn.outcome === "incomplete") {
          turn.outcome = "cancelled";
          turn.cancellationReason ??= `session_stop:${reason}`;
        }
        if (s.flush) { clearTimeout(s.flush); s.flush = undefined; }
        await this.persist(s);
        s.socket?.close(1000, "Laboratory session ended");
        // Ephemeral text is not a retained corpus.
        s.repo.dispose(); s.scopes.clear(); s.events.removeAllListeners();
        this.ledger.clear(id); this.running.delete(id);
      }
      return this.report(user, id);
    })();
    if (s) s.stopping = done;
    return done;
  }
  async events(user: string, id: string, listener: (event: any) => void) {
    await this.ledger.labOwn(user, id); const s = this.running.get(id);
    if (!s || s.user !== user) labError("AGATA_LAB_SESSION_NOT_IN_PROCESS");
    s.events.on("turn", listener);
    if (s.last) listener({ turn: s.last.turn.turn, responseId: s.last.turn.responseId, epoch: s.last.turn.epoch });
    return () => s.events.removeListener("turn", listener);
  }
}
