import UIKit
import AVFoundation

/// Small Agata circle in the chat header with the "Agata" caption below it.
/// Tap toggles the voice; the circle pulses while the voice is on. Visual only.
@MainActor
final class ChatAgataHeaderControl: UIControl {
    static let circleSize: CGFloat = 30
    private let halo = UIView()
    private let circle = UIView()
    private let icon = UIImageView()
    let caption = UILabel()
    private(set) var isPulsing = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        accessibilityIdentifier = "chat-agata-header"
        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityLabel = "Agata"
        for v in [halo, circle] {
            v.isUserInteractionEnabled = false
            v.layer.cornerRadius = Self.circleSize / 2
            v.translatesAutoresizingMaskIntoConstraints = false
            addSubview(v)
        }
        halo.backgroundColor = UIColor(red: 0.23, green: 0.55, blue: 0.38, alpha: 1)
        halo.alpha = 0
        circle.backgroundColor = .black
        circle.layer.borderWidth = 1
        circle.layer.borderColor = UIColor.gray.cgColor
        icon.image = UIImage(systemName: "waveform",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold))
        icon.tintColor = .white
        icon.contentMode = .scaleAspectFit
        icon.translatesAutoresizingMaskIntoConstraints = false
        circle.addSubview(icon)
        caption.text = "Agata"
        caption.font = UIFontMetrics(forTextStyle: .caption2)
            .scaledFont(for: .systemFont(ofSize: 11, weight: .semibold), maximumPointSize: 14)
        caption.adjustsFontForContentSizeCategory = true
        caption.textColor = .label
        caption.textAlignment = .center
        caption.isUserInteractionEnabled = false
        caption.translatesAutoresizingMaskIntoConstraints = false
        addSubview(caption)
        NSLayoutConstraint.activate([
            circle.topAnchor.constraint(equalTo: topAnchor, constant: 2),
            circle.centerXAnchor.constraint(equalTo: centerXAnchor),
            circle.widthAnchor.constraint(equalToConstant: Self.circleSize),
            circle.heightAnchor.constraint(equalToConstant: Self.circleSize),
            halo.centerXAnchor.constraint(equalTo: circle.centerXAnchor),
            halo.centerYAnchor.constraint(equalTo: circle.centerYAnchor),
            halo.widthAnchor.constraint(equalTo: circle.widthAnchor),
            halo.heightAnchor.constraint(equalTo: circle.heightAnchor),
            icon.centerXAnchor.constraint(equalTo: circle.centerXAnchor),
            icon.centerYAnchor.constraint(equalTo: circle.centerYAnchor),
            caption.topAnchor.constraint(equalTo: circle.bottomAnchor, constant: 1),
            caption.centerXAnchor.constraint(equalTo: centerXAnchor),
            caption.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor),
            caption.bottomAnchor.constraint(equalTo: bottomAnchor),
            widthAnchor.constraint(greaterThanOrEqualToConstant: 44),
            heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])
        updateLook()
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var isEnabled: Bool { didSet { updateLook() } }
    override var isHighlighted: Bool { didSet { circle.alpha = isHighlighted ? 0.7 : 1 } }

    func setPulsing(_ on: Bool) {
        guard on != isPulsing else { return }
        isPulsing = on
        updateLook()
    }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { updateLook() } // Core Animation drops animations off-window.
    }
    private func updateLook() {
        circle.layer.borderColor = (isPulsing
            ? UIColor(red: 0.23, green: 0.55, blue: 0.38, alpha: 1) : UIColor.gray).cgColor
        circle.layer.borderWidth = isPulsing ? 2 : 1
        alpha = isEnabled ? 1 : 0.45
        accessibilityValue = isPulsing ? NSLocalizedString("stop", tableName: "Agata", comment: "") : nil
        circle.layer.removeAnimation(forKey: "pulse")
        halo.layer.removeAllAnimations()
        halo.alpha = 0
        guard isPulsing, !UIAccessibility.isReduceMotionEnabled else {
            halo.alpha = isPulsing ? 0.25 : 0
            return
        }
        let beat = CABasicAnimation(keyPath: "transform.scale")
        beat.fromValue = 1; beat.toValue = 1.1
        beat.duration = 0.7; beat.autoreverses = true; beat.repeatCount = .infinity
        beat.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        circle.layer.add(beat, forKey: "pulse")
        let ringScale = CABasicAnimation(keyPath: "transform.scale")
        ringScale.fromValue = 1; ringScale.toValue = 1.6
        let ringFade = CABasicAnimation(keyPath: "opacity")
        ringFade.fromValue = 0.45; ringFade.toValue = 0
        let ring = CAAnimationGroup()
        ring.animations = [ringScale, ringFade]
        ring.duration = 1.4; ring.repeatCount = .infinity
        halo.alpha = 1
        halo.layer.opacity = 0
        halo.layer.add(ring, forKey: "pulse")
    }
}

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
    /// true while a session is starting or connected (the circle pulses).
    var onActive: ((Bool) -> Void)?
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
        voice.onState = { [weak self] phase, _ in
            guard let self, self.session === voice else { return }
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
