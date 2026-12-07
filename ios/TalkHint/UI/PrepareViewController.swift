import UIKit
import AVFoundation

/// Exact, deliberately short confirmations only. Used solely while a Secretary
/// proposal is awaiting confirmation; never interpret ordinary task text as consent.
enum SecretaryAffirmativeRecognition {
    private static let accepted: Set<String> = [
        "yes", "yes please", "i confirm", "yes i confirm", "confirmed", "thats right", "correct", "ok", "okay",
        "да", "да подтверждаю", "подтверждаю", "верно", "все верно",
        "si", "si confirmo", "confirmo", "correcto", "de acuerdo",
        "иә", "иә растаймын", "растаймын", "дұрыс",
        "так", "так підтверджую", "підтверджую", "правильно", "вірно",
    ]

    static func isAffirmative(_ text: String) -> Bool {
        let folded = text
            .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            .lowercased()
            .replacingOccurrences(of: "'", with: "")
            .replacingOccurrences(of: "’", with: "")
        let separators = CharacterSet.whitespacesAndNewlines
            .union(.punctuationCharacters)
            .union(.symbols)
        let normalized = folded
            .components(separatedBy: separators)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        guard !normalized.isEmpty, normalized.split(separator: " ").count <= 3 else { return false }
        return accepted.contains(normalized)
    }
}

/// PREPARE stage — shared by live Hint goal preparation and Secretary task
/// preparation, ported from the web `/app` UI. The user explains the call/task
/// by voice or text; GPT-5.6 Sol (one
/// brain, honest errors, never a silent model substitution) asks at most a
/// couple of clarifying questions, proposes a compact call goal ("✓ Всё верно /
/// Изменить"), and after explicit confirmation delivers the first English
/// phrase with its translation.
///
/// Transport mirrors the web client exactly:
/// - voice → `POST /api/prepare/stt` (gpt-4o-transcribe, tap-to-record)
/// - dialog → the `/ui` WebSocket: `prepare_message` / `prepare_reply` /
///   `prepare_confirm_goal` / `prepare_opening` / `prepare_error`
/// - Hint confirmation activates the live goal and opening phrase.
/// - Secretary confirmation uses the Secretary conversation mode, treats the
///   empty `prepare_opening` as an acknowledgement, and never sets callGoal.
final class PrepareViewController: UIViewController {

    /// Hint confirmation callback; retains the existing goal-only contract.
    var onGoalConfirmed: ((String) -> Void)?
    /// Secretary callback after both the confirmed instruction and signed
    /// confirmation token arrive.
    var onSecretaryTaskConfirmed: ((String, String) -> Void)?

    private let mode: CallHintStream.PrepareMode
    private var initialMessage: String?
    private var acknowledgedGoal: String?
    /// 025: E.164 number the owner chose on the call screen (Hint only); nil = not chosen.
    let targetPhone: String?
    /// 025: saved plan to show first (opened from a HintFox chat card). Navigation only.
    let focusPlan: PrepareHintPlanRef?
    /// 025: clientMessageIds whose opening was already applied (a replay is not shown twice).
    private var appliedOpeningIds: Set<String> = []

    /// `stream` / `loadPlans` are injectable for offline XCTest fixtures only.
    init(mode: CallHintStream.PrepareMode = .hint, initialMessage: String? = nil,
         targetPhone: String? = nil, focusPlan: PrepareHintPlanRef? = nil,
         stream: CallHintStream = CallHintStream(),
         loadPlans: (() async throws -> PreparedHintPlansResponse)? = nil) {
        self.mode = mode
        self.stream = stream
        let initial = initialMessage?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.initialMessage = (initial?.isEmpty == false) ? initial : nil
        self.targetPhone = mode == .hint ? PrepareHintPlanRef.e164(targetPhone) : nil
        self.focusPlan = mode == .hint ? focusPlan : nil
        super.init(nibName: nil, bundle: nil)
        if let loadPlans { savedPlansView.loadPlans = loadPlans }
        // 025: the owner may pick a saved plan for the next ordinary call (no dial here).
        savedPlansView.focus = self.focusPlan
        savedPlansView.chosenId = { SessionStore.shared.peekChosenHintPlan()?.id }
        savedPlansView.onUse = { [weak self] plan in self?.useSavedPlan(plan) }
    }

