import UIKit
import SwiftUI

/// Chat header voice orb: the existing ChatVoiceOrbView at 80 pt with the selected
/// voice's name under it. With HintFox selected (006) the orb is replaced by the fox
/// picture (ChatHintFoxView, 80 pt high, no circle or background); Agata keeps the orb. The orb itself shows the state (idle / listening / thinking /
/// speaking / unavailable); there is no separate pulse ring. Visual only: it never
/// starts audio or network work — the chat decides what a tap does.
@MainActor
final class ChatAgataHeaderControl: UIControl {
    static let orbSize: CGFloat = 80
    let caption = UILabel()
    let orbHost = UIHostingController(rootView: ChatVoiceOrbView(phase: .unavailable, screenActive: false))
    let foxView = ChatHintFoxView()
    private(set) var persona: ChatVoicePersona = .agata
    /// The selected voice is starting or connected.
    private(set) var isActive = false
    private var sessionPhase: ChatVoiceOrbView.Phase = .thinking
    private(set) var level: Double = 0

    /// 010: the server allows the selected voice. HintFox stays tappable (to explain why)
    /// and at full brightness even when this is false; it just shows the waiting picture.
    var voiceAvailable = true { didSet { if voiceAvailable != oldValue { render() } } }

    /// What the orb renders now.
    var displayedPhase: ChatVoiceOrbView.Phase {
        guard isEnabled, voiceAvailable else { return .unavailable }
        return isActive ? sessionPhase : .idle
    }
    var orbView: ChatVoiceOrbView { orbHost.rootView }

    override init(frame: CGRect) {
        super.init(frame: frame)
        accessibilityIdentifier = "chat-agata-header"
        isAccessibilityElement = true
        accessibilityTraits = .button
        let orb = orbHost.view!
        orb.backgroundColor = .clear
        orb.isUserInteractionEnabled = false
        orb.accessibilityIdentifier = "chat-voice-header-orb"
        orb.translatesAutoresizingMaskIntoConstraints = false
        addSubview(orb)
        foxView.translatesAutoresizingMaskIntoConstraints = false
        foxView.isHidden = true
        addSubview(foxView)
        caption.font = UIFontMetrics(forTextStyle: .caption1)
            .scaledFont(for: .systemFont(ofSize: 12, weight: .semibold), maximumPointSize: 15)
        caption.adjustsFontForContentSizeCategory = true
        caption.textColor = .label
        caption.textAlignment = .center
        caption.isUserInteractionEnabled = false
        caption.translatesAutoresizingMaskIntoConstraints = false
        addSubview(caption)
        NSLayoutConstraint.activate([
            orb.topAnchor.constraint(equalTo: topAnchor),
            orb.centerXAnchor.constraint(equalTo: centerXAnchor),
            orb.widthAnchor.constraint(equalToConstant: Self.orbSize),
            orb.heightAnchor.constraint(equalToConstant: Self.orbSize),
            caption.topAnchor.constraint(equalTo: orb.bottomAnchor, constant: 2),
            caption.centerXAnchor.constraint(equalTo: centerXAnchor),
            caption.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor),
            caption.bottomAnchor.constraint(equalTo: bottomAnchor),
            widthAnchor.constraint(greaterThanOrEqualToConstant: Self.orbSize),
            foxView.topAnchor.constraint(equalTo: topAnchor),
            foxView.centerXAnchor.constraint(equalTo: centerXAnchor),
            widthAnchor.constraint(greaterThanOrEqualTo: foxView.widthAnchor),
        ])
        for name in [UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(render), name: name, object: nil)
        }
        setPersona(.agata)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var isEnabled: Bool { didSet { render() } }
    override var isHighlighted: Bool {
        // 010: the fox is never translucent, not even while pressed.
        didSet { orbHost.view.alpha = isHighlighted ? 0.7 : 1 }
    }
    /// HintFox shows the fox picture; Agata shows the orb.
    var showsFox: Bool { persona == .hintFox }

    func setPersona(_ value: ChatVoicePersona) {
        persona = value
        caption.text = value.displayName
        accessibilityLabel = value.displayName
        render()
    }
    /// The voice turned on (orb starts in "thinking" while connecting) or off (back to idle).
    func setActive(_ on: Bool) {
        isActive = on
        sessionPhase = .thinking
        level = 0
        render()
    }
    /// Real phase and normalized audio level reported by the running session.
    func setVoiceState(_ phase: ChatVoiceOrbView.Phase, level: Double) {
        guard isActive else { return }
        let bounded = ChatVoiceOrbView.boundedLevel(level)
        guard phase != sessionPhase || abs(bounded - self.level) > 0.01 else { return }
        sessionPhase = phase
        self.level = bounded
        render()
    }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        render()
    }
    @objc private func render() {
        let fox = showsFox
        // 010: HintFox always at full brightness; only Agata's orb dims when unavailable.
        alpha = fox || isEnabled ? 1 : 0.45
        foxView.alpha = 1
        accessibilityValue = isActive ? NSLocalizedString("stop", tableName: "Agata", comment: "") : nil
        orbHost.view.isHidden = fox
        foxView.isHidden = !fox
        if fox { foxView.setState(ChatHintFoxView.State(displayedPhase)) }
        orbHost.rootView = ChatVoiceOrbView(phase: displayedPhase, level: level,
            tint: fox ? .hintFox : .agata,
            screenActive: !fox && window != nil && UIApplication.shared.applicationState == .active)
    }
}
