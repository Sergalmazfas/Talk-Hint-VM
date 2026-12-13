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
         isCallConnected: @escaping () -> Bool = { false }, dtmfSend: DtmfSend? = nil) {
        self.callerName = callerName
        self.callSid = callSid
        self.isCallConnected = isCallConnected
        self.dtmfSend = dtmfSend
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

        let controls = controlsRow()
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
        present(InCallKeypadViewController(sendDigits: { [weak self] digits in
            self?.sendKeypadDigits(digits) ?? false
        }), animated: true)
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
        case let .error(message, fatal):
            statusLabel.text = message
            if fatal { stream.stop() }
        }
    }
}