    /// 025: owner picked a saved plan. Held for the next ordinary call tap; nothing is sent,
    /// confirmed, saved again or dialed here. 027: the call screen shows ITS targetPhone
    /// (structured field only) — still no call until the owner taps Call.
    private func useSavedPlan(_ plan: PreparedHintPlan) {
        guard mode == .hint else { return }
        SessionStore.shared.useHintPlanForNextCall(SelectedHintPlan(id: plan.id.lowercased(),
            planHash: plan.planHash.lowercased(), targetPhone: plan.plan.targetPhone, goal: plan.plan.goal))
        savedPlansView.rerender()
        addAIMessage(String(format: NSLocalizedString("prepare.saved.chosen_message", comment: ""), plan.plan.goal))
        onGoalConfirmed?(plan.plan.goal)
    }

    /// 025: the optional `hintPlan` of the applied opening. Kept only when it is bound to the
    /// very number this confirmation sent; absent → legacy path, broken/mismatch → logged
    /// in the private os.Logger and ignored. Never an alert, never a block of the call.
    private func holdQuestionnairePlan(_ field: PrepareHintPlanRef.Field, goal: String, sentPhone: String?) {
        switch PrepareHintPlanRef.hold(field, goal: goal, sentPhone: sentPhone) {
        case .success(let plan):
            SessionStore.shared.chooseHintPlan(plan)
            if isViewLoaded { savedPlansView.refresh() }
        case .failure(let skip):
            SessionStore.shared.chooseHintPlan(nil)
            if let check = skip.check { HintCallLaunch.logPlan(check) }
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    // MARK: - Stream

    private let stream: CallHintStream
    var streamForTests: CallHintStream { stream }

    // MARK: - UI

    private let scrollView = UIScrollView()
    private let feedStack = UIStackView()
    private let inputBar = UIView()
    private let textField = UITextField()
    private let sendButton = UIButton(type: .system)
    private let micButton = UIButton(type: .system)
    private let statusLabel = UILabel()
    /// Internal (not private) for offline XCTest fixtures.
    let savedPlansView = PreparedHintPlansView()

    /// The transient "…" thinking bubble shown while Sol is working.
    private var thinkingBubble: UIView?
    /// The button row of the currently pending goal-proposal card (removed once
    /// the user confirms or asks for changes, like the web card).
    private weak var pendingGoalButtons: UIStackView?
    private var pendingProposalGoal: String?

    // MARK: - Pending retry state (parity with the web outbox, Task #197)

    /// The last PREPARE message sent to the server, kept until the server
    /// acknowledges it (prepare_reply / prepare_opening / prepare_error). If the
    /// socket drops before the ack, the message is resent ONCE per reconnect
    /// with the SAME `id` — the server dedups by clientMessageId, so a
    /// "server got it, client missed the ack" resend can never create a
    /// duplicate user turn.
    private var pendingMessage: (text: String, id: String)?

    /// The last recorded utterance, kept until STT succeeds so the user can
    /// retry a failed upload without re-recording. The `utteranceId` doubles as
    /// the clientMessageId of the eventual prepare_message, tying one recording
    /// to exactly one user turn even across retries.
    private var pendingAudio: (data: Data, mime: String, utteranceId: String)?

    /// The goal confirmation awaiting the server's acknowledgement. If the
    /// socket drops before that acknowledgement arrives, the confirmation is
    /// resent with the SAME id — the server replays the original response
    /// instead of re-firing goal side effects or generating a second one.
    /// 025: `phone` is the targetPhone sent with this id; a resend repeats both unchanged.
    private var pendingConfirm: (goal: String, id: String, phone: String?)?

    // MARK: - Recording

    private var recorder: AVAudioRecorder?
    private var isRecording = false
    private var isStartingRecording = false
    private var isScreenActive = false
    private var recordingURL: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("prepare-utterance.m4a")
    }

    // MARK: - Lifecycle

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        isScreenActive = true
        if mode == .hint { savedPlansView.refresh() }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = NSLocalizedString(mode == .secretary ? "secretary.prepare.title" : "prepare.title", comment: "")
        view.backgroundColor = .systemBackground
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            title: NSLocalizedString(mode == .secretary ? "secretary.prepare.reset" : "prepare.reset", comment: ""),
            style: .plain, target: self, action: #selector(resetTapped))
        navigationItem.rightBarButtonItem?.accessibilityIdentifier = "button-prepare-reset"
        if presentingViewController != nil || navigationController?.presentingViewController != nil {
            // Presented as a bottom sheet over Calls — give it an explicit close.
            let close = UIBarButtonItem(
                image: UIImage(systemName: "xmark"), style: .plain,
                target: self, action: #selector(closeTapped))
            close.accessibilityIdentifier = "button-prepare-close"
            navigationItem.leftBarButtonItem = close
        }
        buildUI()
        if mode == .hint { feedStack.addArrangedSubview(savedPlansView) }

        stream.delegate = self
        stream.connect()

        addAIMessage(NSLocalizedString(mode == .secretary ? "secretary.prepare.intro" : "prepare.intro", comment: ""))

        NotificationCenter.default.addObserver(
            self, selector: #selector(keyboardWillChange(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification, object: nil)

        // Tap anywhere on the chat feed to dismiss the keyboard (it otherwise
        // has no way down: return sends, and short feeds can't drag-dismiss).
        let tap = UITapGestureRecognizer(target: self, action: #selector(dismissKeyboard))
        tap.cancelsTouchesInView = false
        scrollView.addGestureRecognizer(tap)
    }

    @objc private func dismissKeyboard() {
        view.endEditing(true)
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        isScreenActive = false
        savedPlansView.stopLoading()
        isStartingRecording = false
        // Sheet is being swiped down or closed: stop the recorder immediately so
        // the iOS microphone indicator clears without waiting for deinit.
        if isRecording {
            recorder?.stop()
            recorder = nil
            isRecording = false
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    deinit {
        stream.disconnect()
        recorder?.stop()
    }

    // MARK: - UI construction

    private var inputBarBottomConstraint: NSLayoutConstraint!

    private func buildUI() {
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.alwaysBounceVertical = true
        scrollView.keyboardDismissMode = .interactive
        view.addSubview(scrollView)

        feedStack.axis = .vertical
        feedStack.spacing = 10
        feedStack.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(feedStack)

        inputBar.backgroundColor = .secondarySystemBackground
        inputBar.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(inputBar)

        statusLabel.font = .preferredFont(forTextStyle: .caption1)
        statusLabel.textColor = .secondaryLabel
        statusLabel.textAlignment = .center
        statusLabel.text = ""
        statusLabel.accessibilityIdentifier = "text-prepare-status"
        statusLabel.translatesAutoresizingMaskIntoConstraints = false
        inputBar.addSubview(statusLabel)

        micButton.setImage(UIImage(systemName: "mic.fill"), for: .normal)
        micButton.setPreferredSymbolConfiguration(
            UIImage.SymbolConfiguration(pointSize: mode == .secretary ? 24 : 18, weight: .semibold),
            forImageIn: .normal)
        micButton.tintColor = .systemBlue
        if mode == .secretary {
            micButton.backgroundColor = .systemBlue.withAlphaComponent(0.12)
            micButton.layer.cornerRadius = 27
        }
        micButton.accessibilityIdentifier = "button-prepare-mic"
        micButton.addTarget(self, action: #selector(micTapped), for: .touchUpInside)
        micButton.translatesAutoresizingMaskIntoConstraints = false

        textField.placeholder = NSLocalizedString(
            mode == .secretary ? "secretary.prepare.input.placeholder" : "prepare.input.placeholder", comment: "")
        textField.borderStyle = .roundedRect
        textField.returnKeyType = .send
        textField.delegate = self
        textField.accessibilityIdentifier = "input-prepare-text"
        textField.translatesAutoresizingMaskIntoConstraints = false

        sendButton.setImage(UIImage(systemName: "arrow.up.circle.fill"), for: .normal)
        sendButton.tintColor = .systemGreen
        sendButton.accessibilityIdentifier = "button-prepare-send"
        sendButton.addTarget(self, action: #selector(sendTapped), for: .touchUpInside)
        sendButton.translatesAutoresizingMaskIntoConstraints = false

        inputBar.addSubview(micButton)
        inputBar.addSubview(textField)
        inputBar.addSubview(sendButton)

        inputBarBottomConstraint = inputBar.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor)
        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: inputBar.topAnchor),

            feedStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: 12),
            feedStack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor, constant: 12),
            feedStack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor, constant: -12),
            feedStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -12),
            feedStack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor, constant: -24),

            inputBar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            inputBar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            inputBarBottomConstraint,

            statusLabel.topAnchor.constraint(equalTo: inputBar.topAnchor, constant: 4),
            statusLabel.leadingAnchor.constraint(equalTo: inputBar.leadingAnchor, constant: 12),
            statusLabel.trailingAnchor.constraint(equalTo: inputBar.trailingAnchor, constant: -12),

            micButton.leadingAnchor.constraint(equalTo: inputBar.leadingAnchor, constant: 12),
            micButton.centerYAnchor.constraint(equalTo: textField.centerYAnchor),
            micButton.widthAnchor.constraint(equalToConstant: mode == .secretary ? 54 : 36),
            micButton.heightAnchor.constraint(equalToConstant: mode == .secretary ? 54 : 36),

            textField.topAnchor.constraint(equalTo: statusLabel.bottomAnchor, constant: 4),
            textField.leadingAnchor.constraint(equalTo: micButton.trailingAnchor, constant: 8),
            textField.trailingAnchor.constraint(equalTo: sendButton.leadingAnchor, constant: -8),
            textField.bottomAnchor.constraint(equalTo: inputBar.bottomAnchor, constant: -10),
            textField.heightAnchor.constraint(equalToConstant: 40),

            sendButton.trailingAnchor.constraint(equalTo: inputBar.trailingAnchor, constant: -12),
            sendButton.centerYAnchor.constraint(equalTo: textField.centerYAnchor),
            sendButton.widthAnchor.constraint(equalToConstant: 36),
            sendButton.heightAnchor.constraint(equalToConstant: 36),
        ])
    }

    @objc private func keyboardWillChange(_ note: Notification) {
        guard let frame = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue,
              let duration = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double else { return }
        let overlap = max(0, view.bounds.maxY - frame.minY - view.safeAreaInsets.bottom)
        inputBarBottomConstraint.constant = -overlap
        UIView.animate(withDuration: duration) { self.view.layoutIfNeeded() }
    }

    // MARK: - Feed bubbles

    private func makeBubble(text: String, isUser: Bool) -> UIView {
        let container = UIView()
        let bubble = UIView()
        bubble.layer.cornerRadius = 14
        bubble.backgroundColor = isUser ? .systemGreen.withAlphaComponent(0.85) : .secondarySystemBackground
        bubble.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(bubble)

        let label = UILabel()
        label.text = text
        label.numberOfLines = 0
        label.font = .preferredFont(forTextStyle: .body)
        label.textColor = isUser ? .white : .label
        label.translatesAutoresizingMaskIntoConstraints = false
        bubble.addSubview(label)

        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: bubble.topAnchor, constant: 10),
            label.bottomAnchor.constraint(equalTo: bubble.bottomAnchor, constant: -10),
            label.leadingAnchor.constraint(equalTo: bubble.leadingAnchor, constant: 12),
            label.trailingAnchor.constraint(equalTo: bubble.trailingAnchor, constant: -12),

            bubble.topAnchor.constraint(equalTo: container.topAnchor),
            bubble.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            bubble.widthAnchor.constraint(lessThanOrEqualTo: container.widthAnchor, multiplier: 0.85),
            isUser
                ? bubble.trailingAnchor.constraint(equalTo: container.trailingAnchor)
                : bubble.leadingAnchor.constraint(equalTo: container.leadingAnchor),
        ])
        return container
    }

    private func appendToFeed(_ view: UIView) {
        feedStack.addArrangedSubview(view)
        self.view.layoutIfNeeded()
        let bottom = CGPoint(x: 0, y: max(0, scrollView.contentSize.height - scrollView.bounds.height + scrollView.adjustedContentInset.bottom))
        scrollView.setContentOffset(bottom, animated: true)
    }

    private func addUserMessage(_ text: String) {
        appendToFeed(makeBubble(text: text, isUser: true))
    }

    private func addAIMessage(_ text: String) {
        appendToFeed(makeBubble(text: text, isUser: false))
    }

    private func showThinking() {
        hideThinking()
        let bubble = makeBubble(text: "…", isUser: false)
        thinkingBubble = bubble
        appendToFeed(bubble)
    }

    private func hideThinking() {
        thinkingBubble?.removeFromSuperview()
        thinkingBubble = nil
    }

    /// Goal-proposal card: compact goal + "✓ Всё верно / Изменить". The goal is
    /// NOT active until the user confirms; "Изменить" just continues the dialog.
    private func addGoalProposal(_ goal: String) {
        let card = PrepareGoalProposalView(goal: goal, secretary: mode == .secretary)
        let buttons = card.buttons
        pendingGoalButtons = buttons
        pendingProposalGoal = goal

        card.confirmButton.addAction(UIAction { [weak self, weak buttons] _ in
            guard let self = self else { return }
            buttons?.removeFromSuperview()
            self.pendingProposalGoal = nil
            self.confirmGoal(goal)
        }, for: .touchUpInside)

        card.editButton.addAction(UIAction { [weak self, weak buttons] _ in
            buttons?.removeFromSuperview()
            self?.pendingProposalGoal = nil
            self?.textField.placeholder = NSLocalizedString(
                self?.mode == .secretary ? "secretary.prepare.goal_edit.placeholder" : "prepare.goal_edit.placeholder", comment: "")
            self?.textField.becomeFirstResponder()
        }, for: .touchUpInside)

        appendToFeed(card)
    }

    /// Opening-phrase card shown after the goal is confirmed.
    private func addOpeningPhrase(en: String, translation: String?) {
        let card = UIView()
        card.backgroundColor = Theme.greenBg
        card.layer.cornerRadius = 16
        card.layer.borderWidth = 1
        card.layer.borderColor = Theme.green.withAlphaComponent(0.4).cgColor
        card.accessibilityIdentifier = "card-opening-phrase"

        let header = UILabel()
        header.text = NSLocalizedString("prepare.opening_header", comment: "")
        header.font = .preferredFont(forTextStyle: .caption1)
        header.textColor = Theme.greenDark

        let enLabel = UILabel()
        enLabel.text = en
        enLabel.numberOfLines = 0
        enLabel.font = .preferredFont(forTextStyle: .headline)

        let stack = UIStackView(arrangedSubviews: [header, enLabel])
        stack.axis = .vertical
        stack.spacing = 6

        if let translation = translation, !translation.isEmpty {
            let trLabel = UILabel()
            trLabel.text = translation
            trLabel.numberOfLines = 0
            trLabel.font = .preferredFont(forTextStyle: .subheadline)
            trLabel.textColor = .secondaryLabel
            stack.addArrangedSubview(trLabel)
        }

        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 12),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -12),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -12),
        ])
        appendToFeed(card)
    }

    // MARK: - Actions

    @objc private func sendTapped() {
        let text = (textField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        textField.text = ""
        textField.placeholder = NSLocalizedString(
            mode == .secretary ? "secretary.prepare.input.placeholder" : "prepare.input.placeholder", comment: "")
        submitUserTurn(text, clientMessageId: UUID().uuidString)
    }

    private func submitUserTurn(_ text: String, clientMessageId: String) {
        var messageAlreadyAdded = false
        if mode == .secretary, let proposedGoal = pendingProposalGoal {
            pendingGoalButtons?.removeFromSuperview()
            pendingProposalGoal = nil
            addUserMessage(text)
            messageAlreadyAdded = true
            if SecretaryAffirmativeRecognition.isAffirmative(text) {
                confirmGoal(proposedGoal)
                return
            }
        }
        if !messageAlreadyAdded { addUserMessage(text) }
        sendPrepareText(text, clientMessageId: clientMessageId)
    }

    /// Sends one PREPARE turn with an idempotency key, keeping it pending until
    /// the server acknowledges it. If the socket is down the text goes straight
    /// back into the input field (web parity: nothing is lost, the user resends
    /// once the connection is back).
    private func sendPrepareText(_ text: String, clientMessageId: String) {
        // One in-flight turn at a time: the outbox holds a single message, and
        // the server serializes per-user anyway. A second send while the first
        // is unacknowledged would make ack-to-message correlation ambiguous.
        if pendingMessage != nil || pendingConfirm != nil {
            textField.text = text
            addAIMessage(NSLocalizedString("prepare.wait_previous", comment: ""))
            return
        }
        pendingMessage = (text: text, id: clientMessageId)
        showThinking()
        if !stream.sendPrepareMessage(text, clientMessageId: clientMessageId, mode: mode) {
            hideThinking()
            pendingMessage = nil
            textField.text = text
            addAIMessage(NSLocalizedString("prepare.no_connection.resend", comment: ""))
        }
    }

    /// Sends the goal confirmation with an idempotency key and keeps it pending
    /// until the server acknowledges it. If the socket drops before the ack,
    /// the confirmation is resent with the same id or the proposal is re-shown.
    private func confirmGoal(_ goal: String) {
        // 025: every confirmation (new goal or number) gets a NEW clientMessageId.
        let confirm = (goal: goal, id: UUID().uuidString, phone: mode == .hint ? targetPhone : nil)
        pendingConfirm = confirm
        showThinking()
        if !stream.confirmPrepareGoal(goal, clientMessageId: confirm.id, mode: mode, targetPhone: confirm.phone) {
            hideThinking()
            pendingConfirm = nil
            addAIMessage(NSLocalizedString(
                mode == .secretary ? "secretary.prepare.no_connection.confirm" : "prepare.no_connection.confirm",
                comment: ""))
            addGoalProposal(goal)
        }
    }

    private func completeSecretaryConfirmation(goal: String, confirmationToken: String?) {
        guard mode == .secretary else { return }
        let confirmedGoal = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !confirmedGoal.isEmpty,
              let confirmationToken,
              !confirmationToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            pendingMessage = nil
            pendingConfirm = nil
            acknowledgedGoal = nil
            hideThinking()
            let messageKey = confirmedGoal.isEmpty
                ? "secretary.prepare.confirmation.missing"
                : "secretary.prepare.token_missing"
            addAIMessage(NSLocalizedString(messageKey, comment: ""))
            showSecretaryPreparationRetry(messageKey: messageKey)
            return
        }
        pendingMessage = nil
        pendingConfirm = nil
        acknowledgedGoal = nil
        hideThinking()
        addAIMessage(NSLocalizedString("secretary.prepare.confirmed", comment: ""))
        onSecretaryTaskConfirmed?(confirmedGoal, confirmationToken)
    }

    private func showSecretaryPreparationRetry(messageKey: String) {
        let alert = UIAlertController(
            title: NSLocalizedString("secretary.prepare.retry.title", comment: ""),
            message: NSLocalizedString(messageKey, comment: ""),
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(
            title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
        alert.addAction(UIAlertAction(
            title: NSLocalizedString("secretary.prepare.retry", comment: ""), style: .default,
            handler: { [weak self] _ in self?.resetTapped() }))
        present(alert, animated: true)
    }

    @objc private func closeTapped() {
        dismiss(animated: true)
    }

    @objc private func resetTapped() {
        stream.resetPrepare(mode: mode)
        hideThinking()
        pendingMessage = nil
        pendingAudio = nil
        pendingConfirm = nil
        acknowledgedGoal = nil
        pendingGoalButtons?.removeFromSuperview()
        pendingProposalGoal = nil
        feedStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        // Reset only the manual dialog; the read-only saved-plan list is separate.
        if mode == .hint {
            feedStack.addArrangedSubview(savedPlansView)
            savedPlansView.refresh()
        }
        initialMessage = nil
        addAIMessage(NSLocalizedString(mode == .secretary ? "secretary.prepare.reset.intro" : "prepare.reset.intro", comment: ""))
    }

    // MARK: - Voice input (tap-to-record → /api/prepare/stt)

    @objc private func micTapped() {
        if isRecording {
            stopRecordingAndTranscribe()
        } else {
            startRecording()
        }
    }

    private func startRecording() {
        let session = AVAudioSession.sharedInstance()
        isStartingRecording = true
        session.requestRecordPermission { [weak self] granted in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.isStartingRecording = false
                guard self.isScreenActive else { return }
                guard granted else {
                    self.addAIMessage(NSLocalizedString("prepare.mic.no_permission", comment: ""))
                    return
                }
                do {
                    try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
                    try session.setActive(true)
                    let settings: [String: Any] = [
                        AVFormatIDKey: kAudioFormatMPEG4AAC,
                        AVSampleRateKey: 16_000,
                        AVNumberOfChannelsKey: 1,
                        AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
                    ]
                    try? FileManager.default.removeItem(at: self.recordingURL)
                    let recorder = try AVAudioRecorder(url: self.recordingURL, settings: settings)
                    guard recorder.record() else {
                        recorder.stop()
                        try? session.setActive(false, options: .notifyOthersOnDeactivation)
                        self.addAIMessage(NSLocalizedString("prepare.recording.start_failed", comment: ""))
                        return
                    }
                    self.recorder = recorder
                    self.isRecording = true
                    self.micButton.tintColor = .systemRed
                    self.micButton.setImage(UIImage(systemName: "stop.circle.fill"), for: .normal)
                    self.statusLabel.text = NSLocalizedString("prepare.recording", comment: "")
                } catch {
                    self.addAIMessage(String(format: NSLocalizedString("prepare.recording.failed", comment: ""), error.localizedDescription))
                }
            }
        }
    }

    private func stopRecordingAndTranscribe() {
        recorder?.stop()
        recorder = nil
        isRecording = false
        // Deactivate the session so the iOS microphone indicator clears immediately.
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        micButton.tintColor = .systemBlue
        micButton.setImage(UIImage(systemName: "mic.fill"), for: .normal)
        statusLabel.text = NSLocalizedString("prepare.transcribing", comment: "")
        micButton.isEnabled = false

        let url = recordingURL
        Task { @MainActor in
            defer {
                self.micButton.isEnabled = true
                self.statusLabel.text = ""
            }
            guard let data = try? Data(contentsOf: url), data.count > 2000 else {
                self.addAIMessage(NSLocalizedString("prepare.recording.too_short", comment: ""))
                return
            }
            // Retain the recording BEFORE the STT attempt so a network failure
            // never costs the user their 30-60 seconds of speech. The utterance
            // id is minted once per recording and reused across STT retries.
            self.pendingAudio = (data: data, mime: "audio/m4a", utteranceId: UUID().uuidString)
            await self.submitPendingAudio()
        }
    }

    /// Submits the retained recording to server STT. On success the recognized
    /// text goes into the PREPARE chat (with the utterance id as the message's
    /// idempotency key); on failure the recording stays retained and a
    /// "Повторить" card lets the user retry without re-recording.
    @MainActor
    private func submitPendingAudio() async {
        guard let audio = pendingAudio else { return }
        statusLabel.text = NSLocalizedString("prepare.transcribing", comment: "")
        micButton.isEnabled = false
        defer {
            micButton.isEnabled = true
            statusLabel.text = ""
        }
        do {
            let text = try await APIClient.shared.prepareTranscribe(audio: audio.data, mimeType: audio.mime)
            guard !text.isEmpty else {
                pendingAudio = nil
                addAIMessage(NSLocalizedString("prepare.stt.empty", comment: ""))
                return
            }
            // STT succeeded — release the recording and send the text as one
            // idempotent PREPARE turn (same id even if resent after reconnect).
            pendingAudio = nil
            submitUserTurn(text, clientMessageId: audio.utteranceId)
        } catch {
            addRetryMessage(String(format: NSLocalizedString("prepare.stt.failed", comment: ""), error.localizedDescription))
        }
    }

    /// AI error card with a "Повторить" button that re-submits the retained
    /// recording (web parity: addPrepareRetryMessage). Without a retained
    /// recording it degrades to a plain error bubble.
    private func addRetryMessage(_ text: String) {
        guard pendingAudio != nil else {
            addAIMessage(text)
            return
        }
        let card = UIView()
        card.backgroundColor = .secondarySystemBackground
        card.layer.cornerRadius = 14
        card.accessibilityIdentifier = "card-prepare-stt-retry"

        let label = UILabel()
        label.text = text
        label.numberOfLines = 0
        label.font = .preferredFont(forTextStyle: .body)

        let retryButton = UIButton(type: .system)
        retryButton.setTitle(NSLocalizedString("prepare.retry", comment: ""), for: .normal)
        retryButton.setTitleColor(.white, for: .normal)
        retryButton.backgroundColor = .systemIndigo
        retryButton.layer.cornerRadius = 8
        retryButton.heightAnchor.constraint(equalToConstant: 36).isActive = true
        retryButton.accessibilityIdentifier = "button-prepare-stt-retry"

        let stack = UIStackView(arrangedSubviews: [label, retryButton])
        stack.axis = .vertical
        stack.spacing = 8
        stack.alignment = .leading
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 10),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -10),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 12),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -12),
        ])

        let container = UIView()
        card.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(card)
        NSLayoutConstraint.activate([
            card.topAnchor.constraint(equalTo: container.topAnchor),
            card.bottomAnchor.constraint(equalTo: container.bottomAnchor),
            card.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            card.widthAnchor.constraint(lessThanOrEqualTo: container.widthAnchor, multiplier: 0.85),
        ])

        retryButton.addAction(UIAction { [weak self, weak container] _ in
            container?.removeFromSuperview()
            Task { @MainActor in await self?.submitPendingAudio() }
        }, for: .touchUpInside)
        appendToFeed(container)
    }
}

