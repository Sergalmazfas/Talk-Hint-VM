import UIKit

/// Secretary is an autonomous follow-up queue. Creating a task is a distinct,
/// explicitly confirmed flow and never starts the owner's live Hint call leg.
final class SecretaryViewController: UITableViewController, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    private var tasks: [APIClient.SecretaryTask] = []
    private var didLoadOnce = false
    private var listLoadFailed = false
    private var openingTaskIDs = Set<String>()
    private let refresh = UIRefreshControl()
    private let notificationsButton = UIButton(type: .system)
    private let voiceButton = UIButton(type: .system)
    private let photoButton = UIButton(type: .system)
    private var pendingPhotoJPEG: Data?
    private var pendingPhotoText: String?
    private var pendingPhotoError: String?
    private var isUploadingPhoto = false

    private static let dateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        return formatter
    }()

    init() {
        super.init(style: .insetGrouped)
        title = NSLocalizedString("secretary.title", comment: "")
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        tableView.accessibilityIdentifier = "table-secretary-tasks"
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "secretary-task")
        refresh.addTarget(self, action: #selector(reloadTasks), for: .valueChanged)
        tableView.refreshControl = refresh

        installHeaderActions()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        refreshNotificationPrompt()
        reloadTasks()
        if let text = pendingPhotoText {
            pendingPhotoText = nil
            openPreparation(initialMessage: text)
        } else if let error = pendingPhotoError {
            pendingPhotoError = nil
            showPhotoRetryError(details: error)
        }
    }

    private func installHeaderActions() {
        configureActionButton(voiceButton, titleKey: "secretary.action.voice", image: "mic.fill")
        voiceButton.accessibilityIdentifier = "button-secretary-voice"
        voiceButton.addTarget(self, action: #selector(startVoicePreparation), for: .touchUpInside)
        configureActionButton(photoButton, titleKey: "secretary.action.photo", image: "camera.fill")
        photoButton.accessibilityIdentifier = "button-secretary-photo"
        photoButton.addTarget(self, action: #selector(choosePhotoSource), for: .touchUpInside)

        notificationsButton.setTitle(NSLocalizedString("secretary.notifications.enable", comment: ""), for: .normal)
        notificationsButton.titleLabel?.font = .preferredFont(forTextStyle: .subheadline)
        notificationsButton.contentHorizontalAlignment = .leading
        notificationsButton.addTarget(self, action: #selector(enableNotificationsTapped), for: .touchUpInside)
        notificationsButton.accessibilityIdentifier = "button-secretary-notifications"

        let content = UIStackView(arrangedSubviews: [notificationsButton])
        content.axis = .vertical
        content.spacing = 12
        content.translatesAutoresizingMaskIntoConstraints = false
        let header = UIView(frame: CGRect(x: 0, y: 0, width: tableView.bounds.width, height: 56))
        header.addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: header.leadingAnchor, constant: 18),
            content.trailingAnchor.constraint(equalTo: header.trailingAnchor, constant: -18),
            content.topAnchor.constraint(equalTo: header.topAnchor, constant: 12),
            content.bottomAnchor.constraint(equalTo: header.bottomAnchor, constant: -12),
        ])
        tableView.tableHeaderView = header
    }

    private func configureActionButton(_ button: UIButton, titleKey: String, image: String) {
        var config = UIButton.Configuration.filled()
        config.title = NSLocalizedString(titleKey, comment: "")
        config.image = UIImage(systemName: image)
        config.imagePadding = 8
        config.cornerStyle = .medium
        button.configuration = config
        button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
    }

    private func refreshNotificationPrompt() {
        SecretaryAlertManager.shared.authorizationStatus { [weak self] status in
            guard let self else { return }
            let systemPermitted = status == .authorized || status == .provisional || status == .ephemeral
            let enabled = systemPermitted && SecretaryAlertManager.shared.isOptedIn
            self.notificationsButton.isHidden = enabled
            self.notificationsButton.setTitle(
                status == .denied
                    ? NSLocalizedString("secretary.notifications.settings", comment: "")
                    : NSLocalizedString("secretary.notifications.enable", comment: ""),
                for: .normal)
        }
    }

    @objc private func enableNotificationsTapped() {
        SecretaryAlertManager.shared.requestFromSecretary { [weak self] granted in
            guard let self else { return }
            if granted {
                self.notificationsButton.isHidden = true
            } else {
                let alert = UIAlertController(
                    title: NSLocalizedString("secretary.notifications.title", comment: ""),
                    message: NSLocalizedString("secretary.notifications.denied", comment: ""),
                    preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
                alert.addAction(UIAlertAction(
                    title: NSLocalizedString("secretary.notifications.settings", comment: ""),
                    style: .default,
                    handler: { _ in
                        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
                        UIApplication.shared.open(url)
                    }))
                self.present(alert, animated: true)
            }
        }
    }

    @objc private func reloadTasks() {
        Task {
            do {
                let loaded = try await APIClient.shared.secretaryTasks()
                await MainActor.run {
                    self.tasks = loaded.sorted {
                        ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast)
                    }
                    self.didLoadOnce = true
                    self.listLoadFailed = false
                    self.refresh.endRefreshing()
                    self.tableView.reloadData()
                }
            } catch {
                await MainActor.run {
                    self.didLoadOnce = true
                    self.listLoadFailed = true
                    self.refresh.endRefreshing()
                    self.tableView.reloadData()
                    self.showError(error)
                }
            }
        }
    }

    @objc private func startVoicePreparation() {
        openPreparation(initialMessage: nil)
    }

    private func openPreparation(initialMessage: String?) {
        let prepare = PrepareViewController(mode: .secretary, initialMessage: initialMessage)
        prepare.onSecretaryTaskConfirmed = { [weak self] (instruction: String, token: String) in
            self?.navigationController?.pushViewController(
                SecretaryTaskReviewViewController(
                    phoneNumber: "", instruction: instruction, confirmationToken: token),
                animated: true)
        }
        navigationController?.pushViewController(prepare, animated: true)
    }

    @objc private func choosePhotoSource() {
        guard !isUploadingPhoto else { return }
        let alert = UIAlertController(title: NSLocalizedString("secretary.photo.source", comment: ""),
                                      message: nil, preferredStyle: .actionSheet)
        if UIImagePickerController.isSourceTypeAvailable(.camera) {
            alert.addAction(UIAlertAction(title: NSLocalizedString("secretary.photo.camera", comment: ""),
                                          style: .default) { [weak self] _ in
                self?.showImagePicker(source: .camera)
            })
        }
        alert.addAction(UIAlertAction(title: NSLocalizedString("secretary.photo.library", comment: ""),
                                      style: .default) { [weak self] _ in
            self?.showImagePicker(source: .photoLibrary)
        })
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
        if let popover = alert.popoverPresentationController {
            popover.barButtonItem = navigationItem.rightBarButtonItem
        }
        present(alert, animated: true)
    }

    private func showImagePicker(source: UIImagePickerController.SourceType) {
        guard UIImagePickerController.isSourceTypeAvailable(source) else {
            showErrorMessage(NSLocalizedString("secretary.photo.failed", comment: ""))
            return
        }
        let picker = UIImagePickerController()
        picker.sourceType = source
        picker.mediaTypes = ["public.image"]
        picker.delegate = self
        picker.allowsEditing = false
        present(picker, animated: true)
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
    }

    func imagePickerController(_ picker: UIImagePickerController,
                               didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        guard let image = info[.originalImage] as? UIImage else {
            picker.dismiss(animated: true) { [weak self] in
                self?.showErrorMessage(NSLocalizedString("secretary.photo.failed", comment: ""))
            }
            return
        }
        let longestSide = max(image.size.width, image.size.height)
        let scale = min(1, 1800 / max(longestSide, 1))
        let renderSize = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        let renderer = UIGraphicsImageRenderer(size: renderSize, format: format)
        let jpeg = renderer.image { _ in image.draw(in: CGRect(origin: .zero, size: renderSize)) }
            .jpegData(compressionQuality: 0.82)
        guard let jpeg else {
            picker.dismiss(animated: true) { [weak self] in
                self?.showErrorMessage(NSLocalizedString("secretary.photo.failed", comment: ""))
            }
            return
        }
        picker.dismiss(animated: true) { [weak self] in
            self?.prepareFromPhoto(jpeg)
        }
    }

    private func prepareFromPhoto(_ jpeg: Data) {
        guard !isUploadingPhoto else { return }
        pendingPhotoJPEG = jpeg
        uploadPendingPhoto()
    }

    private func uploadPendingPhoto() {
        guard !isUploadingPhoto, let jpeg = pendingPhotoJPEG else { return }
        isUploadingPhoto = true
        photoButton.isEnabled = false
        let activity = UIActivityIndicatorView(style: .large)
        activity.startAnimating()
        activity.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(activity)
        NSLayoutConstraint.activate([
            activity.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            activity.centerYAnchor.constraint(equalTo: view.centerYAnchor),
        ])
        Task { [weak self] in
            do {
                let text = try await APIClient.shared.prepareImage(image: jpeg, mimeType: "image/jpeg")
                await MainActor.run { [weak self] in
                    guard let self else {
                        activity.removeFromSuperview()
                        return
                    }
                    activity.removeFromSuperview()
                    self.isUploadingPhoto = false
                    self.photoButton.isEnabled = true
                    guard !text.isEmpty else {
                        self.handlePhotoUploadError(
                            details: NSLocalizedString("secretary.photo.empty", comment: ""))
                        return
                    }
                    self.pendingPhotoJPEG = nil
                    guard self.viewIfLoaded?.window != nil else {
                        self.pendingPhotoText = text
                        return
                    }
                    self.openPreparation(initialMessage: text)
                }
            } catch {
                await MainActor.run { [weak self] in
                    guard let self else {
                        activity.removeFromSuperview()
                        return
                    }
                    activity.removeFromSuperview()
                    self.isUploadingPhoto = false
                    self.photoButton.isEnabled = true
                    self.handlePhotoUploadError(details: error.localizedDescription)
                }
            }
        }
    }

    private func handlePhotoUploadError(details: String) {
        guard viewIfLoaded?.window != nil else {
            pendingPhotoError = details
            return
        }
        showPhotoRetryError(details: details)
    }

    private func showPhotoRetryError(details: String) {
        let message = String(format: NSLocalizedString("secretary.photo.retry_message", comment: ""), details)
        let alert = UIAlertController(
            title: NSLocalizedString("common.error", comment: ""),
            message: message,
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
        alert.addAction(UIAlertAction(
            title: NSLocalizedString("secretary.photo.retry", comment: ""),
            style: .default,
            handler: { [weak self] _ in self?.uploadPendingPhoto() }))
        present(alert, animated: true)
    }

    /// Called by an alert-push deep link after selecting the Secretary tab.
    /// The server list is the sole source of report content.
    func openTask(id: String) {
        if let detail = navigationController?.topViewController as? SecretaryTaskDetailViewController,
           detail.taskID == id { return }
        guard openingTaskIDs.insert(id).inserted else { return }
        if navigationController?.topViewController !== self {
            navigationController?.popToRootViewController(animated: false)
        }
        Task {
            do {
                let loaded = try await APIClient.shared.secretaryTasks()
                await MainActor.run {
                    self.openingTaskIDs.remove(id)
                    self.tasks = loaded
                    self.tableView.reloadData()
                    guard let task = loaded.first(where: { $0.id == id }) else {
                        self.showTaskNotFound()
                        return
                    }
                    self.navigationController?.pushViewController(
                        SecretaryTaskDetailViewController(task: task), animated: true)
                }
            } catch {
                await MainActor.run {
                    self.openingTaskIDs.remove(id)
                    self.showError(error)
                }
            }
        }
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        max(tasks.count, 1)
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "secretary-task", for: indexPath)
        var content = cell.defaultContentConfiguration()
        guard !tasks.isEmpty else {
            if listLoadFailed {
                content.text = NSLocalizedString("secretary.list.error.title", comment: "")
                content.secondaryText = NSLocalizedString("secretary.list.error.message", comment: "")
            } else {
                content.text = didLoadOnce
                    ? NSLocalizedString("secretary.empty.title", comment: "")
                    : NSLocalizedString("common.loading", comment: "")
                content.secondaryText = didLoadOnce ? NSLocalizedString("secretary.empty.message", comment: "") : nil
            }
            content.textProperties.color = .secondaryLabel
            cell.accessoryType = .none
            cell.selectionStyle = listLoadFailed ? .default : .none
            cell.accessibilityIdentifier = listLoadFailed ? "cell-secretary-list-error" : "cell-secretary-empty"
            cell.contentConfiguration = content
            return cell
        }

        let task = tasks[indexPath.row]
        content.text = task.instruction
        var details = [
            Self.statusTitle(task.status),
            task.phoneNumber,
            task.createdAt.map(Self.dateFormatter.string(from:)),
        ].compactMap { $0 }
        if task.isActiveLive {
            details.insert(NSLocalizedString("secretary.live.resume", comment: ""), at: 0)
        }
        content.secondaryText = details.joined(separator: " · ")
        content.secondaryTextProperties.color = .secondaryLabel
        content.secondaryTextProperties.numberOfLines = 2
        cell.accessoryType = .disclosureIndicator
        cell.selectionStyle = .default
        cell.accessibilityIdentifier = "cell-secretary-task-\(task.id)"
        cell.contentConfiguration = content
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        if tasks.isEmpty, listLoadFailed {
            reloadTasks()
            return
        }
        guard tasks.indices.contains(indexPath.row) else { return }
        let task = tasks[indexPath.row]
        if task.isActiveLive {
            SecretaryLiveCallCenter.shared.begin(task)
            let live = SecretaryLiveCallViewController(task: task)
            live.onCallEnded = { [weak self] in
                guard let self else { return }
                self.navigationController?.popViewController(animated: false)
                self.openTask(id: task.id)
            }
            navigationController?.pushViewController(live, animated: true)
        } else {
            navigationController?.pushViewController(
                SecretaryTaskDetailViewController(task: task), animated: true)
        }
    }

    private func showTaskNotFound() {
        let alert = UIAlertController(
            title: NSLocalizedString("common.error", comment: ""),
            message: NSLocalizedString("secretary.task.not_found", comment: ""),
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.ok", comment: ""), style: .default))
        present(alert, animated: true)
    }

    private func showError(_ error: Error) {
        showErrorMessage(error.localizedDescription)
    }

    private func showErrorMessage(_ message: String) {
        let alert = UIAlertController(title: NSLocalizedString("common.error", comment: ""),
                                      message: message,
                                      preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.ok", comment: ""), style: .default))
        present(alert, animated: true)
    }

    fileprivate static func statusTitle(_ status: String) -> String {
        switch status.lowercased().replacingOccurrences(of: "-", with: "_") {
        case "queued", "pending": return NSLocalizedString("secretary.status.queued", comment: "")
        case "starting", "ringing", "calling": return NSLocalizedString("secretary.status.calling", comment: "")
        case "connected", "finalizing", "in_progress":
            return NSLocalizedString("secretary.status.in_progress", comment: "")
        case "completed": return NSLocalizedString("secretary.status.completed", comment: "")
        case "needs_action", "requires_action", "action_required", "follow_up", "needs_follow_up":
            return NSLocalizedString("secretary.status.needs_action", comment: "")
        case "no_answer", "not_reached":
            return NSLocalizedString("secretary.status.no_answer", comment: "")
        case "busy": return NSLocalizedString("secretary.status.busy", comment: "")
        case "failed": return NSLocalizedString("secretary.status.failed", comment: "")
        case "cancelled", "canceled": return NSLocalizedString("secretary.status.cancelled", comment: "")
        case "unknown": return NSLocalizedString("secretary.status.unknown", comment: "")
        default: return status.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    fileprivate static func canCancel(_ status: String) -> Bool {
        ["queued", "pending"].contains(status.lowercased())
    }

    fileprivate static func canRetry(_ task: APIClient.SecretaryTask) -> Bool {
        let status = task.status.lowercased().replacingOccurrences(of: "-", with: "_")
        let outcome = (task.outcome ?? "").lowercased().replacingOccurrences(of: "-", with: "_")
        return ["failed", "no_answer", "busy"].contains(status) ||
            (status == "completed" && outcome == "needs_follow_up")
    }
}

private final class SecretaryTaskComposerViewController: UIViewController, UITextViewDelegate {
    private let instructionView = UITextView()
    private let continueButton = UIButton(type: .system)

    override func viewDidLoad() {
        super.viewDidLoad()
        title = NSLocalizedString("secretary.new_task", comment: "")
        view.backgroundColor = .systemBackground
        buildForm()
    }

    private func buildForm() {
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        let content = UIStackView()
        content.axis = .vertical
        content.spacing = 12
        content.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(content)
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 22),
            content.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
            content.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 20),
            content.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -20),
        ])

        let intro = UILabel()
        intro.text = NSLocalizedString("secretary.new_task.intro", comment: "")
        intro.numberOfLines = 0
        intro.font = .preferredFont(forTextStyle: .body)
        content.addArrangedSubview(intro)

        content.addArrangedSubview(sectionLabel("secretary.instruction.label"))
        instructionView.font = .preferredFont(forTextStyle: .body)
        instructionView.backgroundColor = .secondarySystemBackground
        instructionView.layer.cornerRadius = 12
        instructionView.textContainerInset = UIEdgeInsets(top: 12, left: 10, bottom: 12, right: 10)
        instructionView.delegate = self
        instructionView.text = NSLocalizedString("secretary.instruction.placeholder", comment: "")
        instructionView.textColor = .placeholderText
        instructionView.heightAnchor.constraint(greaterThanOrEqualToConstant: 140).isActive = true
        instructionView.accessibilityIdentifier = "field-secretary-instruction"
        content.addArrangedSubview(instructionView)

        continueButton.setTitle(NSLocalizedString("secretary.prepare_task", comment: ""), for: .normal)
        continueButton.setTitleColor(.white, for: .normal)
        continueButton.backgroundColor = Theme.purple
        continueButton.layer.cornerRadius = 22
        continueButton.heightAnchor.constraint(equalToConstant: 48).isActive = true
        continueButton.addTarget(self, action: #selector(continueTapped), for: .touchUpInside)
        continueButton.accessibilityIdentifier = "button-secretary-prepare"
        content.addArrangedSubview(continueButton)

        let note = UILabel()
        note.text = NSLocalizedString("secretary.confirmation.note", comment: "")
        note.font = .preferredFont(forTextStyle: .footnote)
        note.textColor = .secondaryLabel
        note.numberOfLines = 0
        content.addArrangedSubview(note)
    }

    private func sectionLabel(_ key: String) -> UILabel {
        let label = UILabel()
        label.text = NSLocalizedString(key, comment: "")
        label.font = .preferredFont(forTextStyle: .headline)
        return label
    }

    @objc private func continueTapped() {
        view.endEditing(true)
        let typedInstruction = instructionView.text ?? ""
        let instruction = typedInstruction == NSLocalizedString("secretary.instruction.placeholder", comment: "")
            ? "" : typedInstruction.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !instruction.isEmpty else {
            showError(NSLocalizedString("secretary.instruction.required", comment: ""))
            return
        }
        let prepare = PrepareViewController(mode: .secretary, initialMessage: instruction)
        prepare.onSecretaryTaskConfirmed = { [weak self] (confirmedInstruction: String, confirmationToken: String) in
            guard let self else { return }
            self.navigationController?.pushViewController(
                SecretaryTaskReviewViewController(
                    phoneNumber: "", instruction: confirmedInstruction, confirmationToken: confirmationToken),
                animated: true)
        }
        navigationController?.pushViewController(prepare, animated: true)
    }

    private func showError(_ message: String) {
        let alert = UIAlertController(title: NSLocalizedString("common.error", comment: ""),
                                      message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.ok", comment: ""), style: .default))
        present(alert, animated: true)
    }

    func textViewDidBeginEditing(_ textView: UITextView) {
        if textView.text == NSLocalizedString("secretary.instruction.placeholder", comment: "") {
            textView.text = ""
            textView.textColor = .label
        }
    }

    func textViewDidEndEditing(_ textView: UITextView) {
        if textView.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            textView.text = NSLocalizedString("secretary.instruction.placeholder", comment: "")
            textView.textColor = .placeholderText
        }
    }

}

