import UIKit
import AVFoundation

/// Agata voice over the open chat (no separate screen). Owns one single-use
/// ChatAgataSession at a time; the chat keeps showing and receiving the turns.
@MainActor
final class ChatAgataInlineVoice {
    private let api: APIClient
    private var session: ChatAgataSession?
    private var operation: Task<Void, Never>?
    private var recovery: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []
    private var lastText: String?
    private(set) var conversationId: String?
    private(set) var isRecovering = false
    /// Localized status for the chat's status line; nil restores the chat default.
    var onStatus: ((String?) -> Void)?
    /// true while a session is starting or connected (the header orb is live).
    var onActive: ((Bool) -> Void)?
    /// Real session phase and audio level for the header orb.
    var onPhase: ((ChatVoiceOrbView.Phase, Double) -> Void)?
    /// A new Agata or owner line reached the conversation; refresh the chat.
    var onTranscript: (() -> Void)?
    /// The previous session's end is unconfirmed; offer the explicit check.
    var onRecoveryOffer: (() -> Void)?

    var isRunning: Bool { session != nil }

    init(api: APIClient) {
        self.api = api
        for name in [UIApplication.didEnterBackgroundNotification, AVAudioSession.interruptionNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.isRunning else { return }
                    self.showEnd("ended")
                }
            })
        }
    }
    deinit {
        operation?.cancel(); recovery?.cancel()
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }
    private func text(_ key: String) -> String {
        NSLocalizedString(key, tableName: "Agata", bundle: .main, comment: "")
    }

    /// Explicit tap only. Never retried automatically.
    func start(conversationId: String, validOwner: @escaping () -> Bool) {
        guard session == nil, !isRecovering else { return }
        let voice = ChatAgataSession(api: api, conversationId: conversationId, validOwner: validOwner)
        session = voice
        self.conversationId = conversationId
        lastText = nil
        voice.onState = { [weak self] phase, level in
            guard let self, self.session === voice else { return }
            self.onPhase?(phase, level)
            let key = phase == .speaking ? "speaking" : phase == .thinking ? "thinking" : "listening"
            self.onStatus?(NSLocalizedString("chat.voiceMode." + key, comment: ""))
        }
        voice.onText = { [weak self] line in
            guard let self, self.session === voice, line != self.lastText else { return }
            self.lastText = line
            self.onTranscript?()
        }
        voice.onError = { [weak self] in
            guard let self, self.session === voice else { return }
            self.showEnd("error")
        }
        voice.onEnded = { [weak self] budget in
            guard let self, self.session === voice else { return }
            self.showEnd(budget ? "budget" : "ended")
        }
        onActive?(true)
        onStatus?(text("connecting"))
        operation = Task { [weak self] in await self?.run(voice, validOwner: validOwner) }
    }
    private func run(_ voice: ChatAgataSession, validOwner: @escaping () -> Bool) async {
        guard !Task.isCancelled, session === voice else { return } // Turned off before it began.
        guard validOwner() else { showEnd("error"); return }
        guard !CallManager.shared.hasPhoneAudioSession else { showEnd("audioBusy"); return }
        let granted = await withCheckedContinuation { c in
            if #available(iOS 17.0, *) {
                AVAudioApplication.requestRecordPermission { c.resume(returning: $0) }
            } else {
                AVAudioSession.sharedInstance().requestRecordPermission { c.resume(returning: $0) }
            }
        }
        guard !Task.isCancelled, session === voice else { return }
        guard validOwner() else { stop(); return }
        guard granted else {
            reset()
            onStatus?(NSLocalizedString("chat.voiceMode.permissionDenied", comment: ""))
            return
        }
        do {
            let language = (Bundle.main.preferredLocalizations.first ?? "en").components(separatedBy: "-")[0]
            try await voice.start(language: language)
        } catch is CancellationError {
            // Turning the voice off is not a failed user utterance.
        } catch {
            voice.stop()
            guard !Task.isCancelled, session === voice else { return }
            showEnd(ChatAgataFailure.messageKey(error))
        }
    }
    /// Second tap, leaving the chat, or switching conversation: local audio stops at once.
    func stop() {
        guard session != nil else { return }
        reset()
        onStatus?(nil)
    }
    private func reset() {
        operation?.cancel(); operation = nil
        let voice = session
        session = nil; conversationId = nil; lastText = nil
        voice?.stop()
        onActive?(false)
    }
    private func showEnd(_ key: String) {
        reset()
        onStatus?(text(key))
        if key == "unreconciled" { onRecoveryOffer?() }
    }

    /// Explicit owner action. Never starts a session, asks for the microphone, or retries a paid call.
    func checkPrevious(validOwner: @escaping () -> Bool) {
        guard validOwner(), !isRecovering, session == nil else { return }
        isRecovering = true
        onStatus?(text("checkingPrevious"))
        recovery = Task { [weak self] in
            guard let self else { return }
            defer { self.isRecovering = false }
            do {
                let result = try await self.api.recoverChatAgata()
                guard !Task.isCancelled, validOwner() else { return }
                switch result.state {
                case .ready: self.onStatus?(self.text("recoveryReady"))
                case .blocked: self.onStatus?(self.text("unreconciled")); self.onRecoveryOffer?()
                case .reviewRequired: self.onStatus?(self.text("reviewRequired"))
                }
            } catch {
                guard !Task.isCancelled, validOwner() else { return }
                self.onStatus?(self.text("recoveryUnavailable"))
                self.onRecoveryOffer?()
            }
        }
    }
}
