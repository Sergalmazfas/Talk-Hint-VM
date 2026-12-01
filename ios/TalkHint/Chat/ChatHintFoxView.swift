import UIKit

/// 006: HintFox in the chat header — the fox picture (80 pt high, no circle, no background)
/// instead of the orb. Calm motion only: a blink (idle → blink for 120 ms every 3–6 s),
/// a sway of ±3° over 4 s and breathing 1.00–1.02. State pictures: waiting = idle,
/// thinking = thinking, speaking = talking, switched with a 200 ms cross-fade.
/// Reduce Motion: no sway, breathing, blink or cross-fade. Visual only.
@MainActor
final class ChatHintFoxView: UIView {
    enum State: Equatable {
        case idle, thinking, talking
        var imageName: String {
            switch self {
            case .idle: return "hintfoxIdle"
            case .thinking: return "hintfoxThinking"
            case .talking: return "hintfoxTalking"
            }
        }
        init(_ phase: ChatVoiceOrbView.Phase) {
            switch phase {
            case .thinking: self = .thinking
            case .speaking: self = .talking
            case .idle, .listening, .unavailable: self = .idle
            }
        }
    }
    static let height: CGFloat = 80
    static let blinkImageName = "hintfoxBlink"
    static let blinkDuration: TimeInterval = 0.12
    static let blinkInterval: ClosedRange<TimeInterval> = 3...6
    static let swayDegrees: CGFloat = 3
    static let swayDuration: CFTimeInterval = 4
    static let breathScale: CGFloat = 1.02
    static let breathDuration: CFTimeInterval = 4
    static let stateFadeDuration: TimeInterval = 0.2
    static let swayKey = "hintfox.sway"
    static let breathKey = "hintfox.breath"

    /// Sways (rotation); the image view inside breathes (scale) so the two never fight.
    let swayView = UIView()
    let imageView = UIImageView()
    private(set) var state: State = .idle
    private(set) var isBlinking = false
    private(set) var isAnimating = false
    private var blinkTimer: Timer?
    private var blinkEnd: Timer?

    /// Injection points for tests; production reads the system values.
    var reduceMotion: () -> Bool = { UIAccessibility.isReduceMotionEnabled } { didSet { refreshMotion() } }
    var appActive: () -> Bool = { UIApplication.shared.applicationState == .active } { didSet { refreshMotion() } }
    var nextBlinkInterval: () -> TimeInterval = { .random(in: ChatHintFoxView.blinkInterval) }

    var displayedImageName: String { isBlinking ? Self.blinkImageName : state.imageName }
    var blinkScheduled: Bool { blinkTimer != nil }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isUserInteractionEnabled = false
        accessibilityIdentifier = "chat-voice-header-hintfox"
        swayView.backgroundColor = .clear
        swayView.translatesAutoresizingMaskIntoConstraints = false
        addSubview(swayView)
        imageView.backgroundColor = .clear
        imageView.contentMode = .scaleAspectFit
        imageView.translatesAutoresizingMaskIntoConstraints = false
        imageView.image = Self.image(State.idle.imageName)
        swayView.addSubview(imageView)
        let size = imageView.image?.size ?? .zero
        let aspect = size.height > 0 ? size.width / size.height : 1
        NSLayoutConstraint.activate([
            swayView.topAnchor.constraint(equalTo: topAnchor),
            swayView.bottomAnchor.constraint(equalTo: bottomAnchor),
            swayView.leadingAnchor.constraint(equalTo: leadingAnchor),
            swayView.trailingAnchor.constraint(equalTo: trailingAnchor),
            imageView.topAnchor.constraint(equalTo: swayView.topAnchor),
            imageView.bottomAnchor.constraint(equalTo: swayView.bottomAnchor),
            imageView.leadingAnchor.constraint(equalTo: swayView.leadingAnchor),
            imageView.trailingAnchor.constraint(equalTo: swayView.trailingAnchor),
            heightAnchor.constraint(equalToConstant: Self.height),
            widthAnchor.constraint(equalToConstant: Self.height * aspect),
        ])
        let center = NotificationCenter.default
        for name in [UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification,
                     UIAccessibility.reduceMotionStatusDidChangeNotification] {
            center.addObserver(self, selector: #selector(refreshMotion), name: name, object: nil)
        }
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    static func image(_ name: String) -> UIImage? {
        UIImage(named: name, in: Bundle(for: ChatHintFoxView.self), compatibleWith: nil)
    }

    func setState(_ value: State) {
        guard value != state else { return }
        state = value
        endBlink(animated: false)
        showCurrentImage(animated: !reduceMotion())
        refreshMotion()
    }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        refreshMotion()
    }
    override var isHidden: Bool { didSet { refreshMotion() } }