final class SecretaryTaskReviewViewController: UIViewController {
    private let phoneNumber: String
    private let instruction: String
    private let displayInstruction: String?
    private let confirmationToken: String
    private let phoneField = UITextField()
    private let startButton = UIButton(type: .system)
    private let activity = UIActivityIndicatorView(style: .medium)
    private let summaryLabel = UILabel()
    private let setupButton = UIButton(type: .system)
    private let api: APIClient
    private var outgoingSetup: SecretaryOutgoingSetup?
    private var setupLoading = false
    private var setupFailed = false
    private var activeDraft: SessionStore.SecretaryCallDraft?

    init(phoneNumber: String, instruction: String, confirmationToken: String,
         api: APIClient = .shared, displayInstruction: String? = nil) {
        self.phoneNumber = phoneNumber
        self.instruction = instruction
        self.displayInstruction = displayInstruction
        self.confirmationToken = confirmationToken
        self.api = api
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = NSLocalizedString("secretary.review.title", comment: "")
        view.backgroundColor = .systemBackground
        buildReview()
        loadOutgoingSetup()
    }

    private func buildReview() {
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])

        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -28),
            stack.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -20),
        ])

        let intro = UILabel()
        intro.text = NSLocalizedString("secretary.review.intro", comment: "")
        intro.font = .preferredFont(forTextStyle: .body)
        intro.textColor = .secondaryLabel
        intro.numberOfLines = 0
        stack.addArrangedSubview(intro)
        stack.addArrangedSubview(sectionLabel("secretary.phone.label"))
        phoneField.borderStyle = .roundedRect
        phoneField.keyboardType = .phonePad
        phoneField.textContentType = .telephoneNumber
        phoneField.text = phoneNumber
        phoneField.placeholder = NSLocalizedString("secretary.phone.placeholder", comment: "")
        phoneField.accessibilityIdentifier = "field-secretary-review-phone"
        stack.addArrangedSubview(phoneField)
        stack.addArrangedSubview(sectionLabel("secretary.instruction.label"))

        let instructionCard = UILabel()
        instructionCard.text = displayInstruction ?? instruction
        instructionCard.font = .preferredFont(forTextStyle: .body)
        instructionCard.numberOfLines = 0
        instructionCard.backgroundColor = Theme.purpleBg
        instructionCard.layer.cornerRadius = 14
        instructionCard.layer.masksToBounds = true
        stack.addArrangedSubview(instructionCard)

        let summaryHeading = UILabel()
        summaryHeading.text = NSLocalizedString("secretary.review.configuration", comment: "")
        summaryHeading.font = .preferredFont(forTextStyle: .headline)
        stack.addArrangedSubview(summaryHeading)

        summaryLabel.font = .preferredFont(forTextStyle: .subheadline)
        summaryLabel.textColor = .secondaryLabel
        summaryLabel.numberOfLines = 0
        summaryLabel.backgroundColor = .secondarySystemBackground
        summaryLabel.layer.cornerRadius = 12
        summaryLabel.layer.masksToBounds = true
        summaryLabel.text = NSLocalizedString("common.loading", comment: "")
        summaryLabel.accessibilityIdentifier = "summary-secretary-configuration"
        stack.addArrangedSubview(summaryLabel)

        setupButton.setTitle(NSLocalizedString("secretary.review.configure", comment: ""), for: .normal)
        setupButton.contentHorizontalAlignment = .leading
        setupButton.accessibilityIdentifier = "button-secretary-review-setup"
        setupButton.addTarget(self, action: #selector(configureSetupTapped), for: .touchUpInside)
        stack.addArrangedSubview(setupButton)

        let noStart = UILabel()
        noStart.text = NSLocalizedString("secretary.review.no_start", comment: "")
        noStart.font = .preferredFont(forTextStyle: .footnote)
        noStart.textColor = .secondaryLabel
        noStart.numberOfLines = 0
        stack.addArrangedSubview(noStart)

        let buttonRow = UIStackView(arrangedSubviews: [startButton, activity])
        buttonRow.axis = .horizontal
        buttonRow.spacing = 12
        buttonRow.alignment = .center
        startButton.setTitle(NSLocalizedString("secretary.start_call", comment: ""), for: .normal)
        startButton.setTitleColor(.white, for: .normal)
        startButton.backgroundColor = Theme.green
        startButton.layer.cornerRadius = 22
        startButton.heightAnchor.constraint(equalToConstant: 48).isActive = true
        startButton.addTarget(self, action: #selector(startTapped), for: .touchUpInside)
        startButton.accessibilityIdentifier = "button-secretary-start"
        stack.addArrangedSubview(buttonRow)
        startButton.isEnabled = false
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        if isViewLoaded, !setupLoading, outgoingSetup == nil, activeDraft == nil {
            loadOutgoingSetup()
        }
    }

    private var selectedProvider: SecretaryVoiceProviderPreference {
        activeDraft?.voiceProvider ?? SessionStore.shared.secretaryVoiceProvider
    }

    private func loadOutgoingSetup() {
        guard !setupLoading, activeDraft == nil else { return }
        let provider = SessionStore.shared.secretaryVoiceProvider
        guard provider == .retell else {
            outgoingSetup = nil
            setupFailed = false
            updateConfigurationSummary()
            return
        }
        let savedNumberId = SessionStore.shared.secretaryOutgoingNumberId
        let requestOwner = SessionStore.shared.userId
        setupLoading = true
        startButton.isEnabled = false
        updateConfigurationSummary()
        Task { @MainActor in
            do {
                let context = try await api.secretaryPersonalityContext()
                guard SessionStore.shared.userId == requestOwner,
                      let numberId = savedNumberId ?? context.defaultOutgoing.flatMap({ $0.provider == "retell" ? $0.numberId : nil }) else {
                    throw SecretaryOutgoingSetupUnavailable()
                }
                guard let selectedLine = context.numbers.first(where: { $0.id == numberId }) else {
                    throw SecretaryOutgoingSetupUnavailable()
                }
                let result = try await api.secretaryOutgoingSetup(numberId: numberId)
                guard SessionStore.shared.userId == requestOwner,
                      SessionStore.shared.secretaryOutgoingNumberId == savedNumberId,
                      activeDraft == nil else {
                    throw SecretaryOutgoingSetupUnavailable()
                }
                guard result.protocolVersion == 1, result.provider == "retell",
                      result.numberId == numberId, !result.engine.isEmpty,
                      !result.reasoning.isEmpty, result.scope == selectedLine.type else {
                    throw SecretaryOutgoingSetupUnavailable()
                }
                outgoingSetup = result
                // Resolve only the signed-in account's server default; do not
                // replace an explicit local line or an already-created draft.
                if savedNumberId == nil {
                    SessionStore.shared.secretaryOutgoingNumberId = numberId
                }
                setupFailed = false
            } catch {
                outgoingSetup = nil
                setupFailed = true
            }
            setupLoading = false
            updateConfigurationSummary()
        }
    }

    private func updateConfigurationSummary() {
        let provider = selectedProvider
        let bundle = Bundle.main.bundleIdentifier ?? AppConfig.bundleId
        #if DEBUG
        let environmentKey = AppConfig.baseURL.host == URL(string: "https://talkhint.app")?.host
            ? "secretary.review.environment.debug_production"
            : "secretary.review.environment.dev"
        let environment = NSLocalizedString(environmentKey, comment: "")
        #else
        let environment = NSLocalizedString("secretary.review.environment.production", comment: "")
        #endif
        var lines = [
            String(format: NSLocalizedString("secretary.review.bundle", comment: ""), bundle),
            String(format: NSLocalizedString("secretary.review.environment", comment: ""), environment),
        ]
        if provider == .retell {
            if let outgoingSetup {
                let persona = outgoingSetup.assignment.map {
                    "\($0.snapshot.name) · \(String(format: NSLocalizedString("secretary.review.version", comment: ""), $0.version))"
                } ?? NSLocalizedString("secretary.review.no_persona", comment: "")
                lines.append(String(format: NSLocalizedString("secretary.review.line", comment: ""), outgoingSetup.fromNumber))
                lines.append(String(format: NSLocalizedString("secretary.review.persona", comment: ""), persona))
                lines.append(String(format: NSLocalizedString("secretary.review.model", comment: ""),
                                    outgoingSetup.engine, outgoingSetup.reasoning))
                startButton.isEnabled = true
                setupButton.isHidden = false
                setupButton.setTitle(NSLocalizedString("secretary.review.configure", comment: ""), for: .normal)
            } else {
                lines.append(NSLocalizedString(
                    setupLoading ? "secretary.review.setup_loading" :
                        (setupFailed ? "secretary.review.setup_unavailable" : "secretary.review.setup_unavailable"),
                    comment: ""))
                startButton.isEnabled = false
                setupButton.isHidden = false
                if setupFailed, SessionStore.shared.secretaryOutgoingNumberId != nil {
                    setupButton.setTitle(NSLocalizedString("secretary.review.retry_setup", comment: ""), for: .normal)
                } else {
                    setupButton.setTitle(NSLocalizedString("secretary.review.configure", comment: ""), for: .normal)
                }
            }
        } else {
            lines.append(NSLocalizedString("secretary.review.openai", comment: ""))
            startButton.isEnabled = true
            setupButton.isHidden = true
        }
        summaryLabel.text = lines.joined(separator: "\n")
        if activeDraft != nil {
            phoneField.isEnabled = false
            startButton.setTitle(NSLocalizedString("secretary.live.retry_safe", comment: ""), for: .normal)
        }
    }

    @objc private func configureSetupTapped() {
        guard !setupLoading else { return }
        if setupFailed, SessionStore.shared.secretaryOutgoingNumberId != nil {
            loadOutgoingSetup()
            return
        }
        outgoingSetup = nil
        navigationController?.pushViewController(SecretaryPersonalityViewController(api: api), animated: true)
    }

    private func sectionLabel(_ key: String) -> UILabel {
        let label = UILabel()
        label.text = NSLocalizedString(key, comment: "")
        label.font = .preferredFont(forTextStyle: .headline)
        return label
    }

    @objc private func startTapped() {
        view.endEditing(true)
        guard !confirmationToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            showError(NSLocalizedString("secretary.prepare.token_missing", comment: ""))
            return
        }
        guard let number = SecretaryPhoneNumber.normalized(phoneField.text ?? "") else {
            showError(NSLocalizedString("secretary.phone.invalid", comment: ""))
            return
        }
        if activeDraft == nil, selectedProvider == .retell, outgoingSetup == nil {
            showError(NSLocalizedString("secretary.review.setup_unavailable", comment: ""))
            return
        }
        startButton.isEnabled = false
        activity.startAnimating()
        Task {
            do {
                var draft: SessionStore.SecretaryCallDraft
                if let activeDraft {
                    draft = activeDraft
                } else {
                    let provider = SessionStore.shared.secretaryVoiceProvider
                    draft = SessionStore.SecretaryCallDraft(
                        instruction: instruction, confirmationToken: confirmationToken,
                        clientRequestId: UUID(), voiceProvider: provider,
                        phoneNumber: number, requestAttempted: true)
                    draft.ownerId = SessionStore.shared.userId
                    draft.environmentOrigin = AppConfig.baseURL.absoluteString
                    if provider == .retell {
                        draft.secretaryNumberId = outgoingSetup?.numberId
                        draft.secretaryBackendOrigin = AppConfig.baseURL.absoluteString
                    }
                    guard SessionStore.shared.savePendingSecretaryCall(draft) else {
                        throw APIError.decoding
                    }
                    activeDraft = draft
                }
                draft.requestAttempted = true
                guard SessionStore.shared.savePendingSecretaryCall(draft) else {
                    throw APIError.decoding
                }
                activeDraft = draft
                let task = try await api.createSecretaryTask(
                    phoneNumber: draft.phoneNumber ?? number, instruction: draft.instruction,
                    confirmationToken: draft.confirmationToken, voiceProvider: draft.voiceProvider,
                    live: true, clientRequestId: draft.clientRequestId,
                    translationLanguage: SessionStore.shared.secretaryTranslationLanguage,
                    secretaryNumberId: draft.secretaryNumberId,
                    secretaryBackendOrigin: draft.secretaryBackendOrigin)
                guard task.mode?.lowercased() == "live" else {
                    SessionStore.shared.clearPendingSecretaryCall()
                    activeDraft = nil
                    await MainActor.run {
                        self.activity.stopAnimating()
                        self.navigationController?.pushViewController(
                            SecretaryTaskDetailViewController(task: task), animated: true)
                    }
                    return
                }
                await MainActor.run {
                    self.activity.stopAnimating()
                    SessionStore.shared.clearPendingSecretaryCall()
                    // 038: open Katya's live screen immediately after «Call».
                    SecretaryLiveCallCenter.shared.begin(task)
                    let monitor = SecretaryLiveCallViewController(task: task)
                    monitor.onCallEnded = { [weak self] in
                        guard let self else { return }
                        self.navigationController?.popToRootViewController(animated: false)
                    }
                    self.navigationController?.pushViewController(monitor, animated: true)
                }
            } catch {
                await MainActor.run {
                    self.activity.stopAnimating()
                    self.startButton.isEnabled = self.activeDraft != nil || self.outgoingSetup != nil ||
                        SessionStore.shared.secretaryVoiceProvider == .openai
                    self.updateConfigurationSummary()
                    self.showError(error.localizedDescription)
                }
            }
        }
    }

    private func showError(_ message: String) {
        let alert = UIAlertController(title: NSLocalizedString("common.error", comment: ""),
                                      message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.ok", comment: ""), style: .default))
        present(alert, animated: true)
    }

}

