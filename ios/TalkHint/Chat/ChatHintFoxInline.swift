import AVFoundation
import UIKit

/// HintFox voice over the open chat (no new screen). 014: the explicit tap IS the start —
/// iOS microphone permission → prepare → WS → ready → microphone. No spend dialog, no
/// budget/recovery read, no "active session" dialog: the server closes the owner's previous
/// session itself and admits new starts against the shared monthly threshold.
/// Independent from ChatAgataInlineVoice.
@MainActor
final class ChatHintFoxInlineVoice {
    var deps: ChatHintFoxDependencies
    private(set) var session: ChatHintFoxSession?
    private(set) var generation = 0
    private(set) var conversationId: String?
    private var observers: [NSObjectProtocol] = []

    var onStatus: ((String?) -> Void)?
    var onActive: ((Bool) -> Void)?
    var onPhase: ((ChatVoiceOrbView.Phase, Double) -> Void)?
    var onPartial: ((String, String, String) -> Void)?
    var onSaved: ((ChatHintFoxSavedLine, String?) -> Void)?
    /// Session over: captions not yet saved must be marked, history refreshed.
    var onEnded: ((ChatHintFoxError?) -> Void)?
    var onLatency: ((ChatVoiceLatencyReport) -> Void)?
    /// 024: background assistant case changed in the conversation of the running session.
    var onCaseUpdated: ((ChatHintFoxCaseUpdate) -> Void)?

    var isRunning: Bool { session != nil }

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

    /// 009: contract frozen for the current tap → session chain.
    /// Cleared on stop / end; a refreshed capability never changes it mid-flight.
    private(set) var contract: ChatHintFoxSessionContract?

    /// Explicit tap only. A tap while a session runs stops it. Never automatic, never retried.
    /// `contract` is the version verified from the capability by the caller; it is frozen
    /// here, before the first await, together with a NEW clientRequestId for this tap.
    func tap(conversationId: String, contract: ChatHintFoxSessionContract = .development,
             valid: @escaping () -> Bool) {
        if session != nil { stop(reason: "user"); return }
        guard valid() else { return }
        guard !deps.phoneBusy() else { onStatus?(ChatHintFoxText.get("audioBusy")); return }
        if let owner = ChatAudioOwnership.shared.owner, owner != .readAloud {
            onStatus?(ChatHintFoxText.get("audioBusy")); return
        }
        generation += 1
        let gen = generation
        let request = ChatHintFoxStartRequest(persona: .hintFox, conversationId: conversationId,
            language: ChatHintFoxContract.language(Bundle.main.preferredLocalizations.first ?? "en"),
            voiceLanguage: ChatHintFoxContract.voiceLanguage(selected: deps.conversationLanguage()),
            clientRequestId: UUID(), generation: gen, contract: contract)
        // Late prepare/ready of an older attempt: its generation is stale, so it can neither
        // open the microphone nor replace this session (ChatHintFoxSession.live).
        let voice = ChatHintFoxSession(request: request, deps: deps, isCurrent: { [weak self] in
            guard let self else { return false }
            return self.generation == gen && valid()
        })
        session = voice
        self.conversationId = conversationId
        self.contract = contract
        voice.onEvent = { [weak self, weak voice] event in
            guard let self, let voice else { return }
            self.handle(event, from: voice)
        }
        onActive?(true)
        // A small status line only; the chat stays visible, no modal.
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
        case .settled:
            // 014: late result of the best-effort server stop. Accounting only — never a
            // user-visible block, never a restart.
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
        case .caseUpdated(let update):
            // Only the current session's socket context names the conversation.
            guard update.conversationId == conversationId?.lowercased() else {
                deps.stageLog.record("case.skipped", "check=case.otherConversation")
                return
            }
            onCaseUpdated?(update)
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
    /// Local capture/playback/WS stop first (inside the session), network cleanup after.
    func stop(reason: String) {
        guard session != nil else {
            if contract != nil { generation += 1; contract = nil }
            return
        }
        generation += 1
        let voice = session
        session = nil
        conversationId = nil
        contract = nil
        voice?.stop(reason: reason)
        onActive?(false)
        onStatus?(ChatHintFoxText.get("ended"))
        onEnded?(nil)
    }

    /// 026: the owner explicitly updated the location while this voice runs.
    func refreshPhoneContext() {
        session?.refreshPhoneContext()
    }
}
