import UIKit

/// Full-screen conversation surface for a connected Translator phone call.
/// Audio is carried exclusively by the active Twilio call; this screen only
/// observes its authenticated call feed and asks CallManager to control it.
final class TranslatorViewController: UIViewController {
    private let callerName: String
    private let stream = TranslatorPhoneFeedStream()
    private let statusLabel = UILabel()
    private let scrollView = UIScrollView()
    private let feedStack = UIStackView()
    private let muteButton = UIButton(type: .system)
    /// 037: shared audio-output picker with the current device caption.
    private let routeControl = CallAudioRouteControl(accessibilityIdentifier: "button-translator-audio-route")
    /// 037: the guest leg's last server status; "Listening" waits for `answered`.
    private(set) var guestStatus: String?
    private let keypadButton = UIButton(type: .system)
    /// 036: the call is bridged by the server, so DTMF goes through
    /// `POST /api/translator/dtmf` rather than `call.sendDigits`.
    typealias DtmfSend = (_ digits: String, _ callSid: String) async throws -> Void
    let callSid: String?
    private let isCallConnected: () -> Bool
    private let dtmfSend: DtmfSend?
    /// Serialises key presses so tones reach the guest in the tapped order.
    private var dtmfChain: Task<Void, Never>?
    /// 039: «Говорю сам» — `POST /api/translator/<callSid>/passthrough`.
    typealias PassthroughSend = (_ on: Bool, _ callSid: String) async throws -> Void
    private let passthroughSend: PassthroughSend?
    private let speakSelfButton = UIButton(type: .custom)
    private let speakSelfDot = UIView()
    /// True while the owner holds «Говорю сам» and live voice goes to the guest.
    private(set) var isSpeakingSelf = false
    /// Serialises on/off requests so `off` never overtakes its `on`.
    private var passthroughChain: Task<Void, Never>?
    /// Bumped on every press so a late `on` failure can't clear a newer press.
    private var speakSelfGeneration = 0
    /// 040: «Продиктовать номер» — `POST /api/translator/<callSid>/speak-digits`.
    typealias SpeakDigitsSend = (_ digits: String, _ callSid: String) async throws -> Void
    private let speakDigitsSend: SpeakDigitsSend?
    private var currentGuest: Card?
    private var currentOwner: Card?

    private final class Card {
        let view: UIView
        let original: UILabel
        let translation: UILabel
        init(view: UIView, original: UILabel, translation: UILabel) {
            self.view = view
            self.original = original
            self.translation = translation
        }
    }

    init(callerName: String, callSid: String? = nil,
         isCallConnected: @escaping () -> Bool = { false }, dtmfSend: DtmfSend? = nil,
         passthroughSend: PassthroughSend? = nil, speakDigitsSend: SpeakDigitsSend? = nil) {
        self.callerName = callerName
        self.callSid = callSid
        self.isCallConnected = isCallConnected
        self.dtmfSend = dtmfSend
        self.passthroughSend = passthroughSend
        self.speakDigitsSend = speakDigitsSend
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        buildUI()
        stream.delegate = self
        stream.connect()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        refreshMuteButton()
    }

    func teardown() {
        stream.stop()
        dtmfChain?.cancel()
        dtmfChain = nil
        if isSpeakingSelf {
            // Fire-and-forget: the screen is going away, the server must not
            // keep forwarding live voice until its 30 s auto-stop.
            setSpeakSelfActive(false)
            speakSelfGeneration += 1
            if let callSid, !callSid.isEmpty, let send = passthroughSend {
                let previous = passthroughChain
                Task { @MainActor in
                    await previous?.value
                    try? await send(false, callSid)
                }
            }
        }
        passthroughChain = nil
        if let presenter = presentingViewController {
            // Dismiss the whole call stack, including an open keypad sheet.
            presenter.dismiss(animated: true)
        } else {
            dismiss(animated: true)
        }
    }

