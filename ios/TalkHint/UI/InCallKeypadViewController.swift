import UIKit

/// Key presses go to the already connected call, not the dialer/assistant.
/// The scrolling keypad and pinned close button also fit compact-height phones.
final class InCallKeypadViewController: UIViewController {
    private let sendDigits: (String) -> Bool
    private let digitsLabel = UILabel()
    private let errorLabel = UILabel()
    private var displayedDigits = ""
    /// 040: Translator «Продиктовать номер». Returns nil on success or the
    /// localized error to show; the keypad stays open either way.
    typealias SpeakDigits = (String) async -> String?
    private let speakDigits: SpeakDigits?
    private let tonesSwitch = UISwitch()
    private let speakButton = UIButton(type: .system)
    private let backspaceButton = UIButton(type: .system)
    /// Dictation mode: keys only fill the field (no DTMF) until «Speak Number».
    private(set) var isSpeakMode = false
    private(set) var speakBuffer = ""
    private(set) var isSpeaking = false
    static let maxSpeakDigits = 20

    init(sendDigits: @escaping (String) -> Bool, speakDigits: SpeakDigits? = nil) {
        self.sendDigits = sendDigits
        self.speakDigits = speakDigits
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .pageSheet
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        if let sheet = sheetPresentationController {
            sheet.detents = [.medium(), .large()]
            sheet.prefersGrabberVisible = true
        }
        let title = UILabel()
        title.text = NSLocalizedString("incall.keypad.title", comment: "")
        title.font = .preferredFont(forTextStyle: .headline)
        title.textAlignment = .center
        digitsLabel.font = .monospacedDigitSystemFont(ofSize: 24, weight: .medium)
        digitsLabel.textAlignment = .center
        digitsLabel.accessibilityIdentifier = "incall-keypad-digits"
        digitsLabel.heightAnchor.constraint(greaterThanOrEqualToConstant: 32).isActive = true
        errorLabel.font = .preferredFont(forTextStyle: .footnote)
        errorLabel.textColor = .systemRed
        errorLabel.numberOfLines = 0
        errorLabel.textAlignment = .center
        errorLabel.accessibilityIdentifier = "incall-keypad-error"
        errorLabel.isHidden = true
        var headerViews: [UIView] = [title, digitsLabel, errorLabel]
        if speakDigits != nil { headerViews.append(speakControls()) }
        let header = UIStackView(arrangedSubviews: headerViews)
        header.axis = .vertical
        header.spacing = 8
        header.translatesAutoresizingMaskIntoConstraints = false

        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        let keys = UIStackView()
        keys.axis = .vertical
        keys.spacing = 10
        keys.translatesAutoresizingMaskIntoConstraints = false
        for digits in ["123", "456", "789", "*0#"] {
            let row = UIStackView()
            row.axis = .horizontal
            row.distribution = .fillEqually
            row.spacing = 12
            for digit in digits {
                let button = UIButton(type: .system)
                button.setTitle(String(digit), for: .normal)
                button.titleLabel?.font = .systemFont(ofSize: 28, weight: .medium)
                button.backgroundColor = Theme.fill
                button.tintColor = Theme.ink
                button.layer.cornerRadius = 16
                button.heightAnchor.constraint(greaterThanOrEqualToConstant: 56).isActive = true
                button.accessibilityIdentifier = "incall-dtmf-\(digit)"
                button.addTarget(self, action: #selector(digitTapped(_:)), for: .touchUpInside)
                row.addArrangedSubview(button)
            }
            keys.addArrangedSubview(row)
        }
        scroll.addSubview(keys)
        let close = UIButton(type: .system)
        close.setTitle(NSLocalizedString("incall.keypad.close", comment: ""), for: .normal)
        close.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        close.accessibilityIdentifier = "incall-keypad-close"
        close.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        close.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
        close.translatesAutoresizingMaskIntoConstraints = false
        [header, scroll, close].forEach(view.addSubview)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: safe.topAnchor, constant: 24),
            header.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 24),
            header.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -24),
            scroll.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 12),
            scroll.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 24),
            scroll.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -24),
            scroll.bottomAnchor.constraint(equalTo: close.topAnchor, constant: -8),
            close.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 24),
            close.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -24),
            close.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -8),
            keys.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            keys.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            keys.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            keys.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            keys.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor)
        ])
    }

    private func speakControls() -> UIView {
        let tonesLabel = UILabel()
        tonesLabel.text = NSLocalizedString("translator.speak_digits.tones", comment: "")
        tonesLabel.font = .preferredFont(forTextStyle: .subheadline)
        tonesLabel.textColor = Theme.sub
        tonesSwitch.isOn = true
        tonesSwitch.accessibilityIdentifier = "incall-keypad-tones-switch"
        tonesSwitch.accessibilityLabel = tonesLabel.text
        tonesSwitch.addTarget(self, action: #selector(tonesChanged), for: .valueChanged)
        backspaceButton.setImage(UIImage(systemName: "delete.left"), for: .normal)
        backspaceButton.tintColor = Theme.ink
        backspaceButton.accessibilityIdentifier = "incall-keypad-backspace"
        backspaceButton.accessibilityLabel = NSLocalizedString("translator.speak_digits.delete", comment: "")
        backspaceButton.widthAnchor.constraint(equalToConstant: 44).isActive = true
        backspaceButton.heightAnchor.constraint(equalToConstant: 44).isActive = true
        backspaceButton.addTarget(self, action: #selector(backspaceTapped), for: .touchUpInside)
        let modeRow = UIStackView(arrangedSubviews: [tonesLabel, tonesSwitch, UIView(), backspaceButton])
        modeRow.axis = .horizontal
        modeRow.alignment = .center
        modeRow.spacing = 8

        speakButton.setTitle(" " + NSLocalizedString("translator.speak_digits", comment: ""), for: .normal)
        speakButton.setImage(UIImage(systemName: "speaker.wave.2.fill"), for: .normal)
        speakButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        speakButton.titleLabel?.adjustsFontForContentSizeCategory = true
        speakButton.backgroundColor = Theme.fill
        speakButton.tintColor = Theme.ink
        speakButton.layer.cornerRadius = 12
        speakButton.accessibilityIdentifier = "button-translator-speak-digits"
        speakButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        speakButton.addTarget(self, action: #selector(speakTapped), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [modeRow, speakButton])
        stack.axis = .vertical
        stack.spacing = 8
        refreshSpeakControls()
        return stack
    }

    /// Switches between DTMF tones (default) and dictation for «Speak Number».
    func setSpeakMode(_ on: Bool) {
        loadViewIfNeeded()
        guard speakDigits != nil, on != isSpeakMode, !isSpeaking else {
            tonesSwitch.setOn(!isSpeakMode, animated: false)
            return
        }
        isSpeakMode = on
        tonesSwitch.setOn(!on, animated: true)
        speakBuffer = ""
        displayedDigits = ""
        digitsLabel.text = nil
        errorLabel.isHidden = true
        refreshSpeakControls()
    }

    private func refreshSpeakControls() {
        backspaceButton.isHidden = !isSpeakMode
        backspaceButton.isEnabled = !speakBuffer.isEmpty && !isSpeaking
        // In tone mode the button first switches the keypad into dictation.
        speakButton.isEnabled = !isSpeaking && (!isSpeakMode || !speakBuffer.isEmpty)
        speakButton.alpha = speakButton.isEnabled ? 1 : 0.5
    }

    @objc private func tonesChanged() { setSpeakMode(!tonesSwitch.isOn) }

    @objc private func backspaceTapped() {
        guard isSpeakMode, !isSpeaking, !speakBuffer.isEmpty else { return }
        speakBuffer.removeLast()
        digitsLabel.text = speakBuffer
        refreshSpeakControls()
    }

    @objc private func speakTapped() {
        guard let speakDigits, !isSpeaking else { return }
        guard isSpeakMode else { setSpeakMode(true); return }
        guard !speakBuffer.isEmpty else { return }
        let digits = speakBuffer
        isSpeaking = true
        errorLabel.isHidden = true
        refreshSpeakControls()
        Task { @MainActor [weak self] in
            let error = await speakDigits(digits)
            guard let self else { return }
            self.isSpeaking = false
            if let error {
                self.showError(error)
            } else {
                self.speakBuffer = ""
                self.digitsLabel.text = nil
            }
            self.refreshSpeakControls()
        }
    }

    @objc private func digitTapped(_ sender: UIButton) {
        guard let digit = sender.title(for: .normal) else { return }
        if isSpeakMode {
            guard !isSpeaking, speakBuffer.count < Self.maxSpeakDigits else { return }
            errorLabel.isHidden = true
            speakBuffer += digit
            digitsLabel.text = speakBuffer
            refreshSpeakControls()
            return
        }
        guard sendDigits(digit) else {
            errorLabel.text = NSLocalizedString("incall.keypad.unavailable", comment: "")
            errorLabel.isHidden = false
            return
        }
        errorLabel.isHidden = true
        displayedDigits = String((displayedDigits + digit).suffix(24))
        digitsLabel.text = displayedDigits
    }

    /// Shows a late (asynchronous) send failure without closing the keypad.
    func showError(_ text: String) {
        loadViewIfNeeded()
        errorLabel.text = text
        errorLabel.isHidden = false
    }

    @objc private func closeTapped() { dismiss(animated: true) }
}
