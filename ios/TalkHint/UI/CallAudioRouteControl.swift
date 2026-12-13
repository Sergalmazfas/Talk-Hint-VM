import UIKit
import AVFoundation

/// 037: shared audio-output policy for call screens (InCall, Translator,
/// Secretary live monitor). Pure functions so the rules are testable without
/// a real audio route.
enum CallAudioRoutePolicy {
    /// Ports that mean "the user has headphones / a headset / a car connected".
    static let externalPorts: Set<AVAudioSession.Port> = [
        .headphones, .headsetMic, .bluetoothHFP, .bluetoothA2DP, .bluetoothLE, .usbAudio, .carAudio,
    ]

    static func isExternal(_ type: AVAudioSession.Port) -> Bool { externalPorts.contains(type) }

    /// True when any current output or available input is an external device.
    static func hasExternalDevice(outputs: [AVAudioSession.Port], inputs: [AVAudioSession.Port]) -> Bool {
        outputs.contains(where: isExternal) || inputs.contains(where: isExternal)
    }

    /// Start-of-call rule: a screen's speaker *default* never overrides
    /// connected headphones/Bluetooth. Only an explicit user choice of the
    /// speaker forces `.speaker` while such a device is connected.
    static func shouldForceSpeaker(defaultSpeaker: Bool, userChoseSpeaker: Bool,
                                   outputs: [AVAudioSession.Port], inputs: [AVAudioSession.Port]) -> Bool {
        if userChoseSpeaker { return true }
        guard defaultSpeaker else { return false }
        return !hasExternalDevice(outputs: outputs, inputs: inputs)
    }

    static func startOverride(defaultSpeaker: Bool, userChoseSpeaker: Bool,
                              session: AVAudioSession = .sharedInstance()) -> AVAudioSession.PortOverride {
        shouldForceSpeaker(defaultSpeaker: defaultSpeaker, userChoseSpeaker: userChoseSpeaker,
                           outputs: session.currentRoute.outputs.map(\.portType),
                           inputs: (session.availableInputs ?? []).map(\.portType)) ? .speaker : .none
    }

    /// Caption + SF Symbol for the active output port.
    static func describe(type: AVAudioSession.Port?, name: String?) -> (caption: String, icon: String) {
        guard let type else { return (NSLocalizedString("incall.route.audio", comment: ""), "speaker.wave.2") }
        let name = name ?? ""
        switch type {
        case .builtInSpeaker:
            return (NSLocalizedString("incall.route.speaker", comment: ""), "speaker.wave.2.fill")
        case .builtInReceiver:
            return (NSLocalizedString("incall.route.iphone", comment: ""), "iphone")
        case .headphones, .headsetMic:
            return (NSLocalizedString("incall.route.headphones", comment: ""), "headphones")
        case .bluetoothHFP, .bluetoothA2DP, .bluetoothLE, .usbAudio:
            return (name.isEmpty ? NSLocalizedString("incall.route.headphones", comment: "") : name, "headphones")
        case .carAudio:
            return (name, "car.fill")
        default:
            return (name.isEmpty ? NSLocalizedString("incall.route.audio", comment: "") : name, "speaker.wave.2")
        }
    }
}

/// Round audio-route button with a caption naming the current output. Tapping
/// opens the iPhone / Speaker / connected headphones / Bluetooth / USB / car
/// picker; the control follows `AVAudioSession.routeChangeNotification`.
final class CallAudioRouteControl: UIStackView {
    struct Port: Equatable {
        let type: AVAudioSession.Port
        let name: String
        let uid: String
    }

    struct Snapshot: Equatable {
        var outputs: [Port]
        var inputs: [Port]
    }

    enum Choice: Equatable {
        case receiver
        case speaker
        case external(Port)
    }

    struct Style {
        var diameter: CGFloat = 44
        var captionFont: UIFont = .systemFont(ofSize: 10)
        var captionColor: UIColor = Theme.sub
        var background: UIColor = Theme.fill
        var tint: UIColor = Theme.ink
        var activeBackground: UIColor = Theme.greenBg
        var activeTint: UIColor = Theme.greenDark
        var borderWidth: CGFloat = 1
        var spacing: CGFloat = 3
    }

    let button = UIButton(type: .system)
    let caption = UILabel()
    private let style: Style
    private var observer: NSObjectProtocol?

    /// Reads the live route; tests inject a fixture.
    var snapshotProvider: () -> Snapshot = CallAudioRouteControl.liveSnapshot
    /// Applies a choice; tests inject a recorder.
    var applyChoice: (Choice) throws -> Void = CallAudioRouteControl.applyToSession
    /// Optional gate (e.g. Secretary refuses while audio is interrupted).
    var canChangeRoute: () -> Bool = { true }
    var onRouteSelected: ((Choice) -> Void)?
    var onRouteFailure: ((Choice, Error) -> Void)?
    /// The view controller presenting the picker; falls back to the responder chain.
    weak var presenter: UIViewController?

    init(accessibilityIdentifier: String, style: Style = Style()) {
        self.style = style
        super.init(frame: .zero)
        axis = .vertical
        alignment = .center
        spacing = style.spacing

        button.backgroundColor = style.background
        button.tintColor = style.tint
        button.layer.cornerRadius = style.diameter / 2
        button.layer.borderWidth = style.borderWidth
        button.layer.borderColor = Theme.line.cgColor
        button.accessibilityIdentifier = accessibilityIdentifier
        button.widthAnchor.constraint(equalToConstant: style.diameter).isActive = true
        button.heightAnchor.constraint(equalToConstant: style.diameter).isActive = true
        button.addTarget(self, action: #selector(tapped), for: .touchUpInside)

        caption.font = style.captionFont
        caption.textColor = style.captionColor
        caption.textAlignment = .center
        caption.adjustsFontSizeToFitWidth = true
        caption.minimumScaleFactor = 0.7
        caption.accessibilityIdentifier = "\(accessibilityIdentifier)-caption"

        addArrangedSubview(button)
        addArrangedSubview(caption)

        observer = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil
        ) { [weak self] _ in
            DispatchQueue.main.async { self?.refresh() }
        }
        refresh()
    }