    /// Starts the calm motion only when visible, the app is active and Reduce Motion is off.
    @objc func refreshMotion() {
        let allowed = window != nil && !isHidden && appActive() && !reduceMotion()
        if allowed { startMotion() } else { stopMotion() }
    }
    private func startMotion() {
        if !isAnimating {
            isAnimating = true
            let sway = CAKeyframeAnimation(keyPath: "transform.rotation.z")
            let angle = Self.swayDegrees * .pi / 180
            sway.values = [0, angle, 0, -angle, 0]
            sway.keyTimes = [0, 0.25, 0.5, 0.75, 1]
            sway.timingFunctions = Array(repeating: CAMediaTimingFunction(name: .easeInEaseOut), count: 4)
            sway.duration = Self.swayDuration
            sway.repeatCount = .infinity
            sway.isRemovedOnCompletion = false
            swayView.layer.add(sway, forKey: Self.swayKey)
            let breath = CABasicAnimation(keyPath: "transform.scale")
            breath.fromValue = 1.0
            breath.toValue = Self.breathScale
            breath.duration = Self.breathDuration / 2
            breath.autoreverses = true
            breath.repeatCount = .infinity
            breath.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            breath.isRemovedOnCompletion = false
            imageView.layer.add(breath, forKey: Self.breathKey)
        }
        if state == .idle { scheduleBlink() } else { cancelBlink() }
    }
    private func stopMotion() {
        isAnimating = false
        swayView.layer.removeAnimation(forKey: Self.swayKey)
        imageView.layer.removeAnimation(forKey: Self.breathKey)
        cancelBlink()
    }
    private func scheduleBlink() {
        guard blinkTimer == nil, !isBlinking else { return }
        let timer = Timer(timeInterval: nextBlinkInterval(), repeats: false) { [weak self] _ in
            MainActor.assumeIsolated { self?.blinkFired() }
        }
        RunLoop.main.add(timer, forMode: .common)
        blinkTimer = timer
    }
    private func cancelBlink() {
        blinkTimer?.invalidate()
        blinkTimer = nil
        endBlink(animated: false)
    }
    /// One blink: the blink picture for 120 ms, then back to idle and the next 3–6 s wait.
    func blinkFired() {
        blinkTimer = nil
        guard isAnimating, state == .idle else { return }
        isBlinking = true
        showCurrentImage(animated: false)
        let end = Timer(timeInterval: Self.blinkDuration, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.blinkEnd = nil
                self.endBlink(animated: false)
                if self.isAnimating, self.state == .idle { self.scheduleBlink() }
            }
        }
        RunLoop.main.add(end, forMode: .common)
        blinkEnd = end
    }
    private func endBlink(animated: Bool) {
        blinkEnd?.invalidate()
        blinkEnd = nil
        guard isBlinking else { return }
        isBlinking = false
        showCurrentImage(animated: animated)
    }
    private func showCurrentImage(animated: Bool) {
        let image = Self.image(displayedImageName)
        guard animated, window != nil else {
            imageView.image = image
            return
        }
        UIView.transition(with: imageView, duration: Self.stateFadeDuration,
                          options: [.transitionCrossDissolve, .beginFromCurrentState, .allowUserInteraction],
                          animations: { self.imageView.image = image })
    }
}
