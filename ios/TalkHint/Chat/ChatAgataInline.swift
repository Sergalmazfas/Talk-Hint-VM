import UIKit
import AVFoundation

/// Agata voice over the open chat (no separate screen). Owns one single-use
/// ChatAgataSession at a time; the chat keeps showing and receiving the turns.
@MainActor
final class ChatAgataInlineVoice {
    private let api: APIClient
    private var session: ChatAgataSession?
    private var operation: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []
    private var lastText: String?
    private(set) var conversationId: String?
    /// Localized status for the chat's status line; nil restores the chat default.
    var onStatus: ((String?) -> Void)?
    /// true while a session is starting or connected (the header orb is live).
    var onActive: ((Bool) -> Void)?
    /// Real session phase and audio level for the header orb.
    var onPhase: ((ChatVoiceOrbView.Phase, Double) -> Void)?
    /// A new Agata or owner line reached the conversation; refresh the chat.
    var onTranscript: (() -> Void)?
    /// Shared latency record (always null delay for Agata: no_render_hook).
    var onLatency: ((ChatVoiceLatencyReport) -> Void)?
    private var latencyProbe = ChatAgataLatencyProbe()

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
        operation?.cancel()
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }
    private func text(_ key: String) -> String {
        NSLocalizedString(key, tableName: "Agata", bundle: .main, comment: "")
    }

    /// Explicit tap only. Never retried automatically. 014: no recovery or spend check before
    /// the start — the server closes the owner's previous voice itself and applies the
    /// shared monthly admission. Each session creates its own new clientRequestId.
    func start(conversationId: String, validOwner: @escaping () -> Bool) {
        guard session == nil else { return }
        let voice = ChatAgataSession(api: api, conversationId: conversationId, validOwner: validOwner)
        session = voice
        self.conversationId = conversationId
        lastText = nil
        latencyProbe = ChatAgataLatencyProbe()
        voice.onState = { [weak self] phase, level in
            guard let self, self.session === voice else { return }
            self.onPhase?(phase, level)
            // Agata has no safe render hook: the shared record is sent with a null delay.
            if let report = self.latencyProbe.sample(phase: phase, level: level, now: ChatVoiceMonoClock.nowMs(),
                                                     sessionId: voice.sessionId) {
                self.onLatency?(report)
                let api = self.api
                Task { try? await api.postVoiceLatency(report) }
            }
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
        voice.onEnded = { [weak self] _ in
            guard let self, self.session === voice else { return }
            self.showEnd("ended")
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
            showEnd(ChatAgataFailure.messageKey(error), code: ChatAgataFailure.code(error))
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
    /// 014: a plain status line (no recovery dialog). A server refusal carries its code.
    private func showEnd(_ key: String, code: String? = nil) {
        reset()
        onStatus?(code.map { String(format: text("errorCode"), text(key), $0) } ?? text(key))
    }
}

/// Agata turn marker for the shared latency record. Speech end comes from the existing
/// microphone level the session already reports; there is NO render hook, so the delay,
/// first render and output latency are null (reason no_render_hook). Never uses
/// received RTC energy as "heard sound" and never touches WebRTC, routing or transport.
struct ChatAgataLatencyProbe {
    static let voicedLevel = 0.12
    static let maxReports = 50
    private var lastVoiced: Int64?
    private var previous: ChatVoiceOrbView.Phase = .listening
    private(set) var sent = 0

    mutating func sample(phase: ChatVoiceOrbView.Phase, level: Double, now: Int64,
                         sessionId: String?) -> ChatVoiceLatencyReport? {
        defer { previous = phase }
        if phase == .listening, level.isFinite, level >= Self.voicedLevel { lastVoiced = now }
        guard phase == .speaking, previous != .speaking, let end = lastVoiced,
              let sessionId, sent < Self.maxReports else { return nil }
        lastVoiced = nil
        sent += 1
        return .agataNoRenderHook(sessionId: sessionId, speechEndMonoMs: end)
    }
}

extension APIClient {
    /// Shared two-voice latency endpoint. Numbers and codes only.
    func postVoiceLatency(_ report: ChatVoiceLatencyReport) async throws {
        _ = try await request("/api/chat-v1/voice-sessions/latency", method: "POST", json: report.json,
                              authenticated: true)
    }
}
