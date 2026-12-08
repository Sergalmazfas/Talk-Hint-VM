import UIKit
import QuickLook

/// 030: one file type known to the chat (result of Tables/Documents or an owner attachment).
/// The MIME type decides the extension; an untrusted file name can only pick from this allowlist,
/// so it can never select an HTML/script previewer.
enum ChatFileType: String, CaseIterable {
    case xlsx, xls, csv, pdf, docx, png, jpg, txt

    static let downloadableMimeTypes: Set<String> = Set(allCases.map(\.mimeType)).union(["application/octet-stream"])

    var mimeType: String {
        switch self {
        case .xlsx: return ChatTableAttachmentPolicy.xlsx
        case .xls: return "application/vnd.ms-excel"
        case .csv: return "text/csv"
        case .pdf: return "application/pdf"
        case .docx: return "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        case .png: return "image/png"
        case .jpg: return "image/jpeg"
        case .txt: return "text/plain"
        }
    }
    var label: String { rawValue.uppercased() }

    init?(mimeType: String) {
        let mime = mimeType.lowercased().split(separator: ";").first.map {
            $0.trimmingCharacters(in: .whitespaces) } ?? ""
        guard let match = Self.allCases.first(where: { $0.mimeType == mime }) else { return nil }
        self = match
    }
    init?(fileExtension: String) {
        let ext = fileExtension.lowercased()
        if ext == "jpeg" { self = .jpg; return }
        guard let match = Self(rawValue: ext) else { return nil }
        self = match
    }
    /// MIME first; the name's extension is only a hint for generic `application/octet-stream`.
    static func resolve(_ attachment: ChatAttachment) -> ChatFileType? {
        if let known = ChatFileType(mimeType: attachment.mimeType) { return known }
        return ChatFileType(fileExtension: (attachment.name as NSString).pathExtension)
    }
    static func label(for attachment: ChatAttachment?) -> String {
        attachment.flatMap(resolve)?.label ?? "FILE"
    }
}

/// Temporary on-disk copy for QuickLook / Share with the real, sanitised file name.
enum ChatFilePreviewFile {
    /// Base name without path separators, `..`, control characters or a misleading extension.
    static func sanitizedFilename(_ name: String, type: ChatFileType?) -> String {
        let leaf = name.replacingOccurrences(of: "\\", with: "/").split(separator: "/").last.map(String.init) ?? ""
        var base = (leaf as NSString).deletingPathExtension
        base = String(String.UnicodeScalarView(base.unicodeScalars.filter {
            !CharacterSet.controlCharacters.contains($0) && !CharacterSet.illegalCharacters.contains($0)
                && !":*?\"<>|".unicodeScalars.contains($0)
        }))
        while base.contains("..") { base = base.replacingOccurrences(of: "..", with: ".") }
        base = base.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: ".")))
        if base.count > 80 { base = String(base.prefix(80)).trimmingCharacters(in: .whitespaces) }
        if base.isEmpty { base = "file" }
        return base + "." + (type?.rawValue ?? "file")
    }

    /// Writes `data` into a fresh private subfolder of the temporary directory.
    static func write(_ data: Data, for attachment: ChatAttachment,
                      in root: URL = FileManager.default.temporaryDirectory) throws -> URL {
        let directory = root.appendingPathComponent("talkhint-file-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent(sanitizedFilename(attachment.name, type: ChatFileType.resolve(attachment)))
        try data.write(to: url, options: [.atomic, .completeFileProtection])
        return url
    }
    static func remove(_ url: URL) {
        let directory = url.deletingLastPathComponent()
        if directory.lastPathComponent.hasPrefix("talkhint-file-") {
            try? FileManager.default.removeItem(at: directory)
        } else {
            try? FileManager.default.removeItem(at: url)
        }
    }
}

/// Compact ChatGPT-style file card: icon, file name (1–2 lines) and a small type pill.
final class ChatFileCardView: UIControl {
    let attachmentId: String
    let nameLabel = UILabel()
    let typeLabel = ChatFileTypePill()