    /// Keypad callback: `false` makes the keypad show `incall.keypad.unavailable`.
    /// A server refusal arrives later and is shown without touching the call.
    func sendKeypadDigits(_ digits: String) -> Bool {
        guard let callSid, !callSid.isEmpty, let dtmfSend, isCallConnected(),
              digits.count <= 16, HintDtmf.isValid(digits) else { return false }
        let previous = dtmfChain
        dtmfChain = Task { @MainActor [weak self] in
            await previous?.value
            guard !Task.isCancelled else { return }
            do {
                try await dtmfSend(digits, callSid)
            } catch {
                guard !Task.isCancelled else { return }
                self?.showDtmfError(error)
            }
        }
        return true
    }

    private func showDtmfError(_ error: Error) {
        print("[Translator] DTMF failed: \(error.localizedDescription)")
        let text = NSLocalizedString("incall.keypad.unavailable", comment: "")
        if let keypad = presentedViewController as? InCallKeypadViewController {
            keypad.showError(text)
        } else {
            statusLabel.text = text
        }
    }

    // MARK: - 040 «Продиктовать номер»

    /// 1–20 characters of `[0-9*#]` (the server contract).
    static func isValidSpokenDigits(_ digits: String) -> Bool {
        (1...InCallKeypadViewController.maxSpeakDigits).contains(digits.count) &&
            digits.allSatisfy { "0123456789*#".contains($0) }
    }

    /// Keypad «Speak Number»: nil on 2xx, otherwise the localized error text.
    /// Errors never close the keypad or the call.
    func speakDigits(_ digits: String) async -> String? {
        guard let callSid, !callSid.isEmpty, let speakDigitsSend, isCallConnected(),
              Self.isValidSpokenDigits(digits) else {
            return NSLocalizedString("incall.keypad.unavailable", comment: "")
        }
        do {
            try await speakDigitsSend(digits, callSid)
            return nil
        } catch {
            print("[Translator] speak-digits failed: \(error.localizedDescription)")
            return Self.speakDigitsErrorText(error)
        }
    }

    static func speakDigitsErrorText(_ error: Error) -> String {
        if case APIError.http(409, let code) = error, code == "clone_not_configured" {
            return NSLocalizedString("translator.speak_digits.no_clone", comment: "")
        }
        if case APIError.http(let status, let code) = error,
           status == 404 || (status == 409 && code == "guest_not_connected") {
            return NSLocalizedString("incall.keypad.unavailable", comment: "")
        }
        return NSLocalizedString("translator.speak_digits.error", comment: "")
    }

    // MARK: - 039 «Говорю сам»

    /// `.touchDown`: start live voice. Returns false when the call can't do it.
    @discardableResult
    func beginSpeakSelf() -> Bool {
        guard !isSpeakingSelf, let callSid, !callSid.isEmpty, let send = passthroughSend else { return false }
        speakSelfGeneration += 1
        let generation = speakSelfGeneration
        setSpeakSelfActive(true)
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        enqueuePassthrough { [weak self] in
            do {
                try await send(true, callSid)
            } catch {
                print("[Translator] passthrough on failed: \(error.localizedDescription)")
                guard let self, self.speakSelfGeneration == generation, self.isSpeakingSelf else { return }
                self.setSpeakSelfActive(false)
            }
        }
        return true
    }

    /// `.touchUpInside` / `.touchUpOutside` / `.touchCancel`: back to translation.
    func endSpeakSelf() {
        guard isSpeakingSelf else { return }
        speakSelfGeneration += 1
        setSpeakSelfActive(false)
        guard let callSid, !callSid.isEmpty, let send = passthroughSend else { return }
        enqueuePassthrough {
            do {
                try await send(false, callSid)
            } catch {
                print("[Translator] passthrough off failed: \(error.localizedDescription)")
            }
        }
    }

    private func enqueuePassthrough(_ work: @escaping @MainActor () async -> Void) {
        let previous = passthroughChain
        passthroughChain = Task { @MainActor in
            await previous?.value
            await work()
        }
    }

