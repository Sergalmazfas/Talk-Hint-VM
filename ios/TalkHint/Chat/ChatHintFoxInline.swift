import AVFoundation
import UIKit

/// HintFox voice over the open chat (no new screen). Tap → shared budget check →
/// explicit spend confirmation → one session. Independent from ChatAgataInlineVoice.
@MainActor
final class ChatHintFoxInlineVoice {
    var deps: ChatHintFoxDependencies
    private(set) var session: ChatHintFoxSession?
    private(set) var generation = 0
    private(set) var isChecking = false
    private(set) var conversationId: String?
    private var observers: [NSObjectProtocol] = []

    var onStatus: ((String?) -> Void)?
    var onActive: ((Bool) -> Void)?
    var onPhase: ((ChatVoiceOrbView.Phase, Double) -> Void)?
    /// Show the shared-budget confirmation. Only the explicit button calls `accept`.
    var onConsentRequest: ((ChatHintFoxBudget, _ maxSeconds: Int, _ accept: @escaping () -> Void) -> Void)?
    /// Own unfinished HintFox session found via budget (e.g. lost prepare response).
    var onPreviousSession: ((_ stop: @escaping () -> Void) -> Void)?
    var onPartial: ((String, String, String) -> Void)?
    var onSaved: ((ChatHintFoxSavedLine, String?) -> Void)?
    /// Session over: captions not yet saved must be marked, history refreshed.
    var onEnded: ((ChatHintFoxError?) -> Void)?
    var onLatency: ((ChatVoiceLatencyReport) -> Void)?

    var isRunning: Bool { session != nil || isChecking }