// MARK: - UITextFieldDelegate

extension PrepareViewController: UITextFieldDelegate {
    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        sendTapped()
        return true
    }
}

// MARK: - CallHintStreamDelegate

extension PrepareViewController: CallHintStreamDelegate {
    func callHintStream(_ stream: CallHintStream, didReceive event: CallHintEvent) {
        switch event {
        case .prepareReply(let text, let proposedGoal):
            // Server acknowledged the turn — the outbox can be released.
            pendingMessage = nil
            hideThinking()
            addAIMessage(text)
            if let goal = proposedGoal { addGoalProposal(goal) }
        case .prepareOpening(let phraseEn, let translation, let ackId, let hintPlan):
            if mode == .secretary {
                // A prepare_opening without the Secretary token is only a
                // harmless acknowledgement unless we are awaiting an explicit
                // confirm response. In that case, fail closed below.
                guard pendingConfirm != nil else { break }
                completeSecretaryConfirmation(
                    goal: acknowledgedGoal ?? pendingConfirm?.goal ?? "",
                    confirmationToken: nil)
                break
            }
            guard !phraseEn.isEmpty else { break }
            // 025: an opening names the confirmation it answers. A replay of an applied one
            // (lost ack + resend) is not shown twice; one for an older/unknown confirmation is
            // stale. Without an id: the legacy behaviour.
            if let ackId {
                if appliedOpeningIds.contains(ackId) { HintCallLaunch.logPlan("opening.duplicate"); break }
                guard pendingConfirm?.id == ackId else { HintCallLaunch.logPlan("opening.stale"); break }
                appliedOpeningIds.insert(ackId)
            }
            let confirmedGoal = acknowledgedGoal ?? pendingConfirm?.goal ?? ""
            let sentPhone = pendingConfirm?.phone
            pendingMessage = nil
            pendingConfirm = nil
            hideThinking()
            addOpeningPhrase(en: phraseEn, translation: translation)
            addAIMessage(NSLocalizedString("prepare.goal_confirmed", comment: ""))
            // Held until the owner's ordinary call tap — never a call by itself.
            holdQuestionnairePlan(hintPlan, goal: confirmedGoal, sentPhone: sentPhone)
            onGoalConfirmed?(confirmedGoal)
            SessionStore.shared.stageHintOpening(english: phraseEn, translation: translation,
                                                 goal: confirmedGoal)
        case .prepareSecretaryConfirmation(let confirmationToken):
            guard mode == .secretary, pendingConfirm != nil else { break }
            completeSecretaryConfirmation(
                goal: acknowledgedGoal ?? pendingConfirm?.goal ?? "",
                confirmationToken: confirmationToken)
        case .prepareConfirmed(let goal):
            // Legacy confirmation acknowledgements have no signed token. Ignore
            // unsolicited/duplicate acks, but never advance an active confirm.
            guard mode == .secretary, pendingConfirm != nil else { break }
            completeSecretaryConfirmation(goal: goal, confirmationToken: nil)
        case .prepareError(let text):
            // The server processed (and honestly failed) the turn — restore the
            // text to the input so the user can resend without retyping.
            if let pending = pendingMessage, (textField.text ?? "").isEmpty {
                textField.text = pending.text
            }
            pendingMessage = nil
            hideThinking()
            addAIMessage(String(format: NSLocalizedString("prepare.error", comment: ""), text))
            // A failed confirmation gets its card back — an explicit retry
            // control instead of a dead end (the buttons were already removed).
            if let confirm = pendingConfirm {
                pendingConfirm = nil
                addGoalProposal(confirm.goal)
            }
        case .goalSet(let goal):
            if mode == .secretary {
                // Secretary PREPARE has its own per-user conversation state.
                // The backend echoes this confirmation event only to this socket;
                // never leak it into the live Hint goal.
                acknowledgedGoal = goal
            } else {
                SessionStore.shared.callGoal = goal
                acknowledgedGoal = goal
                addAIMessage(String(format: NSLocalizedString("prepare.goal_active", comment: ""), goal))
            }
        default:
            break // live-call events are not relevant on the PREPARE screen
        }
    }