private enum SecretaryPhoneNumber {
    /// Mirrors the backend's NANP E.164 check: +1 followed by ten digits, with
    /// a 2–9 first digit in the area code.
    static func normalized(_ value: String) -> String? {
        let number = value.filter { character in
            guard let ascii = character.asciiValue else { return false }
            return ascii == 43 || (48...57).contains(ascii)
        }
        guard number.range(of: #"^\+1[2-9]\d{9}$"#, options: .regularExpression) != nil else {
            return nil
        }
        return number
    }
}

final class SecretaryTaskDetailViewController: UIViewController {
    private var task: APIClient.SecretaryTask
    private var isRefreshingReport = false
    var taskID: String { task.id }
    private let cancelButton = UIButton(type: .system)
    private let retryButton = UIButton(type: .system)
    private let actionActivity = UIActivityIndicatorView(style: .medium)

    init(task: APIClient.SecretaryTask) {
        self.task = task
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = NSLocalizedString("secretary.report.title", comment: "")
        view.backgroundColor = .systemBackground
        updateNavigationButtons()
        render()
    }

    private func render() {
        view.subviews.forEach { $0.removeFromSuperview() }
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 22),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -28),
            stack.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -20),
        ])

        let verdict = UILabel()
        verdict.text = verdictTitle()
        verdict.font = .preferredFont(forTextStyle: .title2).withTraits(.traitBold)
        verdict.numberOfLines = 0
        verdict.accessibilityIdentifier = "label-secretary-verdict"
        stack.addArrangedSubview(verdict)

        let status = UILabel()
        status.text = SecretaryViewController.statusTitle(task.status)
        status.font = .preferredFont(forTextStyle: .subheadline)
        status.textColor = Theme.purple
        stack.addArrangedSubview(status)

        if let summary = nonEmpty(task.summary) {
            stack.addArrangedSubview(sectionLabel("secretary.report.summary"))
            stack.addArrangedSubview(bodyLabel(summary))
        }

        stack.addArrangedSubview(sectionLabel("secretary.instruction.label"))
        stack.addArrangedSubview(bodyLabel(task.instruction))
        stack.addArrangedSubview(sectionLabel("secretary.phone.label"))
        stack.addArrangedSubview(bodyLabel(task.phoneNumber))

        if !task.verifiedFacts.isEmpty {
            stack.addArrangedSubview(sectionLabel("secretary.report.facts"))
            stack.addArrangedSubview(bodyLabel(task.verifiedFacts.map { "• \($0)" }.joined(separator: "\n")))
        }
        if let nextStep = nonEmpty(task.nextStep) {
            stack.addArrangedSubview(sectionLabel("secretary.report.next_step"))
            stack.addArrangedSubview(bodyLabel(nextStep))
        }
        if let transcript = transcriptReportText() {
            stack.addArrangedSubview(sectionLabel("secretary.report.transcript"))
            let transcriptView = UITextView()
            transcriptView.text = transcript
            transcriptView.font = .preferredFont(forTextStyle: .callout)
            transcriptView.textColor = .secondaryLabel
            transcriptView.backgroundColor = .secondarySystemBackground
            transcriptView.layer.cornerRadius = 12
            transcriptView.isEditable = false
            transcriptView.isScrollEnabled = false
            transcriptView.textContainerInset = UIEdgeInsets(top: 12, left: 10, bottom: 12, right: 10)
            transcriptView.heightAnchor.constraint(greaterThanOrEqualToConstant: 120).isActive = true
            stack.addArrangedSubview(transcriptView)
        }

        let actionRow = UIStackView(arrangedSubviews: [cancelButton, retryButton, actionActivity])
        actionRow.axis = .vertical
        actionRow.spacing = 10
        cancelButton.isHidden = !SecretaryViewController.canCancel(task.status)
        // Secretary history is read-only for new calls: all new dialing now goes
        // through the manual live dialer rather than the legacy automatic retry.
        retryButton.isHidden = true
        styleActionButton(cancelButton, titleKey: "secretary.cancel")
        styleActionButton(retryButton, titleKey: "secretary.call_again")
        cancelButton.removeTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
        retryButton.removeTarget(self, action: #selector(retryTapped), for: .touchUpInside)
        cancelButton.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
        retryButton.addTarget(self, action: #selector(retryTapped), for: .touchUpInside)
        cancelButton.accessibilityIdentifier = "button-secretary-cancel"
        retryButton.accessibilityIdentifier = "button-secretary-retry"
        actionRow.isHidden = cancelButton.isHidden && retryButton.isHidden && !actionActivity.isAnimating
        stack.addArrangedSubview(actionRow)
    }

    private func verdictTitle() -> String {
        switch (task.outcome ?? "").lowercased().replacingOccurrences(of: "-", with: "_") {
        case "resolved", "issue_resolved", "solved":
            return NSLocalizedString("secretary.outcome.resolved", comment: "")
        case "needs_action", "requires_action", "action_required", "follow_up",
             "needs_follow_up", "callback_requested":
            return NSLocalizedString("secretary.outcome.needs_action", comment: "")
        case "no_answer", "not_reached", "unreachable":
            return NSLocalizedString("secretary.outcome.not_reached", comment: "")
        case "failed":
            return NSLocalizedString("secretary.outcome.failed", comment: "")
        case "unknown":
            return NSLocalizedString("secretary.outcome.unknown", comment: "")
        default:
            return nonEmpty(task.summary) ?? NSLocalizedString("secretary.outcome.pending", comment: "")
        }
    }

    private func sectionLabel(_ key: String) -> UILabel {
        let label = UILabel()
        label.text = NSLocalizedString(key, comment: "")
        label.font = .preferredFont(forTextStyle: .headline)
        return label
    }

    private func bodyLabel(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = .preferredFont(forTextStyle: .body)
        label.numberOfLines = 0
        return label
    }

    private func styleActionButton(_ button: UIButton, titleKey: String) {
        button.setTitle(NSLocalizedString(titleKey, comment: ""), for: .normal)
        button.setTitleColor(.white, for: .normal)
        button.backgroundColor = Theme.purple
        button.layer.cornerRadius = 20
        if !button.constraints.contains(where: { $0.firstAttribute == .height }) {
            button.heightAnchor.constraint(equalToConstant: 44).isActive = true
        }
    }

    private func nonEmpty(_ text: String?) -> String? {
        guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return text
    }

    private func transcriptReportText() -> String? {
        let turns = task.transcriptTurns.compactMap { turn -> String? in
            guard let text = nonEmpty(turn.text) else { return nil }
            let speakerKey = turn.role.lowercased() == "guest"
                ? "secretary.report.other_party" : "secretary.title"
            var lines = ["\(NSLocalizedString(speakerKey, comment: "")): \(text)"]
            return lines.joined(separator: "\n")
        }
        if !turns.isEmpty { return turns.joined(separator: "\n\n") }
        return nonEmpty(task.transcript)
    }

    private func updateNavigationButtons() {
        let refresh = UIBarButtonItem(
            barButtonSystemItem: .refresh, target: self, action: #selector(refreshTaskReport))
        refresh.isEnabled = !isRefreshingReport
        refresh.accessibilityLabel = NSLocalizedString("secretary.report.refresh", comment: "")
        let history = task.callId.map { _ in
            UIBarButtonItem(
                title: NSLocalizedString("secretary.transcript.history", comment: ""),
                style: .plain, target: self, action: #selector(openHistoryTranscript))
        }
        navigationItem.rightBarButtonItems = [refresh, history].compactMap { $0 }
    }

    @objc private func refreshTaskReport() {
        guard !isRefreshingReport else { return }
        isRefreshingReport = true
        updateNavigationButtons()
        Task {
            do {
                let latestTasks = try await APIClient.shared.secretaryTasks()
                await MainActor.run {
                    self.isRefreshingReport = false
                    guard let latest = latestTasks.first(where: { $0.id == self.task.id }) else {
                        self.updateNavigationButtons()
                        self.showError(APIError.decoding)
                        return
                    }
                    self.task = latest
                    self.updateNavigationButtons()
                    self.render()
                }
            } catch {
                await MainActor.run {
                    self.isRefreshingReport = false
                    self.updateNavigationButtons()
                    self.showError(error)
                }
            }
        }
    }

    @objc private func cancelTapped() {
        confirmAction(key: "secretary.cancel.confirm") { [weak self] in
            guard let self else { return }
            self.performTaskAction { try await APIClient.shared.cancelSecretaryTask(id: self.task.id) }
        }
    }

    @objc private func retryTapped() {
        confirmAction(key: "secretary.retry.confirm") { [weak self] in
            guard let self else { return }
            self.performTaskAction { try await APIClient.shared.retrySecretaryTask(id: self.task.id) }
        }
    }

    private func confirmAction(key: String, action: @escaping () -> Void) {
        let alert = UIAlertController(
            title: NSLocalizedString(key + ".title", comment: ""),
            message: NSLocalizedString(key + ".message", comment: ""),
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
        alert.addAction(UIAlertAction(
            title: NSLocalizedString(key + ".confirm", comment: ""), style: .default,
            handler: { _ in action() }))
        present(alert, animated: true)
    }

    private func performTaskAction(_ request: @escaping () async throws -> APIClient.SecretaryTask) {
        cancelButton.isEnabled = false
        retryButton.isEnabled = false
        actionActivity.startAnimating()
        Task {
            do {
                let updated = try await request()
                await MainActor.run {
                    self.task = updated
                    self.actionActivity.stopAnimating()
                    self.updateNavigationButtons()
                    self.render()
                }
            } catch {
                await MainActor.run {
                    self.actionActivity.stopAnimating()
                    self.cancelButton.isEnabled = true
                    self.retryButton.isEnabled = true
                    self.showError(error)
                }
            }
        }
    }

    @objc private func openHistoryTranscript() {
        guard let callId = task.callId,
              let tabs = tabBarController,
              let navigation = tabs.viewControllers?.first(where: { $0.tabBarItem.tag == 4 }) as? UINavigationController,
              let history = navigation.viewControllers.first as? CallHistoryViewController else { return }
        tabs.selectedViewController = navigation
        navigation.popToRootViewController(animated: false)
        history.openCallTranscript(identifier: callId)
    }

    private func showError(_ error: Error) {
        let alert = UIAlertController(title: NSLocalizedString("common.error", comment: ""),
                                      message: error.localizedDescription, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.ok", comment: ""), style: .default))
        present(alert, animated: true)
    }
}

private extension UIFont {
    func withTraits(_ traits: UIFontDescriptor.SymbolicTraits) -> UIFont {
        UIFont(descriptor: fontDescriptor.withSymbolicTraits(traits) ?? fontDescriptor, size: pointSize)
    }
}