    init(attachmentId: String, attachment: ChatAttachment?) {
        self.attachmentId = attachmentId
        super.init(frame: .zero)
        let name = attachment.map(\.name).flatMap { $0.isEmpty ? nil : $0 }
            ?? NSLocalizedString("chat.attachment.label", comment: "")
        let type = ChatFileType.label(for: attachment)
        accessibilityIdentifier = "chat-file-card-\(attachmentId)"
        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityLabel = "\(name), \(type)"
        backgroundColor = .secondarySystemBackground
        layer.cornerRadius = 12
        layer.borderWidth = 1
        layer.borderColor = UIColor.separator.cgColor
        layer.cornerCurve = .continuous

        let icon = UIImageView(image: UIImage(systemName: Self.symbol(for: type)))
        icon.tintColor = UIColor(red: 0.34, green: 0.48, blue: 0.39, alpha: 1)
        icon.contentMode = .scaleAspectFit
        icon.preferredSymbolConfiguration = UIImage.SymbolConfiguration(textStyle: .title3)
        let iconBox = UIView()
        iconBox.backgroundColor = UIColor(red: 0.34, green: 0.48, blue: 0.39, alpha: 0.12)
        iconBox.layer.cornerRadius = 8
        iconBox.translatesAutoresizingMaskIntoConstraints = false
        icon.translatesAutoresizingMaskIntoConstraints = false
        iconBox.addSubview(icon)

        nameLabel.text = name
        nameLabel.font = .preferredFont(forTextStyle: .subheadline)
        nameLabel.adjustsFontForContentSizeCategory = true
        nameLabel.textColor = .label
        nameLabel.numberOfLines = 2
        nameLabel.lineBreakMode = .byTruncatingMiddle
        nameLabel.accessibilityIdentifier = "chat-file-card-name"
        typeLabel.text = type
        typeLabel.accessibilityIdentifier = "chat-file-card-type"

        let pillRow = UIStackView(arrangedSubviews: [typeLabel, UIView()])
        pillRow.axis = .horizontal
        let texts = UIStackView(arrangedSubviews: [nameLabel, pillRow])
        texts.axis = .vertical; texts.spacing = 4; texts.alignment = .fill
        let row = UIStackView(arrangedSubviews: [iconBox, texts])
        row.axis = .horizontal; row.spacing = 10; row.alignment = .center
        row.translatesAutoresizingMaskIntoConstraints = false
        row.isUserInteractionEnabled = false
        addSubview(row)
        NSLayoutConstraint.activate([
            iconBox.widthAnchor.constraint(equalToConstant: 36),
            iconBox.heightAnchor.constraint(equalToConstant: 36),
            icon.centerXAnchor.constraint(equalTo: iconBox.centerXAnchor),
            icon.centerYAnchor.constraint(equalTo: iconBox.centerYAnchor),
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
            row.topAnchor.constraint(equalTo: topAnchor, constant: 8),
            row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
            heightAnchor.constraint(greaterThanOrEqualToConstant: 56),
        ])
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override var isHighlighted: Bool {
        didSet { alpha = isHighlighted ? 0.6 : 1 }
    }
    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        layer.borderColor = UIColor.separator.resolvedColor(with: traitCollection).cgColor
    }
    private static func symbol(for type: String) -> String {
        switch type {
        case "XLSX", "XLS", "CSV": return "tablecells"
        case "PNG", "JPG": return "photo"
        case "PDF", "DOCX", "TXT": return "doc.text"
        default: return "doc"
        }
    }
}

/// Small rounded type badge (`XLSX`, `PDF`, …).
final class ChatFileTypePill: UILabel {
    override init(frame: CGRect) {
        super.init(frame: frame)
        font = UIFont.systemFont(ofSize: 11, weight: .semibold)
        textColor = .secondaryLabel
        backgroundColor = .tertiarySystemFill
        layer.cornerRadius = 5
        layer.masksToBounds = true
        textAlignment = .center
        setContentHuggingPriority(.required, for: .horizontal)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
    override var intrinsicContentSize: CGSize {
        let size = super.intrinsicContentSize
        return CGSize(width: size.width + 12, height: size.height + 4)
    }
}

/// Full-screen QuickLook with Close on the left and an explicit Share button on the top right.
/// Deletes its temporary file when dismissed.
final class ChatFilePreviewController: UIViewController, QLPreviewControllerDataSource {
    let fileURL: URL
    let preview = QLPreviewController()
    private(set) lazy var shareButton: UIBarButtonItem = {
        let item = UIBarButtonItem(image: UIImage(systemName: "square.and.arrow.up"), style: .plain,
                                   target: self, action: #selector(share))
        item.title = NSLocalizedString("chat.attachment.share", comment: "")
        item.accessibilityLabel = item.title
        item.accessibilityIdentifier = "chat-file-preview-share"
        return item
    }()
    /// Test seam: what the Share button presents.
    var presentActivity: ((UIActivityViewController) -> Void)?
    private(set) var lastActivityItems: [Any] = []
    private var cleaned = false

    init(fileURL: URL) {
        self.fileURL = fileURL
        super.init(nibName: nil, bundle: nil)
        title = fileURL.lastPathComponent
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    /// Wraps the preview in a full-screen navigation controller.
    func embeddedInNavigation() -> UINavigationController {
        let navigation = UINavigationController(rootViewController: self)
        navigation.modalPresentationStyle = .fullScreen
        return navigation
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        view.accessibilityIdentifier = "chat-file-preview"
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .close, target: self,
                                                           action: #selector(close))
        navigationItem.leftBarButtonItem?.accessibilityIdentifier = "chat-file-preview-close"
        navigationItem.rightBarButtonItem = shareButton
        let appearance = UINavigationBarAppearance()
        appearance.configureWithDefaultBackground()
        navigationItem.standardAppearance = appearance
        navigationItem.scrollEdgeAppearance = appearance
        preview.dataSource = self
        addChild(preview)
        preview.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(preview.view)
        NSLayoutConstraint.activate([
            preview.view.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            preview.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            preview.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            preview.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        preview.didMove(toParent: self)
    }

    func makeActivityController() -> UIActivityViewController {
        lastActivityItems = [fileURL]
        let activity = UIActivityViewController(activityItems: lastActivityItems, applicationActivities: nil)
        activity.popoverPresentationController?.barButtonItem = shareButton
        return activity
    }
    @objc func share() {
        let activity = makeActivityController()
        if let presentActivity { presentActivity(activity) } else { present(activity, animated: true) }
    }
    @objc private func close() { dismiss(animated: true) }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if navigationController?.isBeingDismissed == true || isBeingDismissed { cleanUp() }
    }
    func cleanUp() {
        guard !cleaned else { return }
        cleaned = true
        ChatFilePreviewFile.remove(fileURL)
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        fileURL as NSURL
    }
}