    init(deps: ChatHintFoxDependencies) {
        self.deps = deps
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification,
            object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.stop(reason: "background") }
        })
        observers.append(NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification,
            object: nil, queue: .main) { [weak self] note in
            let type = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)?.uintValue
            guard type == nil || type == AVAudioSession.InterruptionType.began.rawValue else { return }
            // 012: a stale "began" delivered on activation for an app that had been suspended
            // is not a real interruption (Apple: AVAudioSessionInterruptionWasSuspendedKey).
            if (note.userInfo?[AVAudioSessionInterruptionWasSuspendedKey] as? NSNumber)?.boolValue == true {
                ChatHintFoxStageLog.shared.record("interruption.ignored", "wasSuspended=true")
                return
            }
            Task { @MainActor in
                guard let self else { return }
                if self.isRunning { self.deps.stageLog.record("interruption.began") }
                self.stop(reason: "audio_interruption")
            }
        })
    }
    deinit { observers.forEach { NotificationCenter.default.removeObserver($0) } }

    /// 009: contract frozen for the current tap → budget → consent → session chain.
    /// Cleared on stop / end; a refreshed capability never changes it mid-flight.
    private(set) var contract: ChatHintFoxSessionContract?

    /// Explicit tap only. Second tap stops (or cancels the check). Never automatic.
    /// `contract` is the version verified from the capability by the caller; it is frozen
    /// here, before the first await, and every later step uses this snapshot.
    func tap(conversationId: String, contract: ChatHintFoxSessionContract = .development, maxSeconds: Int,
             valid: @escaping () -> Bool) {
        if session != nil || isChecking { stop(reason: "user"); return }
        guard valid() else { return }
        guard !deps.phoneBusy() else { onStatus?(ChatHintFoxText.get("audioBusy")); return }
        if let owner = ChatAudioOwnership.shared.owner, owner != .readAloud {
            onStatus?(ChatHintFoxText.get("audioBusy")); return
        }
        generation += 1
        let gen = generation
        isChecking = true
        self.conversationId = conversationId
        self.contract = contract
        onActive?(true)
        onStatus?(ChatHintFoxText.get("checkingBudget"))
        let http = deps.http
        Task { [weak self] in
            let result: Result<ChatHintFoxBudget, Error>
            do { result = .success(try await http.budget()) } catch { result = .failure(error) }
            guard let self, self.generation == gen, self.isChecking else { return }
            self.isChecking = false
            self.onActive?(false)
            guard valid() else { self.conversationId = nil; self.contract = nil; self.onStatus?(nil); return }
            switch result {
            case .failure:
                self.conversationId = nil
                self.contract = nil
                self.onStatus?(ChatHintFoxText.get("budgetUnavailable"))
            case .success(let budget):
                self.review(budget, gen: gen, conversationId: conversationId, contract: contract,
                            maxSeconds: maxSeconds, valid: valid)
            }
        }
    }

    private func review(_ budget: ChatHintFoxBudget, gen: Int, conversationId: String,
                        contract: ChatHintFoxSessionContract, maxSeconds: Int, valid: @escaping () -> Bool) {
        if let active = budget.activeSession {
            self.conversationId = nil
            if active.persona == .hintfox {
                onStatus?(ChatHintFoxText.get("previousMessage"))
                onPreviousSession? { [weak self] in self?.stopPrevious(active.sessionId) }
            } else {
                onStatus?(ChatHintFoxText.get("agataActive"))
            }
            return
        }
        if budget.blockedByUnknown { self.conversationId = nil; onStatus?(ChatHintFoxText.get("unknownSpend")); return }
        if budget.remainingMicroUsd <= 0 { self.conversationId = nil; onStatus?(ChatHintFoxText.get("budgetReached")); return }
        onStatus?(ChatHintFoxText.budgetSummary(budget))
        onConsentRequest?(budget, maxSeconds) { [weak self] in
            self?.accept(budget, gen: gen, conversationId: conversationId, contract: contract, valid: valid)
        }
    }

    /// The consent snapshot (persona, chat, budget revision, request id, contract) is taken
    /// here, synchronously, before the first await of the session. `contract` is the value
    /// frozen at tap time; a capability refreshed in between cannot swap versions (the
    /// caller's `valid()` refuses when the current capability no longer equals it).
    private func accept(_ budget: ChatHintFoxBudget, gen: Int, conversationId: String,
                        contract: ChatHintFoxSessionContract, valid: @escaping () -> Bool) {
        guard gen == generation, session == nil, !isChecking, self.contract == contract, valid() else { return }
        let consent = ChatHintFoxConsent(persona: .hintFox, conversationId: conversationId,
            budgetScope: budget.scope, budgetRevision: budget.revision,
            language: ChatHintFoxContract.language(Bundle.main.preferredLocalizations.first ?? "en"),
            clientRequestId: UUID(), generation: gen, contract: contract)
        let voice = ChatHintFoxSession(consent: consent, deps: deps, isCurrent: { [weak self] in
            guard let self else { return false }
            return self.generation == gen && valid()
        })
        session = voice
        self.conversationId = conversationId
        voice.onEvent = { [weak self, weak voice] event in
            guard let self, let voice else { return }
            self.handle(event, from: voice)
        }
        onActive?(true)
        onStatus?(ChatHintFoxText.get("connecting"))
        Task { await voice.start() }
    }

    private func handle(_ event: ChatHintFoxSessionEvent, from voice: ChatHintFoxSession) {
        switch event {
        case .latency(let report):
            // Also for already-ended sessions. Numbers and codes only, never speech or audio.
            onLatency?(report)
            let http = deps.http
            Task { try? await http.latency(report) }
            return
        case .settled(let state):
            // Late result of best-effort stop/reconcile: only an explanation, never a restart.
            if state == "unknown", session == nil { onStatus?(ChatHintFoxText.get("unknownSpend")) }
            return
        default: break
        }
        guard session === voice else { return }
        switch event {
        case .phase(let phase, let level):
            onPhase?(phase, level)
            let key = phase == .speaking ? "speaking" : phase == .thinking ? "thinking" : "listening"
            onStatus?(NSLocalizedString("chat.voiceMode." + key, comment: ""))
        case .partial(let segment, let role, let text):
            onPartial?(segment, role, text)
        case .saved(let line):
            onSaved?(line, voice.sessionId)
        case .ended(let error):
            session = nil
            conversationId = nil
            contract = nil
            onActive?(false)
            // 012: explanation + technical code, never an anonymous "could not connect".
            onStatus?(ChatHintFoxText.ended(error))
            onEnded?(error)
        case .latency, .settled: break
        }
    }

    /// Second tap, persona change, leaving the chat, background, interruption.
    /// Local capture/playback stop first (inside the session), network cleanup after.
    func stop(reason: String) {
        guard session != nil || isChecking else {
            // A pending consent alert belongs to the old snapshot: invalidate it too.
            if contract != nil { generation += 1; contract = nil }
            return
        }
        generation += 1
        let voice = session
        session = nil
        isChecking = false
        conversationId = nil
        contract = nil
        voice?.stop(reason: reason)
        onActive?(false)
        onStatus?(ChatHintFoxText.get("ended"))
        if voice != nil { onEnded?(nil) }
    }

    /// Explicit owner action for a session found through the budget. Stop + reconcile only.
    private func stopPrevious(_ sessionId: String) {
        let http = deps.http
        onStatus?(ChatHintFoxText.get("checkingBudget"))
        Task { [weak self] in
            var state = (try? await http.stop(sessionId))?.state
            if state != "ended" { state = (try? await http.reconcile(sessionId))?.state ?? state }
            guard let self, self.session == nil else { return }
            self.onStatus?(ChatHintFoxText.get(state == "ended" ? "previousStopped" : "previousUnknown"))
        }
    }
}