    private func setSpeakSelfActive(_ active: Bool) {
        isSpeakingSelf = active
        let key = active ? "translator.speak_self_active" : "translator.speak_self"
        speakSelfButton.setTitle(NSLocalizedString(key, comment: ""), for: .normal)
        speakSelfButton.accessibilityValue = active ? NSLocalizedString("translator.speak_self_active", comment: "") : nil
        speakSelfButton.backgroundColor = active ? .systemRed : Theme.fill
        speakSelfButton.tintColor = active ? .white : Theme.ink
        speakSelfButton.setTitleColor(active ? .white : Theme.ink, for: .normal)
        speakSelfButton.layer.borderWidth = active ? 0 : 1
        speakSelfDot.isHidden = !active
        speakSelfDot.layer.removeAllAnimations()
        if active {
            let pulse = CABasicAnimation(keyPath: "opacity")
            pulse.fromValue = 1
            pulse.toValue = 0.25
            pulse.duration = 0.6
            pulse.autoreverses = true
            pulse.repeatCount = .infinity
            speakSelfDot.layer.add(pulse, forKey: "pulse")
        }
    }

    private func speakSelfControl() -> UIView {
        speakSelfButton.accessibilityIdentifier = "button-translator-speak-self"
        speakSelfButton.setImage(UIImage(systemName: "mic.fill"), for: .normal)
        speakSelfButton.titleLabel?.font = .systemFont(ofSize: 16, weight: .semibold)
        speakSelfButton.layer.cornerRadius = 26
        speakSelfButton.layer.borderColor = Theme.line.cgColor
        speakSelfButton.imageEdgeInsets = UIEdgeInsets(top: 0, left: -6, bottom: 0, right: 6)
        speakSelfButton.translatesAutoresizingMaskIntoConstraints = false
        speakSelfButton.heightAnchor.constraint(equalToConstant: 52).isActive = true
        speakSelfButton.addTarget(self, action: #selector(speakSelfDown), for: .touchDown)
        speakSelfButton.addTarget(self, action: #selector(speakSelfUp),
                                  for: [.touchUpInside, .touchUpOutside, .touchCancel])
        speakSelfDot.backgroundColor = .white
        speakSelfDot.layer.cornerRadius = 5
        speakSelfDot.isUserInteractionEnabled = false
        speakSelfDot.translatesAutoresizingMaskIntoConstraints = false
        speakSelfDot.accessibilityIdentifier = "indicator-translator-speak-self-live"
        speakSelfButton.addSubview(speakSelfDot)
        NSLayoutConstraint.activate([
            speakSelfDot.widthAnchor.constraint(equalToConstant: 10),
            speakSelfDot.heightAnchor.constraint(equalToConstant: 10),
            speakSelfDot.centerYAnchor.constraint(equalTo: speakSelfButton.centerYAnchor),
            speakSelfDot.leadingAnchor.constraint(equalTo: speakSelfButton.leadingAnchor, constant: 20),
        ])
        setSpeakSelfActive(false)
        speakSelfButton.isEnabled = passthroughSend != nil && !(callSid ?? "").isEmpty
        speakSelfButton.alpha = speakSelfButton.isEnabled ? 1 : 0.5
        return speakSelfButton
    }

    @objc private func speakSelfDown() { beginSpeakSelf() }
    @objc private func speakSelfUp() { endSpeakSelf() }

    func refreshMuteButton() {
        let muted = CallManager.shared.isMuted
        muteButton.setImage(UIImage(systemName: muted ? "mic.slash.fill" : "mic.fill"), for: .normal)
        muteButton.tintColor = muted ? .systemRed : Theme.ink
    }

    private func buildUI() {
        let title = UILabel()
        title.text = NSLocalizedString("translator.title", comment: "")
        title.font = .systemFont(ofSize: 24, weight: .bold)
        title.textColor = Theme.ink
        title.textAlignment = .center

        statusLabel.text = NSLocalizedString("translator.status.connecting", comment: "")
        statusLabel.font = .systemFont(ofSize: 13)
        statusLabel.textColor = Theme.sub
        statusLabel.textAlignment = .center
        statusLabel.accessibilityIdentifier = "text-translator-status"

        let header = UIStackView(arrangedSubviews: [title, statusLabel])
        header.axis = .vertical
        header.spacing = 3
        header.translatesAutoresizingMaskIntoConstraints = false

        feedStack.axis = .vertical
        feedStack.spacing = 10
        feedStack.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(feedStack)
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.alwaysBounceVertical = true
        scrollView.accessibilityIdentifier = "scroll-translator-feed"

        // 039: «Говорю сам» pill sits right above the call controls, in thumb reach.
        let controls = UIStackView(arrangedSubviews: [speakSelfControl(), controlsRow()])
        controls.axis = .vertical
        controls.spacing = 12
        controls.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(header)
        view.addSubview(scrollView)
        view.addSubview(controls)
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: guide.topAnchor, constant: 12),
            header.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            header.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            scrollView.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 12),
            scrollView.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: controls.topAnchor, constant: -10),
            controls.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            controls.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            controls.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -8),
            feedStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: 8),
            feedStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -8),
            feedStack.leadingAnchor.constraint(equalTo: scrollView.frameLayoutGuide.leadingAnchor, constant: 16),
            feedStack.trailingAnchor.constraint(equalTo: scrollView.frameLayoutGuide.trailingAnchor, constant: -16),
        ])
    }

    private func controlsRow() -> UIView {
        configure(muteButton, image: "mic.fill", id: "button-translator-mute", diameter: 44)
        muteButton.addTarget(self, action: #selector(muteTapped), for: .touchUpInside)
        let end = UIButton(type: .system)
        configure(end, image: "phone.down.fill", id: "button-translator-end", diameter: 52)
        end.tintColor = .white
        end.backgroundColor = .systemRed
        end.layer.borderWidth = 0
        end.addTarget(self, action: #selector(endTapped), for: .touchUpInside)
        routeControl.presenter = self
        configure(keypadButton, image: "circle.grid.3x3.fill", id: "button-translator-keypad", diameter: 44)
        keypadButton.accessibilityLabel = NSLocalizedString("incall.keypad.title", comment: "")
        keypadButton.addTarget(self, action: #selector(keypadTapped), for: .touchUpInside)
        let row = UIStackView(arrangedSubviews: [
            control(muteButton, NSLocalizedString("incall.mute", comment: "")),
            control(keypadButton, NSLocalizedString("incall.keypad.title", comment: "")),
            control(end, NSLocalizedString("incall.end", comment: "")),
            routeControl,
        ])
        row.axis = .horizontal
        row.distribution = .fillEqually
        row.alignment = .bottom
        row.translatesAutoresizingMaskIntoConstraints = false
        return row
    }

    private func configure(_ button: UIButton, image: String, id: String, diameter: CGFloat) {
        button.setImage(UIImage(systemName: image), for: .normal)
        button.tintColor = Theme.ink
        button.backgroundColor = Theme.fill
        button.layer.cornerRadius = diameter / 2
        button.layer.borderWidth = 1
        button.layer.borderColor = Theme.line.cgColor
        button.accessibilityIdentifier = id
        button.widthAnchor.constraint(equalToConstant: diameter).isActive = true
        button.heightAnchor.constraint(equalToConstant: diameter).isActive = true
    }

    private func control(_ button: UIButton, _ text: String) -> UIView {
        let label = UILabel()
        label.text = text
        label.font = .systemFont(ofSize: 10)
        label.textColor = Theme.sub
        label.textAlignment = .center
        let stack = UIStackView(arrangedSubviews: [button, label])
        stack.axis = .vertical
        stack.spacing = 3
        stack.alignment = .center
        return stack
    }

    @objc private func muteTapped() { CallManager.shared.toggleMute() }
    @objc private func endTapped() { CallManager.shared.endCall() }
    @objc private func keypadTapped() {
        guard presentedViewController == nil else { return }
        let speak: InCallKeypadViewController.SpeakDigits? = speakDigitsSend == nil ? nil : { [weak self] digits in
            guard let self else { return NSLocalizedString("incall.keypad.unavailable", comment: "") }
            return await self.speakDigits(digits)
        }
        present(InCallKeypadViewController(sendDigits: { [weak self] digits in
            self?.sendKeypadDigits(digits) ?? false
        }, speakDigits: speak), animated: true)
    }

    /// Localized status line for a server `guest_status`; nil for unknown values.
    static func guestStatusText(_ status: String) -> String? {
        let key: String
        switch status {
        case "dialing": key = "translator.guest.dialing"
        case "ringing": key = "translator.guest.ringing"
        case "answered": key = "translator.guest.answered"
        case "no_answer": key = "translator.guest.no_answer"
        case "busy": key = "translator.guest.busy"
        case "ended": key = "translator.guest.ended"
        default: return nil
        }
        return NSLocalizedString(key, comment: "")
    }

    var statusText: String? { statusLabel.text }

    private func upsert(_ card: inout Card?, title: String, original: String, translation: String?, final: Bool, color: UIColor) {
        if card == nil {
            let container = UIView()
            container.backgroundColor = color.withAlphaComponent(0.12)
            container.layer.cornerRadius = 14
            let tag = UILabel()
            tag.text = title
            tag.font = .systemFont(ofSize: 11, weight: .semibold)
            tag.textColor = color
            let primary = UILabel()
            primary.font = .systemFont(ofSize: 16)
            primary.numberOfLines = 0
            let secondary = UILabel()
            secondary.font = .systemFont(ofSize: 14)
            secondary.textColor = Theme.sub
            secondary.numberOfLines = 0
            let labels = UIStackView(arrangedSubviews: [tag, primary, secondary])
            labels.axis = .vertical; labels.spacing = 3; labels.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(labels)
            NSLayoutConstraint.activate([
                labels.topAnchor.constraint(equalTo: container.topAnchor, constant: 10), labels.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -10),
                labels.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 12), labels.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -12),
            ])
            feedStack.addArrangedSubview(container)
            card = Card(view: container, original: primary, translation: secondary)
        }
        card?.original.text = original
        card?.translation.text = translation
        card?.translation.isHidden = translation?.isEmpty ?? true
        if final { card = nil }
        view.layoutIfNeeded()
        scrollView.setContentOffset(CGPoint(x: 0, y: max(0, scrollView.contentSize.height - scrollView.bounds.height)), animated: true)
    }
}

