import { z } from "zod";
import { labCaseInput, labModel, labVariantInput, runSelection, startRun,
  type LabSelection, type LabQuote, type LabCase } from "../../shared/chatLab";
import { CAP, MAX_ROUNDS, fail, hash } from "./contracts";
import { LabStore } from "./store";
import { ExistingProviderAdapter, configured, providerOf, type LabAdapter } from "./adapters";
import { LabRunner } from "./runner";
import { DRAFT_PROMPT, runtimeSnapshot, snapshotVariant } from "./snapshots";
import { sourceDrafts, syntheticCases } from "./fixtures";
import { Sandbox } from "./sandbox";

const MAX_TARIFF_AGE = 7 * 86400_000;
export const devOnly = () => process.env.NODE_ENV === "development" && process.env.REPLIT_DEPLOYMENT !== "1";
export const paidGate = () => devOnly() && process.env.CHAT_LAB_PAID_ENABLED === "true";
export class ChatLab {
  private enabledOwners = new Set<string>(); // Explicit owner control; resets OFF after a restart.
  private preflights = new Map<string, number>();
  readonly runner: LabRunner;
  constructor(readonly store = new LabStore(), readonly adapter: LabAdapter = new ExistingProviderAdapter(),
    private allowed = paidGate) {
    this.runner = new LabRunner(store, adapter, owner => this.enabledOwners.has(owner) && this.allowed());
  }
  status(owner: string) {
    return { enabled: this.enabledOwners.has(owner), paidEnabled: this.allowed(), environment: process.env.NODE_ENV,
      scope: "Dev only · cached-recognition · sandbox tools · no native/audio/OCR test",
      roles: { launch: "Стёпа Болтунов — ручной запуск владельцем", qa: "Вера Болтунова — независимая QA",
        acceptance: "Рома Болтунов — приёмка отчёта", release: "Только владелец; без автоматического Publish" } };
  }
  control(owner: string, enabled: boolean) {
    if (enabled) this.enabledOwners.add(owner); else this.enabledOwners.delete(owner);
    if (!enabled) this.runner.stopAll(owner);
    return this.status(owner);
  }
  private requireEnabled(owner: string) { if (!this.enabledOwners.has(owner)) fail("LAB_DISABLED"); }
  async catalog(owner: string) {
    const [cases, variants] = await Promise.all([this.store.list(owner, "cases"), this.store.list(owner, "variants")]);
    return { cases, variants, privateCorpusEnabled: process.env.CHAT_LAB_PRIVATE_CORPUS_ENABLED === "true",
      models: labModel.options.map(id => ({ id, provider: providerOf(id), configured: configured(id) })) };
  }
  async putCase(owner: string, body: unknown) {
    this.requireEnabled(owner);
    const input = labCaseInput.parse(body);
    // A corpus copy must not silently extend the retention of original private documents.
    // Keep placeholders, but import real private content only after the owner settles retention.
    if (input.scope === "private" && process.env.CHAT_LAB_PRIVATE_CORPUS_ENABLED !== "true" &&
      (input.status !== "draft" || input.attachments.length || input.sources.length || Object.keys(input.profile).length ||
        Object.keys(input.profession).length || input.places.length || input.steps.some(s => s.user !== "Исходные материалы ещё не импортированы.")))
      fail("LAB_PRIVATE_RETENTION_APPROVAL_REQUIRED");
    if (new Set(input.sources.map(s => s.id)).size !== input.sources.length ||
      new Set(input.attachments.map(a => a.id)).size !== input.attachments.length) fail("LAB_DUPLICATE_SOURCE", 400);
    for (const a of input.attachments) if (hash(a.extraction) !== a.extractionHash) fail("LAB_EXTRACTION_HASH_MISMATCH", 400);
    return this.store.put(owner, "cases", input);
  }
  async putVariant(owner: string, body: unknown) {
    this.requireEnabled(owner);
    const input = labVariantInput.parse(body);
    if (!input.tariff.inputPerMillion || !input.tariff.outputPerMillion) fail("LAB_TARIFF_MUST_BE_POSITIVE", 400);
    if (input.promptKind === "baseline" && (input.model !== "gpt-6-sol" || input.maxOutputTokens !== 6000))
      fail("LAB_BASELINE_MUST_MATCH_PRODUCTION", 400);
    return this.store.put(owner, "variants", await snapshotVariant(input));
  }
  async seed(owner: string) {
    this.requireEnabled(owner);
    for (const c of [...syntheticCases(), ...sourceDrafts()]) await this.store.put(owner, "cases", c);
    for (const track of ["text", "agata-text"] as const) {
      for (const [name, model, promptKind] of [
        ["A · текущий", "gpt-6-sol", "baseline"], ["B · универсальный черновик", "gpt-6-sol", "draft"],
        ["C · Terra", "gpt-5.6-terra", "draft"], ["D · Sonnet", "claude-sonnet-5-5", "draft"],
        ["QA · Opus", "claude-opus-5-5", "draft"],
      ] as const) {
        const rates = model === "gpt-5.6-terra" ? [2, 12] : model.startsWith("claude-opus") ? [4, 20]
          : model.startsWith("claude-sonnet") ? [2, 10] : [2.5, 10];
        await this.store.put(owner, "variants", await snapshotVariant({ name: `${name} · ${track}`, model, promptKind, track,
          draft: promptKind === "draft" ? DRAFT_PROMPT : "", language: "ru", maxOutputTokens: 6000,
          tariff: { inputPerMillion: rates[0], outputPerMillion: rates[1], confirmedAt: "1970-01-01T00:00:00.000Z",
            source: "Неподтверждённый снимок из кода; перед оплатой создайте новую версию с проверенным тарифом." } }));
      }
    }
    return this.catalog(owner);
  }
  async preflight(owner: string, model: string) {
    this.requireEnabled(owner); labModel.parse(model);
    const result = await this.adapter.preflight(model);
    if (result.available) this.preflights.set(`${owner}:${model}`, Date.now());
    return result;
  }
  private async selection(owner: string, selection: LabSelection) {
    const [cases, variants, judge] = await Promise.all([
      Promise.all(selection.caseIds.map(id => this.store.get(owner, "cases", id))),
      Promise.all(selection.variantIds.map(id => this.store.get(owner, "variants", id))),
      selection.judgeVariantId ? this.store.get(owner, "variants", selection.judgeVariantId) : null,
    ]);
    if (cases.some(c => c.payload.status !== "ready")) fail("LAB_CASE_DRAFT");
    if (new Set(variants.map(v => v.payload.track)).size !== 1) fail("LAB_TRACKS_MUST_MATCH");
    if (judge && variants.some(v => v.payload.model === judge.payload.model)) fail("LAB_QA_MUST_BE_INDEPENDENT");
    const runtime = await runtimeSnapshot();
    if ([...variants, ...(judge ? [judge] : [])].some(v => v.payload.runtimeHash !== runtime.hash)) fail("LAB_RUNTIME_CHANGED");
    return { cases, variants, judge };
  }
  async quote(owner: string, raw: unknown): Promise<LabQuote> {
    this.requireEnabled(owner);
    const selection = runSelection.parse(raw), snapshot = await this.selection(owner, selection);
    let estimate = 0, rounds = 0;
    // Visible estimate, NOT a promise. Exact conservative bound is reserved before each actual request.
    for (const c of snapshot.cases) for (const v of snapshot.variants) {
      let historyBytes = Buffer.byteLength(JSON.stringify(c.payload));
      for (const s of c.payload.steps) {
        historyBytes = Math.min(18000, historyBytes + Buffer.byteLength(s.user) + 1600);
        const input = Math.ceil((Buffer.byteLength(v.payload.instructions) + Buffer.byteLength(JSON.stringify(v.payload.tools)) + historyBytes) / 3);
        estimate += Math.ceil(2 * input * v.payload.tariff.inputPerMillion + 1000 * v.payload.tariff.outputPerMillion);
        rounds += 2;
        if (snapshot.judge) {
          estimate += Math.ceil((historyBytes + 5000) / 3 * snapshot.judge.payload.tariff.inputPerMillion +
            700 * snapshot.judge.payload.tariff.outputPerMillion); rounds++;
        }
      }
    }
    return { hash: hash({ selection, snapshot, estimate, cap: CAP }), selection,
      estimatedMicros: estimate, capMicros: CAP, fits: estimate <= CAP, rounds,
      notes: ["Оценка: примерно 2 раунда модели и 1000 output-токенов на ответ; это не счёт провайдера.",
        `Жёсткий потолок $5 на весь запуск; максимум ${MAX_ROUNDS} раундов на шаг. Бюджет может остановить набор раньше.`,
        "Распознавание и реальные действия не выполняются; читается закреплённый extraction.",
        "Без независимого судьи — только проверки кодом, не полная QA. Тарифы требуют отдельного подтверждения."] };
  }
  async start(owner: string, body: unknown) {
    this.requireEnabled(owner);
    if (!this.allowed()) fail("LAB_PAID_DISABLED");
    const input = startRun.parse(body);
    const quote = await this.quote(owner, input.selection);
    if (input.quoteHash !== quote.hash) fail("LAB_QUOTE_CHANGED");
    if (!quote.fits) fail("LAB_ESTIMATE_EXCEEDS_CAP");
    const snapshot = await this.selection(owner, input.selection);
    for (const v of [...snapshot.variants, ...(snapshot.judge ? [snapshot.judge] : [])]) {
      const confirmed = Date.parse(v.payload.tariff.confirmedAt);
      if (confirmed > Date.now() || Date.now() - confirmed > MAX_TARIFF_AGE) fail("LAB_TARIFF_CONFIRMATION_REQUIRED");
      if (Date.now() - (this.preflights.get(`${owner}:${v.payload.model}`) ?? 0) > 15 * 60_000) fail("LAB_PREFLIGHT_REQUIRED");
      if (providerOf(v.payload.model) === "google") fail("LAB_GOOGLE_TOOLS_COMPATIBILITY_UNVERIFIED");
    }
    const run = await this.store.createRun(owner, input.idempotencyKey, {
      selection: input.selection, snapshot, quote, explicitConsent: true, promptReviewed: true,
      sandboxOnly: true, productionChanged: false, evidenceHash: hash(snapshot),
    });
    // Duplicate idempotency keys may never silently substitute another selection.
    if (run.payload.evidenceHash !== hash(snapshot)) fail("LAB_IDEMPOTENCY_CONFLICT");
    void this.runner.execute(owner, run.id).catch(() => { /* state/charge survives; no automatic paid retry */ });
    return run;
  }
  async review(owner: string, id: string, raw: unknown) {
    const input = z.object({ verdict: z.enum(["accept", "reject", "dispute"]), variantHash: z.string().regex(/^[a-f0-9]{64}$/),
      note: z.string().trim().min(1).max(4000) }).strict().parse(raw);
    const details = await this.store.details(owner, id);
    if (["queued", "running", "stopping"].includes(details.run.status)) fail("LAB_RUN_NOT_FINISHED");
    const variant = details.run.payload.snapshot.variants.find((v: any) => v.hash === input.variantHash);
    if (!variant) fail("LAB_NOT_FOUND", 404);
    if (input.verdict === "accept") {
      const turns = details.turns.filter((t: any) => t.payload.variantId === variant.id);
      if (details.run.status !== "completed" || !details.run.payload.snapshot.judge || !turns.length ||
        turns.some((t: any) => t.payload.checks.some((c: any) => c.verdict === "fail")) ||
        turns.some((t: any) => !details.evaluations.some((e: any) => e.payload.turnId === t.id && e.payload.verdict === "pass")))
        fail("LAB_ACCEPTANCE_NOT_READY");
    }
    return this.store.child(owner, id, "reviews", { ...input, role: "owner", proposedForRelease: input.verdict === "accept",
      evidenceHash: details.run.payload.evidenceHash, productionChanged: false });
  }
  verify(owner: string) {
    this.requireEnabled(owner);
    const fixture = syntheticCases()[0], box = new Sandbox(fixture, []);
    const denied = box.call({ id: "deny", name: "dial", args: {} }, "Позвони");
    return { paidRequests: 0, llmComparison: false, checks: [
      { name: "Внешний вызов запрещён кодом", passed: denied.critical && denied.beforeHash === denied.afterHash },
      { name: "Профиль не изменился", passed: hash(box.state.profile) === hash(fixture.profile) },
      { name: "Ограничение запуска", passed: CAP === 5_000_000 },
    ], note: "Это бесплатная проверка изоляции, не ответы модели и не независимая QA." };
  }
  async tick() { if (this.enabledOwners.size) await this.runner.tick(); }
}