    func callHintStreamDidConnect(_ stream: CallHintStream) {
        statusLabel.text = ""
        if let initial = initialMessage, !initial.isEmpty, pendingMessage == nil, pendingConfirm == nil {
            initialMessage = nil
            addUserMessage(initial)
            sendPrepareText(initial, clientMessageId: UUID().uuidString)
            return
        }
        // The socket dropped before the last message was acknowledged — resend
        // it ONCE with the SAME clientMessageId. The server dedups by that id,
        // so "server already got it" resends return the original reply instead
        // of creating a duplicate user turn.
        if let pending = pendingMessage {
            showThinking()
            if !stream.sendPrepareMessage(pending.text, clientMessageId: pending.id, mode: mode) {
                hideThinking()
                pendingMessage = nil
                textField.text = pending.text
                addAIMessage(NSLocalizedString("prepare.no_connection.resend", comment: ""))
            }
        }
        if let confirm = pendingConfirm {
            showThinking()
            if !stream.confirmPrepareGoal(confirm.goal, clientMessageId: confirm.id, mode: mode,
                                          targetPhone: confirm.phone) {
                hideThinking()
                pendingConfirm = nil
                addGoalProposal(confirm.goal)
            }
        }
    }

    func callHintStream(_ stream: CallHintStream, didDisconnectWillRetryAttempt attempt: Int, of maxAttempts: Int) {
        statusLabel.text = CallHintStream.reconnectingStatusText(attempt: attempt, of: maxAttempts)
    }

    func callHintStreamDidFailTerminally(_ stream: CallHintStream) {
        statusLabel.text = NSLocalizedString("prepare.status.no_connection", comment: "")
        hideThinking()
        // Reconnects are over — hand the unacknowledged text back to the user
        // so nothing typed or dictated is lost.
        if let pending = pendingMessage {
            pendingMessage = nil
            textField.text = pending.text
        }
        if let confirm = pendingConfirm {
            pendingConfirm = nil
            addGoalProposal(confirm.goal)
        }
        addAIMessage(NSLocalizedString("prepare.no_connection.terminal", comment: ""))
    }

    func callHintStreamDidRequireSignIn(_ stream: CallHintStream) {
        statusLabel.text = NSLocalizedString("prepare.status.sign_in_required", comment: "")
        addAIMessage(NSLocalizedString("prepare.sign_in_required", comment: ""))
    }
}
