import UIKit

/// 038: global «Катя говорит · 02:14 · Банк · Открыть» strip. It is only the way
/// back to an active Katya call when her live screen is not on screen; it is
/// installed once on the root tab controller, so it is visible on every tab.
final class SecretaryLiveReturnBanner: UIControl {
    static let height: CGFloat = 64
    static let margin: CGFloat = 8

    let titleLabel = UILabel()
    let subtitleLabel = UILabel()
    let openButton = UIButton(type: .system)
    var onOpen: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        accessibilityIdentifier = "banner-secretary-live-return"
        backgroundColor = Theme.greenDark
        layer.cornerRadius = 18
        layer.cornerCurve = .continuous

        let icon = UIImageView(image: UIImage(systemName: "phone.fill"))
        icon.tintColor = .white
        icon.contentMode = .center
        icon.backgroundColor = UIColor.white.withAlphaComponent(0.2)
        icon.layer.cornerRadius = 18
        icon.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 36),
            icon.heightAnchor.constraint(equalToConstant: 36),
        ])

        titleLabel.font = .systemFont(ofSize: 15, weight: .bold)
        titleLabel.textColor = .white
        titleLabel.adjustsFontSizeToFitWidth = true
        titleLabel.minimumScaleFactor = 0.8
        titleLabel.accessibilityIdentifier = "text-secretary-live-return-title"
        subtitleLabel.font = .systemFont(ofSize: 13, weight: .medium)
        subtitleLabel.textColor = UIColor.white.withAlphaComponent(0.85)
        subtitleLabel.numberOfLines = 1
        subtitleLabel.lineBreakMode = .byTruncatingMiddle
        subtitleLabel.accessibilityIdentifier = "text-secretary-live-return-subtitle"
        let texts = UIStackView(arrangedSubviews: [titleLabel, subtitleLabel])
        texts.axis = .vertical
        texts.spacing = 1
        texts.isUserInteractionEnabled = false

        var config = UIButton.Configuration.filled()
        config.title = NSLocalizedString("secretary.live.banner.open", comment: "")
        config.baseBackgroundColor = .white
        config.baseForegroundColor = Theme.greenDark
        config.cornerStyle = .capsule
        config.contentInsets = NSDirectionalEdgeInsets(top: 7, leading: 14, bottom: 7, trailing: 14)
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
            var updated = attributes
            updated.font = .systemFont(ofSize: 15, weight: .bold)
            return updated
        }
        openButton.configuration = config
        openButton.accessibilityIdentifier = "button-secretary-live-return-open"
        openButton.setContentHuggingPriority(.required, for: .horizontal)
        openButton.setContentCompressionResistancePriority(.required, for: .horizontal)
        openButton.addTarget(self, action: #selector(openTapped), for: .touchUpInside)
        addTarget(self, action: #selector(openTapped), for: .touchUpInside)

        let row = UIStackView(arrangedSubviews: [icon, texts, openButton])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = 12
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
            row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -10),
            row.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
        isAccessibilityElement = false
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func render(phone: String, elapsed: String, awaitingReply: Bool) {
        titleLabel.text = String(format: NSLocalizedString("secretary.live.banner.title", comment: ""), elapsed)
        subtitleLabel.text = awaitingReply
            ? "\(phone) · \(NSLocalizedString("secretary.live.banner.awaiting", comment: ""))"
            : phone
    }

    @objc private func openTapped() { onOpen?() }
}

/// Installs the strip above every tab's content and keeps it in sync with
/// `SecretaryLiveCallCenter`. Content is pushed down via the safe area, so the
/// strip never covers a tab's own controls.
@MainActor
final class SecretaryLiveReturnBannerHost: NSObject {
    let banner = SecretaryLiveReturnBanner()
    private weak var container: UIViewController?
    private var clock: Timer?
    private let center: SecretaryLiveCallCenter

    init(container: UIViewController, center: SecretaryLiveCallCenter = .shared) {
        self.container = container
        self.center = center
        super.init()
        banner.translatesAutoresizingMaskIntoConstraints = false
        banner.isHidden = true
        container.view.addSubview(banner)
        let guide = container.view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            banner.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            banner.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            banner.bottomAnchor.constraint(equalTo: guide.topAnchor, constant: -SecretaryLiveReturnBanner.margin),
            banner.heightAnchor.constraint(equalToConstant: SecretaryLiveReturnBanner.height),
        ])
        banner.onOpen = { [weak self] in self?.openTapped() }
        NotificationCenter.default.addObserver(
            self, selector: #selector(centerChanged), name: SecretaryLiveCallCenter.didChange, object: center)
        refresh()
        #if !TALKHINT_NATIVE_VALIDATION
        NotificationCenter.default.addObserver(
            self, selector: #selector(appBecameActive),
            name: UIApplication.didBecomeActiveNotification, object: nil)
        appBecameActive()
        #endif
    }

    @objc private func appBecameActive() {
        guard SessionStore.shared.isLoggedIn else { return }
        let center = self.center
        Task { @MainActor in await center.refreshFromServer() }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        clock?.invalidate()
    }

    @objc private func centerChanged() { refresh() }

    func refresh() {
        guard let container else { return }
        let show = center.shouldShowReturnBanner
        banner.isHidden = !show
        let inset = show ? SecretaryLiveReturnBanner.height + SecretaryLiveReturnBanner.margin * 2 : 0
        if container.additionalSafeAreaInsets.top != inset {
            container.additionalSafeAreaInsets.top = inset
        }
        container.view.bringSubviewToFront(banner)
        if show, let task = center.task {
            banner.render(phone: task.phoneNumber, elapsed: center.elapsedText(),
                          awaitingReply: center.awaitingOwnerReply)
            if clock == nil {
                clock = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                    Task { @MainActor in self?.refresh() }
                }
            }
        } else {
            clock?.invalidate()
            clock = nil
        }
    }

    private func openTapped() {
        guard let task = center.task else { return }
        SecretaryLiveCallRouter.open(task)
    }
}