    required init(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    /// Re-reads the current route and updates icon, caption and accessibility.
    func refresh() {
        let output = snapshotProvider().outputs.first
        let route = CallAudioRoutePolicy.describe(type: output?.type, name: output?.name)
        button.setImage(UIImage(systemName: route.icon), for: .normal)
        caption.text = route.caption
        button.accessibilityLabel = route.caption
        let speaker = output?.type == .builtInSpeaker
        button.accessibilityValue = Self.accessibilityValue(for: output?.type)
        // Active speaker reads as "selected": highlighted surface + icon.
        button.backgroundColor = speaker ? style.activeBackground : style.background
        button.tintColor = speaker ? style.activeTint : style.tint
    }

    static func accessibilityValue(for type: AVAudioSession.Port?) -> String {
        switch type {
        case .builtInSpeaker?: return "speaker"
        case .builtInReceiver?: return "receiver"
        case let type? where CallAudioRoutePolicy.isExternal(type): return "external"
        default: return "unknown"
        }
    }

    /// Picker entries in display order: iPhone, Speaker, then every connected
    /// external device (headset inputs plus output-only ports such as A2DP).
    static func choices(for snapshot: Snapshot) -> [(choice: Choice, title: String, selected: Bool)] {
        let current = snapshot.outputs.first?.type
        var items: [(Choice, String, Bool)] = [
            (.receiver, NSLocalizedString("incall.route.iphone", comment: ""), current == .builtInReceiver),
            (.speaker, NSLocalizedString("incall.route.speaker", comment: ""), current == .builtInSpeaker),
        ]
        var seen = Set<String>()
        for port in snapshot.inputs + snapshot.outputs where CallAudioRoutePolicy.isExternal(port.type) {
            // A headset appears as both an input and an output; show one entry.
            let family: AVAudioSession.Port = port.type == .headphones ? .headsetMic : port.type
            let wired = family == .headsetMic
            let key = wired ? family.rawValue : "\(family.rawValue)|\(port.name)"
            guard seen.insert(key).inserted else { continue }
            let selected = snapshot.outputs.contains {
                wired ? ($0.type == .headphones || $0.type == .headsetMic)
                      : ($0.type == port.type && $0.name == port.name)
            }
            let title = port.name.isEmpty ? NSLocalizedString("incall.route.headphones", comment: "") : port.name
            items.append((.external(port), title, selected))
        }
        return items.map { (choice: $0.0, title: $0.1, selected: $0.2) }
    }

    func makeMenu() -> UIAlertController {
        let sheet = UIAlertController(title: NSLocalizedString("incall.route.title", comment: ""), message: nil,
                                      preferredStyle: .actionSheet)
        for item in Self.choices(for: snapshotProvider()) {
            let title = item.selected
                ? String(format: NSLocalizedString("incall.route.selected", comment: ""), item.title)
                : item.title
            let action = UIAlertAction(title: title, style: .default) { [weak self] _ in
                self?.select(item.choice)
            }
            action.accessibilityIdentifier = "action-route-\(item.title)"
            sheet.addAction(action)
        }
        sheet.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
        // Required for iPad — anchor the action sheet to the route button.
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = button
            popover.sourceRect = button.bounds
        }
        return sheet
    }

    func select(_ choice: Choice) {
        guard canChangeRoute() else { return }
        do {
            try applyChoice(choice)
            onRouteSelected?(choice)
        } catch {
            print("[AudioRoute] route change failed: \(error.localizedDescription)")
            onRouteFailure?(choice, error)
        }
        refresh()
    }

    @objc private func tapped() {
        guard canChangeRoute(), let host = presenter ?? hostViewController(),
              host.presentedViewController == nil else { return }
        host.present(makeMenu(), animated: true)
    }

    private func hostViewController() -> UIViewController? {
        var responder: UIResponder? = self
        while let next = responder?.next {
            if let controller = next as? UIViewController { return controller }
            responder = next
        }
        return nil
    }

    // MARK: - Live AVAudioSession

    static func liveSnapshot() -> Snapshot {
        let session = AVAudioSession.sharedInstance()
        return Snapshot(
            outputs: session.currentRoute.outputs.map { Port(type: $0.portType, name: $0.portName, uid: $0.uid) },
            inputs: (session.availableInputs ?? []).map { Port(type: $0.portType, name: $0.portName, uid: $0.uid) })
    }

    static func applyToSession(_ choice: Choice) throws {
        let session = AVAudioSession.sharedInstance()
        switch choice {
        case .speaker:
            try session.overrideOutputAudioPort(.speaker)
        case .receiver:
            try session.overrideOutputAudioPort(.none)
            if let builtIn = session.availableInputs?.first(where: { $0.portType == .builtInMic }) {
                try session.setPreferredInput(builtIn)
            }
        case let .external(port):
            // Clear any speaker override, then steer both directions at the
            // chosen device by making it the preferred input when it has one.
            try session.overrideOutputAudioPort(.none)
            if let input = session.availableInputs?.first(where: { $0.uid == port.uid })
                ?? session.availableInputs?.first(where: { $0.portType == port.type }) {
                try session.setPreferredInput(input)
            }
        }
    }
}