extension TranslatorViewController: TranslatorPhoneFeedStreamDelegate {
    func translatorPhoneFeedDidConnect(_ stream: TranslatorPhoneFeedStream) {
        // 037: an open socket is not a connected guest. Keep "Connecting…"
        // (or the last guest_status) until the server reports `answered`.
        if guestStatus == "answered" {
            statusLabel.text = NSLocalizedString("translator.status.listening", comment: "")
        }
    }
    func translatorPhoneFeed(_ stream: TranslatorPhoneFeedStream, didReceive event: TranslatorPhoneFeedEvent) {
        switch event {
        case let .transcript(leg, source, translation, final):
            if leg == "guest" {
                upsert(&currentGuest, title: NSLocalizedString("incall.card.caller", comment: ""), original: source, translation: translation, final: final, color: Theme.greenDark)
            } else {
                upsert(&currentOwner, title: NSLocalizedString("incall.card.you", comment: ""), original: source, translation: translation, final: final, color: Theme.purple)
            }
        case let .translationDelta(leg, text):
            if leg == "guest", let card = currentGuest { card.translation.text = (card.translation.text ?? "") + text; card.translation.isHidden = false }
            if leg != "guest", let card = currentOwner { card.translation.text = (card.translation.text ?? "") + text; card.translation.isHidden = false }
        case let .translation(leg, text, _):
            if leg == "guest", let card = currentGuest { card.translation.text = text; card.translation.isHidden = false }
            if leg != "guest", let card = currentOwner { card.translation.text = text; card.translation.isHidden = false }
        case let .turnCompleted(leg):
            if leg == "guest" { currentGuest = nil } else { currentOwner = nil }
        case let .guestStatus(status, _):
            guard let text = Self.guestStatusText(status) else { return }
            guestStatus = status
            statusLabel.text = text
        case let .passthroughState(on, _):
            // 039: the server's 30 s auto-stop (or any server-side off) ends
            // live voice; the UI must not stay "on air". No request is sent.
            if !on, isSpeakingSelf {
                speakSelfGeneration += 1
                setSpeakSelfActive(false)
            }
        case let .error(message, fatal):
            statusLabel.text = message
            if fatal { stream.stop() }
        }
    }
}