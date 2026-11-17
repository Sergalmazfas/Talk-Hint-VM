import UIKit
import SwiftUI
import AVFoundation

/// Existing Orb artwork; a separate transport keeps legacy STT/TTS untouched.
@MainActor
final class ChatAgataViewController: UIViewController {
    private let api: APIClient
    private let conversation: ChatConversation
    private let validOwner: () -> Bool
    private let status = UILabel()
    private let lastLine = UILabel()
    private let planCard = ChatAgataPlanCard()
    private let confirmButton = UIButton(type: .system)
    private let cardStatus = UILabel()
    private var planMessage: ChatMessage?
    private var canConfirm = false
    private var approving = false
    private var closed = false
    private var attemptedVoice = Set<String>()
    private var approval: Task<Void, Never>?
    private lazy var planRunner = ChatVoicePlanRunner(api: api)
    private var orb: UIHostingController<ChatVoiceOrbView>?
    private var operation: Task<Void, Never>?
    private var observers: [NSObjectProtocol] = []
    private lazy var voice = ChatAgataSession(api: api, conversationId: conversation.id, validOwner: validOwner)

    init(api: APIClient, conversation: ChatConversation, validOwner: @escaping () -> Bool) {
        self.api = api; self.conversation = conversation; self.validOwner = validOwner
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    private func text(_ key: String) -> String {
        NSLocalizedString(key, tableName: "Agata", bundle: .main, comment: "")
    }
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let back = UIButton(type: .system)
        back.setImage(UIImage(systemName: "chevron.left",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 23)), for: .normal)
        back.accessibilityLabel = NSLocalizedString("chat.back", comment: "")
        back.accessibilityIdentifier = "chat-agata-back"
        back.addTarget(self, action: #selector(close), for: .touchUpInside)
        let title = UILabel()
        title.text = text("title"); title.font = .preferredFont(forTextStyle: .headline)
        title.textAlignment = .center; title.adjustsFontForContentSizeCategory = true
        let balance = UIView()
        let header = UIStackView(arrangedSubviews: [back, title, balance])
        for v in [back, balance] {
            v.widthAnchor.constraint(equalToConstant: 44).isActive = true
            v.heightAnchor.constraint(equalToConstant: 44).isActive = true
        }
        let host = UIHostingController(rootView: ChatVoiceOrbView(phase: .thinking))
        orb = host; addChild(host); host.view.backgroundColor = .clear
        status.text = text("connecting")
        status.font = .preferredFont(forTextStyle: .title3)
        status.adjustsFontForContentSizeCategory = true
        status.textAlignment = .center; status.numberOfLines = 0
        status.accessibilityIdentifier = "chat-agata-status"
        lastLine.font = .preferredFont(forTextStyle: .footnote)
        lastLine.adjustsFontForContentSizeCategory = true
        lastLine.numberOfLines = 2; lastLine.textAlignment = .center
        lastLine.lineBreakMode = .byTruncatingTail; lastLine.textColor = .secondaryLabel
        cardStatus.font = .preferredFont(forTextStyle: .footnote)
        cardStatus.adjustsFontForContentSizeCategory = true
        cardStatus.numberOfLines = 0; cardStatus.textAlignment = .center; cardStatus.isHidden = true
        confirmButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        confirmButton.titleLabel?.numberOfLines = 0
        confirmButton.accessibilityIdentifier = "chat-agata-plan-confirm"
        confirmButton.isHidden = true; confirmButton.isEnabled = false
        confirmButton.addTarget(self, action: #selector(confirmByTap), for: .touchUpInside)
        let notice = UILabel()
        notice.text = NSLocalizedString("chat.voiceMode.saved", comment: "")
        notice.font = .preferredFont(forTextStyle: .footnote)
        notice.adjustsFontForContentSizeCategory = true
        notice.textColor = .secondaryLabel; notice.textAlignment = .center; notice.numberOfLines = 0
        let stop = UIButton(type: .system)
        stop.setImage(UIImage(systemName: "stop.fill"), for: .normal)
        stop.backgroundColor = .black; stop.tintColor = .white; stop.layer.cornerRadius = 28
        stop.accessibilityLabel = text("stop"); stop.accessibilityIdentifier = "chat-agata-stop"
        stop.addTarget(self, action: #selector(close), for: .touchUpInside)
        let left = UIView(), right = UIView()
        let controls = UIStackView(arrangedSubviews: [left, stop, right])
        left.widthAnchor.constraint(equalTo: right.widthAnchor).isActive = true
        let spacer = UIView()
        let stack = UIStackView(arrangedSubviews: [header, host.view, status, lastLine, planCard,
            cardStatus, confirmButton, spacer, notice, controls])
        stack.axis = .vertical; stack.spacing = 12
        view.addSubview(stack); stack.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 8),
            stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -8),
            stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
            host.view.heightAnchor.constraint(equalTo: view.heightAnchor, multiplier: 0.24),
            stop.widthAnchor.constraint(equalToConstant: 56),
            stop.heightAnchor.constraint(equalToConstant: 56)
        ])
        let cardHeight = planCard.heightAnchor.constraint(equalTo: view.heightAnchor, multiplier: 0.24)
        cardHeight.priority = .defaultHigh; cardHeight.isActive = true
        host.didMove(toParent: self)
        voice.onState = { [weak self] phase, level in
            guard let self else { return }
            self.orb?.rootView = ChatVoiceOrbView(phase: phase, level: level, screenActive: true)
            let key = phase == .speaking ? "speaking" : phase == .thinking ? "thinking" : "listening"
            self.status.text = NSLocalizedString("chat.voiceMode." + key, comment: "")
        }
        voice.onText = { [weak self] in self?.lastLine.text = $0 }
        voice.onCard = { [weak self] message, complete, ready in
            self?.updateCard(message, complete: complete, ready: ready)
        }
        voice.onError = { [weak self] in self?.showEnd("error") }
        voice.onEnded = { [weak self] budget in self?.showEnd(budget ? "budget" : "ended") }
        for name in [UIApplication.didEnterBackgroundNotification, AVAudioSession.interruptionNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    self?.closed = true
                    self?.operation?.cancel(); self?.approval?.cancel()
                    self?.voice.stop(); self?.showEnd("ended")
                }
            })
        }
    }
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard operation == nil else { return }
        operation = Task { [weak self] in await self?.start() }
    }
    private func start() async {
        guard validOwner(), !CallManager.shared.hasPhoneAudioSession else { showEnd("error"); return }
        let granted = await withCheckedContinuation { c in
            if #available(iOS 17.0, *) {
                AVAudioApplication.requestRecordPermission { c.resume(returning: $0) }
            } else {
                AVAudioSession.sharedInstance().requestRecordPermission { c.resume(returning: $0) }
            }
        }
        guard !Task.isCancelled, validOwner(), viewIfLoaded?.window != nil else { return }
        guard granted else {
            status.text = NSLocalizedString("chat.voiceMode.permissionDenied", comment: "")
            orb?.rootView = ChatVoiceOrbView(phase: .unavailable)
            return
        }
        do {
            let language = (Bundle.main.preferredLocalizations.first ?? "en").components(separatedBy: "-")[0]
            try await voice.start(language: language)
        } catch is CancellationError {
            // Leaving the screen is not a failed user utterance.
        } catch {
            voice.stop()
            guard !Task.isCancelled else { return }
            if case APIError.http(429, _) = error { showEnd("budget") }
            else { showEnd("error") }
        }
    }
    private func showEnd(_ key: String) {
        canConfirm = false; confirmButton.isEnabled = false
        status.text = text(key)
        orb?.rootView = ChatVoiceOrbView(phase: .unavailable)
    }
    private func updateCard(_ message: ChatMessage?, complete: Bool, ready: Bool) {
        guard !approving, !closed else { return }
        planMessage = message; canConfirm = complete && message != nil
        planCard.show(message)
        cardStatus.isHidden = message == nil; confirmButton.isHidden = message == nil
        cardStatus.text = text(complete ? "cardReady" : "cardReading")
        confirmButton.isEnabled = canConfirm
        if let message, let action = message.action {
            confirmButton.setTitle(NSLocalizedString(action.plan.executor == "hint" ? "chat.plan.saveHint" : "secretary.start_call", comment: ""), for: .normal)
            let key = message.id + ":" + action.planHash
            if ready, complete, !attemptedVoice.contains(key) {
                attemptedVoice.insert(key) // Never auto-retry an ambiguous confirmation/launch.
                approval = Task { [weak self] in await self?.confirm(message, mode: "voice") }
            }
        }
    }
    @objc private func confirmByTap() {
        guard canConfirm, !approving, let message = planMessage else { return }
        let alert = UIAlertController(title: NSLocalizedString("chat.plan.confirm.title", comment: ""),
            message: "\(message.action?.plan.targetPhone ?? "")\n\(message.action?.plan.goal ?? "")", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
        alert.addAction(UIAlertAction(title: NSLocalizedString("chat.plan.confirm.action", comment: ""), style: .default) { [weak self] _ in
            guard let self, self.canConfirm, self.planMessage == message, !self.approving else { return }
            self.approval = Task { [weak self] in await self?.confirm(message, mode: "tap") }
        })
        present(alert, animated: true)
    }
    private func confirm(_ message: ChatMessage, mode: String) async {
        guard !closed, validOwner(), !approving, canConfirm, let action = message.action else { return }
        approving = true; confirmButton.isEnabled = false
        defer { approving = false }
        do {
            let result = try await voice.confirm(message, mode: mode)
            guard !closed, validOwner(), !Task.isCancelled else { return }
            voice.stop() // Release Orb audio before the ordinary approved Secretary flow.
            canConfirm = false
            if result.message.action?.result?.taskId != nil { planRunner.reconcileCreatedTask() }
            if action.plan.executor == "secretary", result.message.action?.result?.taskId == nil {
                guard let review = result.review, review.phoneNumber == action.plan.targetPhone else { throw APIError.decoding }
                let task = try await planRunner.start(review, valid: { [weak self] in
                    guard let self else { return false }
                    return !self.closed && self.validOwner() && !Task.isCancelled
                })
                guard task.status != "failed" else { throw APIError.decoding }
            }
            guard !closed, validOwner(), !Task.isCancelled else { return }
            cardStatus.text = text(action.plan.executor == "hint" ? "cardSaved" : "cardStarted")
            confirmButton.isHidden = true
            showEnd("ended")
        } catch {
            guard !closed, validOwner(), !Task.isCancelled else { return }
            canConfirm = false; confirmButton.isEnabled = false
            cardStatus.text = NSLocalizedString("chat.plan.requestFailed", comment: "")
        }
    }
    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        closed = true; voice.stop(); operation?.cancel(); approval?.cancel()
    }
    @objc private func close() { closed = true; voice.stop(); operation?.cancel(); approval?.cancel(); dismiss(animated: true) }
    deinit {
        operation?.cancel()
        approval?.cancel()
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }
}
