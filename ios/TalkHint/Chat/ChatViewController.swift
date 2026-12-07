import UIKit
import UniformTypeIdentifiers
import AVFoundation
import QuickLook

@MainActor
final class ChatViewController: UIViewController, UITextViewDelegate, UIDocumentPickerDelegate,
                               UIScrollViewDelegate, QLPreviewControllerDataSource, QLPreviewControllerDelegate,
                               UIGestureRecognizerDelegate {
    var onClose: (() -> Void)?
    private let appearance: ChatScreenAppearance
    private let api: APIClient
    private lazy var phoneContext = ChatPhoneContextCollector()
    private let sessionScope: ChatSessionScope
    private var currentOwnerId: () -> String? = { SessionStore.shared.userId }
    private let scroll = UIScrollView()
    private let messagesStack = UIStackView()
    private let composer = ChatComposerTextView()
    private let sendButton = UIButton(type: .system)
    private var fileButton = UIButton(type: .system)
    private var voiceButton = UIButton(type: .system)
    private let removeAttachmentButton = UIButton(type: .system)
    private let statusLabel = UILabel()
    private let retryButton = UIButton(type: .system)
    private let newMessagesButton = UIButton(type: .system)
    private var readingMessageAnchor: (id: String, offset: CGFloat)?
    private var expandedPlans = Set<String>()
    private var retryingAnswers = Set<String>()
    private var drawer: UIView?
    private weak var drawerMenuButton: UIButton?
    private var conversations: [ChatConversation] = []
    private var messages: [ChatMessage] = []
    private var attachments: [ChatAttachment] = []
    private var attachmentCache: [String: ChatAttachment] = [:]
    private var capabilities: ChatCapabilities?
    private lazy var readAloud = ChatReadAloudPlayer(api: api, valid: { [weak self] in
        self?.isCurrentOwner == true
    })
    private var currentConversation: ChatConversation? {
        // Agata speaks only into the conversation it was started in.
        didSet {
            if let voiceId = agataVoice.conversationId, currentConversation?.id != voiceId { agataVoice.stop() }
            if hintFoxStarted, let voiceId = hintFoxVoice.conversationId, currentConversation?.id != voiceId {
                hintFoxVoice.stop(reason: "user")
            }
            if oldValue?.id != currentConversation?.id { hintFoxTranscript.clear(); hintFoxCases.reset() }
        }
    }
    /// 024: (caseId, generation) of background assistant cases announced by HintFox.
    private var hintFoxCases = ChatHintFoxCaseTracker()
    private lazy var agataVoice = makeAgataVoice()
    private let agataHeader = ChatAgataHeaderControl()
    var isAgataVoiceRunning: Bool { agataVoice.isRunning }
    /// 008: HintFox (GPT Live) voice, separate from Agata's session/model/voice/Retell.
    private lazy var hintFoxVoice: ChatHintFoxInlineVoice = makeHintFoxVoice()
    private var hintFoxStarted = false
    private(set) var hintFoxTranscript = ChatHintFoxTranscript()
    var isHintFoxVoiceRunning: Bool { hintFoxStarted && hintFoxVoice.isRunning }
    #if DEBUG
    /// Offline fixtures only (URLProtocol-style transport, fake WS/audio/permission).
    /// Never set by app code; without it HintFox needs the Dev build on the Dev origin (v1)
    /// or the release build on talkhint.app (009 production owner pilot, v2).
    var hintFoxFixtureDependencies: ChatHintFoxDependencies?
    var hintFoxVoiceForTests: ChatHintFoxInlineVoice { hintFoxVoice }
    /// 014: a capability reload as `load()` applies it (fixtures only).
    func refreshHintFoxCapabilityForTests(_ value: ChatCapabilities.HintFoxVoice?) {
        capabilities?.hintFoxVoice = value
        updateHeaderVoice()
    }
    var statusTextForTests: String? { statusLabel.text }
    /// 010: which voice a header/right-button tap was routed to. Never set by app code.
    var voiceTapRouteFixture: ((ChatVoicePersona) -> Void)?
    #endif
    private var pendingNewVoice = false
    private var outbox: ChatOutbox?
    private var pollTask: Task<Void, Never>?
    private var recorder: AVAudioRecorder?
    private var recordingURL: URL?
    private var previousAudioCategory: AVAudioSession.Category?
    private var previousAudioMode: AVAudioSession.Mode?
    private var previousAudioOptions: AVAudioSession.CategoryOptions = []
    private var isSending = false
    private var isCreatingConversation = false
    private var pendingCreationPreservesDraft = false
    private var hasMoreMessages = false
    private var isLoadingOlder = false
    private var attachmentRetry: (name: String, mime: String, data: Data, requestId: UUID)?
    private var isUploadingAttachment = false
    private var imageAttachmentPicker: ChatAttachmentImagePicker?
    private var attachmentContextID = UUID()
    private var confirmingPlanMessageIDs = Set<String>()
    private var decidingMemoryMessageIDs = Set<String>()
    private var previewURL: URL?
    private var previewFiles: [ObjectIdentifier: URL] = [:]
    private var recordingLimitTask: Task<Void, Never>?
    private var recognitionTask: Task<Void, Never>?
    private var meterTimer: Timer?
    private var dictation = ChatDictationState()
    private let dictationBar = ChatDictationBar()
    private let inputControls = UIStackView()
    private let orbButton = UIButton(type: .system)
    /// Server + build gate for Agata's voice (what `orbButton.isEnabled` meant before 010).
    private var agataVoiceAvailable = false
    /// 010: the right-hand button is wired only where a voice client may run (same origin/build
    /// policy as before); in DEBUG the offline HintFox fixtures also wire it.
    private var voiceButtonClientEnabled: Bool {
        #if DEBUG
        if hintFoxFixtureDependencies != nil { return true }
        #endif
        return Self.voiceClientEnabled
    }
    private static var voiceClientEnabled: Bool {
        ChatVoiceClientPolicy.allows(origin: AppConfig.baseURL,
                                     build: ChatVoiceClientPolicy.currentBuild)
    }
    private var composerHeight: NSLayoutConstraint?
    private weak var referenceComposerCard: UIView?
    private var draftRevision = 0
    private var hasRestoredComposer = false
    private var pendingDictationAudio: Data?
    private var pendingDictationMime = "audio/m4a"
    private var localDictation: ChatLocalDictation?
    private var localOriginalDraft: String?
    private var localDraftEdited = false
    private var dictationAudioLease: UUID?
    private var heardAudio = false
    private var dictationStartedAt: Date?
    private var observers: [NSObjectProtocol] = []
    private var hasLoadedChat = false
    private var savedScrollPosition: CGPoint?
    private var pendingScrollRestore: CGPoint?
    private struct ReadingLayout: Equatable {
        let content: CGSize
        let viewport: CGSize
        let insets: UIEdgeInsets
        let composerHeight: CGFloat
    }
    private var restoredReadingLayout: ReadingLayout?
    private var readingRestoreScheduled = false
    private var readingRestoreGeneration = 0
    private var resumeTask: Task<Void, Never>?
    #if DEBUG
    /// Observe the real asynchronous restore; tests must not guess run-loop timing.
    var offlineReadingRestorePending: Bool {
        pendingScrollRestore != nil || readingRestoreScheduled
    }

    /// Offline native test fixture: loading this never sends, saves or starts audio.
    func applyOfflineMemoryFixture(conversation: ChatConversation, messages: [ChatMessage]) {
        loadViewIfNeeded()
        currentConversation = conversation
        self.messages = messages
        renderMessages()
    }

    var onOfflinePreviewLoaded: (() -> Void)?
    private(set) var offlinePreviewReady = false

    /// Visual state fixture only; never requests microphone permission or STT.
    func applyOfflinePreviewState(_ state: ChatApprovedPreview.State) {
        guard appearance.isApprovedReference else { return }
        if state == .editing {
            composer.text = NSLocalizedString("chat.preview.message.1", comment: "")
            composer.textColor = .label
            updateComposerControls()
            composer.becomeFirstResponder()
        } else if state == .recording || state == .recognizing {
            guard let id = dictation.begin(context: dictationContext, text: draftText,
                                           selection: NSRange(location: 0, length: 0)),
                  dictation.allow(id) else { return }
            if state == .recognizing { _ = dictation.recognize() }
            updateDictationUI()
            if state == .recording {
                // Fixed fixture amplitude, not claimed to be microphone data.
                dictationBar.update(level: 0.65)
                dictationBar.configure(mode: .recording, elapsed: 4)
            }
        }
    }
    #endif

    private var draftText: String {
        composer.text ?? ""
    }
    private var dictationContext: ChatDictationState.Context {
        .init(ownerId: sessionScope.ownerId ?? "", conversationId: currentConversation?.id, draftRevision: draftRevision)
    }

    override init(nibName nibNameOrNil: String? = nil, bundle nibBundleOrNil: Bundle? = nil) {
        appearance = .existing
        let owner = SessionStore.shared.userId
        sessionScope = ChatSessionScope(ownerId: owner)
        api = Self.makeChatClient(scope: ChatSessionScope(ownerId: owner), token: SessionStore.shared.token)
        super.init(nibName: nibNameOrNil, bundle: nibBundleOrNil)
    }
    required init?(coder: NSCoder) {
        appearance = .existing
        let owner = SessionStore.shared.userId
        sessionScope = ChatSessionScope(ownerId: owner)
        api = Self.makeChatClient(scope: ChatSessionScope(ownerId: owner), token: SessionStore.shared.token)
        super.init(coder: coder)
    }
    /// Injected transport/store, used by offline checks and the isolated live Dev scheme.
    init(api: APIClient, ownerId: String, currentOwnerId: @escaping () -> String?, draftStore: ChatOutbox,
         appearance: ChatScreenAppearance = .existing) {
        self.appearance = appearance
        self.api = api
        self.sessionScope = ChatSessionScope(ownerId: ownerId)
        self.currentOwnerId = currentOwnerId
        self.outbox = draftStore
        super.init(nibName: nil, bundle: nil)
    }
    private static func makeChatClient(scope: ChatSessionScope, token: String?) -> APIClient {
        APIClient(transport: { request in try await URLSession.shared.data(for: request) },
                  tokenProvider: {
            guard scope.permits(currentUserId: SessionStore.shared.userId) else { return nil }
            return token
        })
    }
    static func liveApprovedScreen() -> ChatViewController? {
        guard let owner = SessionStore.shared.userId, SessionStore.shared.isLoggedIn else { return nil }
        let scope = ChatSessionScope(ownerId: owner)
        return ChatViewController(api: makeChatClient(scope: scope, token: SessionStore.shared.token),
                                  ownerId: owner, currentOwnerId: { SessionStore.shared.userId },
                                  draftStore: ChatOutbox(owner: owner, origin: AppConfig.baseURL.absoluteString),
                                  appearance: .approvedReference)
    }
    private var isCurrentOwner: Bool {
        sessionScope.permits(currentUserId: currentOwnerId())
    }
    /// Writer for the message copy controls (Copy all, copyItems, the "more" menu).
    /// Production writes the system pasteboard; tests inject an in-memory writer.
    var copyToPasteboard: (String) -> Void = { UIPasteboard.general.string = $0 }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        navigationItem.title = nil
        build()
        configureOwner()
        for name in [UIApplication.didEnterBackgroundNotification, AVAudioSession.interruptionNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    self?.cancelDictation()
                    self?.persistDraft()
                }
            })
        }
    }
    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        updateHeaderVoice() // Settings may have switched Agata / HintFox.
        guard isCurrentOwner else { return }
        cancelReadingRestore()
        pendingScrollRestore = savedScrollPosition
        if hasLoadedChat {
            updatePolling()
            resumeTask = Task { await refreshVisibleConversation() }
        } else {
            resumeTask = Task { await load() }
        }
    }
    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        savedScrollPosition = pendingScrollRestore ?? scroll.contentOffset
        cancelReadingRestore()
        resumeTask?.cancel()
        pollTask?.cancel()
        cancelDictation()
        readAloud.stop()
        agataVoice.stop()
        if hintFoxStarted { hintFoxVoice.stop(reason: "user") }
        persistDraft()
    }
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        updateComposerControls()
        scheduleReadingRestore()
    }
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        scheduleReadingRestore()
    }
    override func traitCollectionDidChange(_ previousTraitCollection: UITraitCollection?) {
        super.traitCollectionDidChange(previousTraitCollection)
        guard appearance.isApprovedReference,
              previousTraitCollection?.userInterfaceStyle != traitCollection.userInterfaceStyle else { return }
        referenceComposerCard?.layer.borderColor = UIColor.separator.resolvedColor(with: traitCollection).cgColor
        for (button, symbol) in [(fileButton, "plus"), (voiceButton, "mic")] {
            button.setImage(UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 24, weight: .regular))?.withTintColor(
                UIColor.label.resolvedColor(with: traitCollection), renderingMode: .alwaysOriginal), for: .disabled)
        }
    }
    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        meterTimer?.invalidate()
        recognitionTask?.cancel()
        recordingLimitTask?.cancel()
        resumeTask?.cancel()
    }
    private func configureOwner() {
        guard outbox == nil else { return }
        guard let owner = sessionScope.ownerId else { return }
        outbox = ChatOutbox(owner: owner)
    }
    private func build() {
        let header = UIView()
        let back = iconButton("xmark", title: NSLocalizedString("chat.back", comment: ""), action: #selector(closeChat))
        back.accessibilityIdentifier = "chat-back"
        let menu = ChatMenuButton(title: NSLocalizedString("chat.menu", comment: ""))
        drawerMenuButton = menu
        menu.addTarget(self, action: #selector(toggleDrawer), for: .touchUpInside)
        for button in [back, menu] {
            button.setTitle(nil, for: .normal)
            button.widthAnchor.constraint(equalToConstant: 44).isActive = true
            button.heightAnchor.constraint(equalToConstant: 44).isActive = true
        }
        // Header center: the voice orb (80 pt) with the selected voice's name under it.
        // Agata: tap toggles the voice over this open chat; there is no separate voice screen.
        agataHeader.setPersona(SessionStore.shared.chatVoicePersona)
        agataHeader.isEnabled = false // server must confirm the sole owner's access first
        agataHeader.addTarget(self, action: #selector(headerVoiceTapped), for: .touchUpInside)
        let agataCenter = UIView()
        agataHeader.translatesAutoresizingMaskIntoConstraints = false
        agataCenter.addSubview(agataHeader)
        NSLayoutConstraint.activate([
            agataHeader.centerXAnchor.constraint(equalTo: agataCenter.centerXAnchor),
            agataHeader.topAnchor.constraint(equalTo: agataCenter.topAnchor),
            agataHeader.bottomAnchor.constraint(equalTo: agataCenter.bottomAnchor),
        ])
        let headerStack = UIStackView(arrangedSubviews: [menu, agataCenter, back])
        headerStack.axis = .horizontal; headerStack.alignment = .center
        headerStack.distribution = .fill
        headerStack.spacing = 8
        if appearance.isApprovedReference {
            for button in [back, menu] {
                button.tintColor = .label
                button.backgroundColor = .systemBackground
                button.layer.cornerRadius = 22
                button.layer.shadowColor = UIColor.black.cgColor
                button.layer.shadowOpacity = 0.07
                button.layer.shadowRadius = 4
                button.layer.shadowOffset = CGSize(width: 0, height: 1)
                button.setPreferredSymbolConfiguration(.init(pointSize: 23, weight: .semibold), forImageIn: .normal)
            }
        }
        headerStack.translatesAutoresizingMaskIntoConstraints = false
        header.addSubview(headerStack)
        view.addSubview(header)
        header.translatesAutoresizingMaskIntoConstraints = false

        messagesStack.axis = .vertical; messagesStack.spacing = appearance.messageSpacing
        messagesStack.alignment = .fill
        // Both appearances size the transcript with Auto Layout; with an autoresizing mask
        // the stack never defined the scroll content size, so the existing chat could not scroll.
        messagesStack.translatesAutoresizingMaskIntoConstraints = false
        scroll.delegate = self
        scroll.accessibilityIdentifier = "chat-messages"
        scroll.keyboardDismissMode = .interactive
        let messageTap = UITapGestureRecognizer(target: self, action: #selector(dismissKeyboardFromMessageSpace))
        messageTap.cancelsTouchesInView = false
        messageTap.delegate = self
        scroll.addGestureRecognizer(messageTap)
        scroll.addSubview(messagesStack); scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        statusLabel.font = .preferredFont(forTextStyle: .footnote)
        statusLabel.adjustsFontForContentSizeCategory = true
        statusLabel.textColor = .secondaryLabel
        statusLabel.numberOfLines = 0
        statusLabel.textAlignment = .center
        retryButton.setTitle(NSLocalizedString("chat.retry", comment: ""), for: .normal)
        retryButton.titleLabel?.font = .preferredFont(forTextStyle: .footnote)
        retryButton.isHidden = true
        retryButton.addTarget(self, action: #selector(retryLoad), for: .touchUpInside)
        let statusRow = UIStackView(arrangedSubviews: [statusLabel, removeAttachmentButton, retryButton])
        statusRow.axis = .horizontal; statusRow.alignment = .center; statusRow.spacing = 8
        view.addSubview(statusRow); statusRow.translatesAutoresizingMaskIntoConstraints = false

        let inputCard = UIView()
        if appearance.isApprovedReference { referenceComposerCard = inputCard }
        inputCard.backgroundColor = appearance.isApprovedReference ? .systemBackground : .secondarySystemBackground
        inputCard.layer.cornerRadius = appearance.isApprovedReference ? 28 : 22
        inputCard.layer.borderColor = UIColor.separator.cgColor
        inputCard.layer.borderWidth = appearance.isApprovedReference ? 0.5 : 1
        composer.font = appearance.composerFont
        composer.adjustsFontForContentSizeCategory = true
        composer.delegate = self
        let keyboardToolbar = UIToolbar()
        keyboardToolbar.sizeToFit()
        let keyboardDoneButton = UIBarButtonItem(image: UIImage(systemName: "keyboard.chevron.compact.down"),
                                                 style: .plain, target: self, action: #selector(dismissKeyboard))
        keyboardDoneButton.accessibilityLabel = NSLocalizedString("chat.keyboard.done", comment: "")
        keyboardToolbar.items = [
            UIBarButtonItem.flexibleSpace(),
            keyboardDoneButton,
        ]
        composer.inputAccessoryView = keyboardToolbar
        composer.accessibilityLabel = NSLocalizedString("chat.message.placeholder", comment: "")
        composer.accessibilityIdentifier = "chat-composer"
        composer.backgroundColor = .clear
        composer.placeholder = NSLocalizedString("chat.message.placeholder", comment: "")
        composer.text = ""
        composer.textColor = UIColor.secondaryLabel
        composer.textContainerInset = UIEdgeInsets(top: 11, left: 2, bottom: 10, right: 2)
        composer.translatesAutoresizingMaskIntoConstraints = false
        fileButton = iconButton("plus", title: NSLocalizedString("chat.attach", comment: ""), action: #selector(pickFile))
        voiceButton = iconButton("mic", title: NSLocalizedString("chat.voice", comment: ""), action: #selector(toggleRecording))
        for button in [fileButton, voiceButton] {
            button.setTitle(nil, for: .normal)
            button.widthAnchor.constraint(equalToConstant: 44).isActive = true
            button.heightAnchor.constraint(equalToConstant: 44).isActive = true
            if appearance.isApprovedReference {
                button.tintColor = .label
                button.setPreferredSymbolConfiguration(.init(pointSize: 24, weight: .regular), forImageIn: .normal)
                let symbol = button === fileButton ? "plus" : "mic"
                button.setImage(UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 24, weight: .regular))?.withTintColor(.label, renderingMode: .alwaysOriginal), for: .disabled)
            }
        }
        fileButton.accessibilityIdentifier = "chat-attachment"
        voiceButton.accessibilityIdentifier = "chat-dictation"
        removeAttachmentButton.setImage(UIImage(systemName: "xmark.circle"), for: .normal)
        removeAttachmentButton.tintColor = .secondaryLabel
        removeAttachmentButton.accessibilityLabel = NSLocalizedString("chat.removeAttachment", comment: "")
        removeAttachmentButton.isHidden = true
        removeAttachmentButton.addTarget(self, action: #selector(removeLastAttachment), for: .touchUpInside)
        sendButton.setImage(UIImage(systemName: "arrow.up"), for: .normal)
        sendButton.tintColor = .white; sendButton.backgroundColor = UIColor(red: 0.23, green: 0.55, blue: 0.38, alpha: 1)
        sendButton.layer.cornerRadius = 22; sendButton.addTarget(self, action: #selector(send), for: .touchUpInside)
        sendButton.accessibilityLabel = NSLocalizedString("chat.send", comment: "")
        orbButton.setImage(UIImage(systemName: "waveform"), for: .normal)
        orbButton.backgroundColor = .black
        orbButton.tintColor = .white
        orbButton.layer.cornerRadius = appearance.orbSize / 2
        orbButton.layer.borderWidth = 1
        orbButton.layer.borderColor = UIColor.gray.cgColor
        orbButton.isEnabled = false
        orbButton.accessibilityIdentifier = "chat-orb-unavailable"
        orbButton.accessibilityLabel = NSLocalizedString("chat.orb.unavailable", comment: "")
        orbButton.accessibilityHint = NSLocalizedString("chat.orb.hint", comment: "")
        orbButton.setImage(UIImage(systemName: "waveform"), for: .disabled)
        if Self.voiceClientEnabled {
            orbButton.isEnabled = false // server must confirm the sole owner's access first
            orbButton.accessibilityIdentifier = "chat-voice-open"
            orbButton.accessibilityLabel = NSLocalizedString("chat.voiceMode.open", comment: "")
            orbButton.accessibilityHint = NSLocalizedString("chat.voiceMode.noOutput", comment: "")
        }
        if voiceButtonClientEnabled {
            // 010: the right-hand button starts the voice chosen in Settings, exactly like the header.
            // Agata keeps her own gates (openVoiceMode); HintFox keeps the capability/origin gate.
            orbButton.addTarget(self, action: #selector(headerVoiceTapped), for: .touchUpInside)
        }
        if appearance.isApprovedReference {
            orbButton.setImage(UIImage(systemName: "waveform", withConfiguration: UIImage.SymbolConfiguration(pointSize: 24, weight: .semibold))?.withTintColor(.white, renderingMode: .alwaysOriginal), for: .disabled)
            orbButton.layer.borderWidth = 0
        }
        let orbCaption = UILabel()
        orbCaption.text = NSLocalizedString(Self.voiceClientEnabled ? "chat.voiceMode.open" : "chat.orb.unavailable", comment: "")
        orbCaption.font = .preferredFont(forTextStyle: .caption2)
        orbCaption.adjustsFontForContentSizeCategory = true
        orbCaption.textColor = .secondaryLabel
        orbCaption.numberOfLines = 0
        orbCaption.textAlignment = .center
        let orb = UIStackView(arrangedSubviews: [orbButton, orbCaption])
        orb.axis = .vertical; orb.alignment = .center; orb.spacing = 2
        orb.widthAnchor.constraint(equalToConstant: appearance.isApprovedReference ? 48 : 58).isActive = true
        orbCaption.isHidden = appearance.isApprovedReference
        orbButton.widthAnchor.constraint(equalToConstant: appearance.orbSize).isActive = true
        orbButton.heightAnchor.constraint(equalToConstant: appearance.orbSize).isActive = true
        let composerItems: [UIView] = [fileButton, UIView(), voiceButton, sendButton, orb]
        composerItems.forEach { inputControls.addArrangedSubview($0) }
        inputControls.axis = .horizontal; inputControls.alignment = .center; inputControls.spacing = 2
        composer.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let inputStack = UIStackView(arrangedSubviews: [composer, inputControls, dictationBar])
        inputStack.axis = .vertical
        inputStack.alignment = .fill
        inputCard.addSubview(inputStack); inputStack.translatesAutoresizingMaskIntoConstraints = false
        dictationBar.isHidden = true
        dictationBar.onCancel = { [weak self] in self?.cancelDictation() }
        dictationBar.onStop = { [weak self] in self?.stopRecording(discard: false) }
        dictationBar.onRetry = { [weak self] in self?.transcribeDictation() }
        composerHeight = composer.heightAnchor.constraint(equalToConstant: 44)
        composerHeight?.isActive = true
        view.addSubview(inputCard); inputCard.translatesAutoresizingMaskIntoConstraints = false
        // The text occupies the full first row. Buttons never compete with it
        // for width; voice retains the existing origin/capability gates.
        let inputTrailing: NSLayoutConstraint
        inputTrailing = inputCard.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -14)
        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 4),
            header.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            header.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            header.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
            headerStack.leadingAnchor.constraint(equalTo: header.leadingAnchor),
            headerStack.trailingAnchor.constraint(equalTo: header.trailingAnchor),
            headerStack.topAnchor.constraint(equalTo: header.topAnchor),
            headerStack.bottomAnchor.constraint(equalTo: header.bottomAnchor),
            scroll.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 8),
            scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: appearance.isApprovedReference ? 16 : 18),
            scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: appearance.isApprovedReference ? -16 : -18),
            scroll.bottomAnchor.constraint(equalTo: statusRow.topAnchor, constant: -6),
            statusRow.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            statusRow.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
            statusRow.bottomAnchor.constraint(equalTo: inputCard.topAnchor, constant: -8),
            inputCard.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: appearance.isApprovedReference ? 16 : 14),
            inputTrailing,
            inputCard.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -8),
            inputStack.topAnchor.constraint(equalTo: inputCard.topAnchor, constant: 6),
            inputStack.leadingAnchor.constraint(equalTo: inputCard.leadingAnchor, constant: 6),
            inputStack.trailingAnchor.constraint(equalTo: inputCard.trailingAnchor, constant: -6),
            inputStack.bottomAnchor.constraint(equalTo: inputCard.bottomAnchor, constant: -6),
            sendButton.widthAnchor.constraint(equalToConstant: 44), sendButton.heightAnchor.constraint(equalToConstant: 44),
            messagesStack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            messagesStack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 16),
            messagesStack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -16),
            messagesStack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            messagesStack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
        ])
        newMessagesButton.setTitle(NSLocalizedString("chat.messages.new", comment: ""), for: .normal)
        newMessagesButton.titleLabel?.font = .preferredFont(forTextStyle: .callout)
        newMessagesButton.backgroundColor = .secondarySystemBackground
        newMessagesButton.layer.cornerRadius = 16
        newMessagesButton.accessibilityIdentifier = "chat-new-messages"
        newMessagesButton.addTarget(self, action: #selector(showNewestMessages), for: .touchUpInside)
        newMessagesButton.isHidden = true
        view.addSubview(newMessagesButton)
        newMessagesButton.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            newMessagesButton.trailingAnchor.constraint(equalTo: scroll.trailingAnchor, constant: -4),
            newMessagesButton.bottomAnchor.constraint(equalTo: scroll.bottomAnchor, constant: -4),
            newMessagesButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])
        statusLabel.text = appearance.isApprovedReference ? nil : NSLocalizedString("chat.disclaimer", comment: "")
        updateComposerControls()
        renderMessages()
    }
    private func iconButton(_ symbol: String, title: String, action: Selector) -> UIButton {
        let button = UIButton(type: .system)
        button.setImage(UIImage(systemName: symbol), for: .normal)
        button.setTitle(title.isEmpty ? nil : " " + title, for: .normal)
        button.titleLabel?.font = .preferredFont(forTextStyle: .subheadline)
        button.titleLabel?.adjustsFontForContentSizeCategory = true
        button.tintColor = UIColor(red: 0.2, green: 0.36, blue: 0.27, alpha: 1)
        button.addTarget(self, action: action, for: .touchUpInside)
        button.accessibilityLabel = title
        return button
    }
    private func load() async {
        guard isCurrentOwner else { return }
        do {
            async let caps = api.chatCapabilities()
            async let recent = api.chatConversations()
            capabilities = try await caps
            orbButton.isEnabled = Self.voiceClientEnabled && capabilities?.voiceMode?.available == true
            agataVoiceAvailable = orbButton.isEnabled
            updateHeaderVoice()
            guard isCurrentOwner else { return }
            fileButton.isEnabled = (capabilities?.attachments.available ?? false)
            voiceButton.isEnabled = capabilities?.voice.available ?? true
            updateComposerControls()
            conversations = try await recent
            guard isCurrentOwner, !Task.isCancelled else { return }
            hasLoadedChat = true
            if pendingNewVoice {
                pendingNewVoice = false
                beginNewVoiceConversation()
                return
            }
            if let selected = outbox?.selectedConversationId,
               let conversation = conversations.first(where: { $0.id == selected }) {
                await open(conversation)
            } else if let first = conversations.first {
                await open(first)
            } else {
                showWelcome()
            }
            #if DEBUG
            onOfflinePreviewLoaded?()
            offlinePreviewReady = onOfflinePreviewLoaded != nil
            #endif
        } catch { if !Task.isCancelled, isCurrentOwner { showError(error) } }
    }
    /// `reportFailure: false` keeps a voice end status (with its code) on screen: a failed
    /// background history refresh must not replace it with a generic "Could not connect".
    private func refreshVisibleConversation(reportFailure: Bool = true) async {
        guard let conversation = currentConversation, isCurrentOwner else { return }
        do {
            let page = try await api.chatMessages(conversationId: conversation.id)
            guard !Task.isCancelled, isCurrentOwner, currentConversation?.id == conversation.id else { return }
            // Rebuilding self-sizing message views can need another layout pass.
            captureReadingPosition()
            messages = ChatOutbox.merge(messages, page.messages)
            renderMessages()
            view.setNeedsLayout()
            scheduleReadingRestore()
            updatePolling()
        } catch {
            if reportFailure, !Task.isCancelled, isCurrentOwner {
                statusLabel.text = NSLocalizedString("chat.error.network", comment: "")
            }
        }
    }
    /// 024: `assistant.case.updated` only asks to re-read the open conversation through the
    /// normal authenticated history API. The existing assistant row (same messageId) is
    /// replaced in place and its action card is drawn by the usual renderer — no new screen,
    /// no auto-Start, no voice caption, no client speech. Failures are logged and skipped:
    /// no alert, no status text over the running voice, the conversation keeps going.
    private func refreshAssistantCase(_ update: ChatHintFoxCaseUpdate) async {
        let log = hintFoxVoice.deps.stageLog
        guard isCurrentOwner, let conversation = currentConversation,
              conversation.id.lowercased() == update.conversationId else {
            log.record("case.skipped", "check=case.otherConversation"); return
        }
        let token: Int
        switch hintFoxCases.accept(update) {
        case .refresh(let value): token = value
        case .duplicate: log.record("case.skipped", "check=case.duplicate generation=\(update.generation)"); return
        case .stale: log.record("case.skipped", "check=case.staleGeneration generation=\(update.generation)"); return
        }
        var incoming: [ChatMessage]
        do {
            incoming = try await api.chatMessages(conversationId: conversation.id).messages
            if !incoming.contains(where: { $0.id.lowercased() == update.messageId }) {
                // Older than the first page: read just that message of this conversation.
                let single = try await api.chatMessage(conversationId: conversation.id, messageId: update.messageId)
                guard single.id.lowercased() == update.messageId, single.role == "assistant",
                      single.conversationId.lowercased() == update.conversationId else {
                    log.record("case.skipped", "check=case.foreignMessage")
                    hintFoxCases.finished(update, success: false)
                    return
                }
                incoming.append(single)
            }
        } catch {
            log.record("case.refresh.failed", "generation=\(update.generation)")
            hintFoxCases.finished(update, success: false)
            return
        }
        guard !Task.isCancelled, isCurrentOwner, currentConversation?.id == conversation.id,
              hintFoxCases.isLatest(token) else {
            // A newer refresh (or another conversation) owns the screen; this result is not applied.
            hintFoxCases.finished(update, success: true)
            log.record("case.skipped", "check=case.superseded generation=\(update.generation)")
            return
        }
        // Only rows of this conversation; nothing from the payload is shown.
        incoming = incoming.filter { $0.conversationId.lowercased() == update.conversationId }
        captureReadingPosition()
        messages = ChatOutbox.merge(messages, incoming)
        hintFoxCases.finished(update, success: true)
        log.record("case.refreshed", "state=\(update.state) generation=\(update.generation)")
        renderMessages()
        view.setNeedsLayout()
        scheduleReadingRestore()
        updatePolling()
    }
    private func restoreScrollPosition(_ position: CGPoint) {
        let minY = -scroll.adjustedContentInset.top
        let maxY = max(minY, scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height)
        scroll.setContentOffset(CGPoint(x: 0, y: min(maxY, max(minY, position.y))), animated: false)
    }
    private func cancelReadingRestore() {
        readingRestoreGeneration += 1
        readingRestoreScheduled = false
        pendingScrollRestore = nil
        restoredReadingLayout = nil
        readingMessageAnchor = nil
    }
    private func captureReadingPosition() {
        guard readingMessageAnchor == nil else { return }
        let position = pendingScrollRestore ?? scroll.contentOffset
        // Capture against the OLD rows, before replacing messages or their views.
        // Resume/refresh and streaming must preserve the same message-relative anchor.
        if let row = messagesStack.arrangedSubviews.first(where: {
            $0.accessibilityIdentifier?.hasPrefix("chat-message-row-") == true &&
            $0.convert(.zero, to: scroll).y + $0.bounds.height > position.y
        }), let id = row.accessibilityIdentifier {
            readingMessageAnchor = (id, row.convert(.zero, to: scroll).y - position.y)
        }
        pendingScrollRestore = position
        restoredReadingLayout = nil
    }
    private func scheduleReadingRestore() {
        guard pendingScrollRestore != nil, !readingRestoreScheduled else { return }
        readingRestoreScheduled = true
        let generation = readingRestoreGeneration
        DispatchQueue.main.async { [weak self] in
            guard let self, self.readingRestoreGeneration == generation else { return }
            guard self.isCurrentOwner, self.viewIfLoaded?.window != nil,
                  let savedPosition = self.pendingScrollRestore else {
                self.readingRestoreScheduled = false
                return
            }
            guard !self.scroll.isDragging, !self.scroll.isDecelerating else {
                self.cancelReadingRestore()
                return
            }
            // A child's width measurement can invalidate intrinsic height AFTER
            // viewDidLayoutSubviews. Consume the anchor only on stable geometry
            // across layout turns, not on the first (possibly provisional) pass.
            self.view.layoutIfNeeded()
            self.messagesStack.layoutIfNeeded()
            self.scroll.layoutIfNeeded()
            let layout = ReadingLayout(content: self.scroll.contentSize, viewport: self.scroll.bounds.size,
                insets: self.scroll.adjustedContentInset, composerHeight: self.composer.bounds.height)
            let anchorY = self.readingMessageAnchor.flatMap { anchor in
                self.messagesStack.arrangedSubviews.first { $0.accessibilityIdentifier == anchor.id }
                    .map { $0.convert(.zero, to: self.scroll).y - anchor.offset }
            }
            self.restoreScrollPosition(CGPoint(x: 0, y: anchorY ?? savedPosition.y))
            self.readingRestoreScheduled = false
            if self.restoredReadingLayout == layout {
                self.pendingScrollRestore = nil
                self.restoredReadingLayout = nil
                self.readingMessageAnchor = nil
            } else {
                self.restoredReadingLayout = layout
                self.scheduleReadingRestore()
            }
        }
    }
    @objc private func closeChat() {
        attachmentContextID = UUID()
        closeDrawer()
        cancelDictation()
        persistDraft()
        view.endEditing(true)
        onClose?()
    }
    private func showWelcome() {
        attachmentContextID = UUID()
        currentConversation = nil
        messages = []
        hasMoreMessages = false
        renderMessages()
        restoreDraft()
    }
    @objc private func newChat() {
        guard isCurrentOwner else { return }
        closeDrawer()
        cancelDictation()
        persistDraft()
        createNewChat(preservingDraft: false)
    }
    private func createNewChat(preservingDraft: Bool, onCreated: (() -> Void)? = nil) {
        readAloud.stop()
        let draft = composer.text
        let draftAttachments = attachments
        let originDraftKey = currentConversation?.id ?? "_new"
        guard let outbox, !isCreatingConversation, !isUploadingAttachment else { return }
        isCreatingConversation = true
        pendingCreationPreservesDraft = preservingDraft
        let requestId = outbox.beginConversationRequest()
        Task {
            do {
                let conversation = try await api.createChatConversation(requestId: requestId)
                guard isCurrentOwner else { isCreatingConversation = false; return }
                outbox.finishConversationRequest()
                pendingCreationPreservesDraft = false
                retryButton.removeTarget(self, action: #selector(retryPendingConversation), for: .touchUpInside)
                retryButton.isHidden = true
                if !conversations.contains(where: { $0.id == conversation.id }) { conversations.insert(conversation, at: 0) }
                await open(conversation)
                if isCurrentOwner, preservingDraft, currentConversation?.id == conversation.id {
                    composer.text = draft
                    composer.textColor = .label
                    attachments = draftAttachments
                    draftRevision += 1
                    renderAttachmentStatus()
                    if originDraftKey != conversation.id {
                        var saved = outbox.composerDrafts
                        saved.removeValue(forKey: originDraftKey)
                        outbox.composerDrafts = saved
                    }
                }
                if isCurrentOwner { onCreated?() }
            } catch {
                if isCurrentOwner {
                    showError(error)
                    retryButton.removeTarget(self, action: #selector(retryLoad), for: .touchUpInside)
                    retryButton.addTarget(self, action: #selector(retryPendingConversation), for: .touchUpInside)
                }
            }
            isCreatingConversation = false
        }
    }
    @objc private func retryPendingConversation() {
        createNewChat(preservingDraft: pendingCreationPreservesDraft)
    }
    @objc private func openVoiceMode() {
        readAloud.stop()
        guard Self.voiceClientEnabled, capabilities?.voiceMode?.available == true,
              isCurrentOwner, presentedViewController == nil,
              !dictation.isBusy, !isSending, !isUploadingAttachment,
              !CallManager.shared.hasPhoneAudioSession else { return }
        guard let conversation = currentConversation else {
            createNewChat(preservingDraft: true, onCreated: { [weak self] in self?.openVoiceMode() })
            return
        }
        guard !agataVoice.isRunning, !isHintFoxVoiceRunning else { return }
        persistDraft()
        view.endEditing(true)
        let id = conversation.id
        // Retell transport only, over the open chat; the old ChatVoiceViewController remains for rollback.
        agataVoice.start(conversationId: conversation.id,
            validOwner: { [weak self] in
                guard let self else { return false }
                return self.isCurrentOwner && self.currentConversation?.id == id
            })
    }
    /// The header orb (Agata) and the composer orb: first tap turns Agata on, the next one off.
    @objc private func toggleAgataVoice() {
        if agataVoice.isRunning { agataVoice.stop() } else { openVoiceMode() }
    }
    /// 010: the header persona and the right-hand waveform button do the same thing — start or
    /// stop the voice selected in Settings. HintFox runs only its own session (never Agata's,
    /// never a fallback to Agata); without a supported capability its tap only shows the
    /// server's reason and reaches neither network nor microphone. One voice at a time:
    /// Agata left running from before a switch to HintFox is only stopped by the tap.
    @objc private func headerVoiceTapped() {
        #if DEBUG
        voiceTapRouteFixture?(agataHeader.persona)
        #endif
        if agataHeader.persona == .hintFox {
            if agataVoice.isRunning, !isHintFoxVoiceRunning { agataVoice.stop(); return }
            toggleHintFoxVoice(); return
        }
        guard agataHeader.persona == .agata else { return }
        toggleAgataVoice()
    }
    /// Origin/build gate for HintFox (009): the Dev contract only in the Dev app on its Dev
    /// origin; the production owner pilot only in the release app on talkhint.app.
    /// The baseURL is never switched; the server capability is still required.
    private func hintFoxClientEnabled(for contract: ChatHintFoxSessionContract) -> Bool {
        #if DEBUG
        if hintFoxFixtureDependencies != nil { return true }
        #endif
        // Same rule as `ChatHintFoxSessionContract.allowsClient`, spelled out for the source checks.
        return ChatVoiceClientPolicy.currentBuild == contract.clientBuild
            && ChatVoiceClientPolicy.allows(origin: AppConfig.baseURL, build: contract.clientBuild)
    }
    /// The contract the CURRENT capability grants this app, or nil. `available` alone is
    /// never enough: exact v1/development or v2/production/ownerPilot (see `sessionContract`).
    private var hintFoxContract: ChatHintFoxSessionContract? {
        guard capabilities?.hintFoxVoice?.available == true,
              let contract = capabilities?.hintFoxVoice?.sessionContract,
              hintFoxClientEnabled(for: contract) else { return nil }
        return contract
    }
    /// 014: the server announces the direct-start, monthly-postpaid policy.
    private var hintFoxDirectStart: Bool { capabilities?.hintFoxVoice?.supportsDirectStart == true }
    private var hintFoxSupported: Bool { hintFoxContract != nil && hintFoxDirectStart }
    private func toggleHintFoxVoice() {
        if isHintFoxVoiceRunning { hintFoxVoice.stop(reason: "user"); return }
        guard let contract = hintFoxContract else {
            // 010: not allowed by the server — explain with its reason; no network, no microphone.
            guard isCurrentOwner else { return }
            statusLabel.text = hintFoxUnavailableText
            return
        }
        guard hintFoxDirectStart else {
            // 014: an older server still expects the spend dialog. Never fabricate
            // `accepted:true` and never show a fake consent: explain, no network/microphone.
            guard isCurrentOwner else { return }
            statusLabel.text = ChatHintFoxText.refused(ChatHintFoxContract.policyUnsupportedCode)
            return
        }
        guard isCurrentOwner, presentedViewController == nil,
              let conversation = currentConversation else { return }
        // Agata, dictation or a phone call own audio: explain, never start a second voice.
        guard !agataVoice.isRunning, !dictation.isBusy,
              !CallManager.shared.hasPhoneAudioSession else {
            statusLabel.text = ChatHintFoxText.get("audioBusy"); return
        }
        persistDraft()
        view.endEditing(true)
        let id = conversation.id
        hintFoxStarted = true
        // 009: the contract is frozen now, before the first await. A capability refreshed
        // later must still grant exactly this contract, otherwise the snapshot is dead.
        // 014: a refresh that only refuses NEW starts for money keeps it alive.
        hintFoxVoice.tap(conversationId: id, contract: contract,
            valid: { [weak self] in
                guard let self else { return false }
                return self.isCurrentOwner && self.currentConversation?.id == id
                    && SessionStore.shared.chatVoicePersona == .hintFox && self.hintFoxKeepsRunning(contract)
            })
    }
    /// 014: same contract still announced and this build may run it; `available:false`
    /// only for VOICE_MONTHLY_LIMIT_REACHED does not stop the running conversation.
    private func hintFoxKeepsRunning(_ contract: ChatHintFoxSessionContract) -> Bool {
        capabilities?.hintFoxVoice?.keepsRunning(contract) == true && hintFoxClientEnabled(for: contract)
    }
    /// Short text shown when HintFox is tapped without a supported hintFoxVoice:
    /// the monthly limit as a localized line with its code; otherwise the server's
    /// `reason` when present, otherwise the existing "unavailable" line.
    var hintFoxUnavailableText: String {
        let reason = capabilities?.hintFoxVoice?.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if reason == ChatHintFoxContract.monthlyLimitCode { return ChatHintFoxText.refused(reason) }
        return reason.isEmpty ? ChatHintFoxText.get("disabled") : reason
    }
    /// 009: capability reloaded/withdrawn/changed while a HintFox snapshot is alive →
    /// stop at once (local audio first). Never starts or swaps to another version.
    /// 014: a monthly-limit refresh is not a withdrawal: money never stops a running voice.
    private func reconcileHintFoxSnapshot() {
        guard hintFoxStarted, let running = hintFoxVoice.contract, !hintFoxKeepsRunning(running) else { return }
        hintFoxVoice.stop(reason: "user")
    }
    /// Header orb follows the locally chosen voice. Agata keeps the existing voice gates.
    /// 010: HintFox is always tappable at full brightness (header and right-hand button);
    /// without a supported hintFoxVoice the tap only explains why.
    func updateHeaderVoice() {
        let persona = SessionStore.shared.chatVoicePersona
        reconcileHintFoxSnapshot()
        if persona != agataHeader.persona {
            if persona != .hintFox, hintFoxStarted { hintFoxVoice.stop(reason: "persona_changed") }
            agataHeader.setActive(persona == .agata && agataVoice.isRunning)
            agataHeader.setPersona(persona)
        }
        orbButton.isEnabled = persona == .agata
            ? agataVoiceAvailable
            : voiceButtonClientEnabled
        agataHeader.isEnabled = persona == .agata
            ? orbButton.isEnabled
            : true
        agataHeader.voiceAvailable = persona == .agata ? orbButton.isEnabled : hintFoxSupported
    }
    private func makeHintFoxVoice() -> ChatHintFoxInlineVoice {
        var deps: ChatHintFoxDependencies?
        #if DEBUG
        deps = hintFoxFixtureDependencies
        #endif
        let voice = ChatHintFoxInlineVoice(deps: deps ?? .live(api: api))
        voice.onActive = { [weak self] active in
            guard let self, self.agataHeader.persona == .hintFox else { return }
            self.agataHeader.setActive(active)
        }
        voice.onPhase = { [weak self] phase, level in
            guard let self, self.agataHeader.persona == .hintFox else { return }
            self.agataHeader.setVoiceState(phase, level: level)
        }
        voice.onStatus = { [weak self] text in
            guard let self else { return }
            let fallback = self.appearance.isApprovedReference ? nil : NSLocalizedString("chat.disclaimer", comment: "")
            let value = text ?? fallback
            if self.statusLabel.text != value { self.statusLabel.text = value }
            self.agataHeader.accessibilityHint = text
        }
        voice.onPartial = { [weak self] segment, role, text in
            guard let self else { return }
            if self.hintFoxTranscript.partial(segmentId: segment, role: role, text: text) { self.renderMessages() }
        }
        voice.onSaved = { [weak self] line, sessionId in
            guard let self, let conversation = self.currentConversation else { return }
            let message = self.hintFoxTranscript.saved(line, conversationId: conversation.id, sessionId: sessionId)
            self.messages = ChatOutbox.merge(self.messages, [message])
            self.renderMessages()
        }
        voice.onCaseUpdated = { [weak self] update in
            guard let self else { return }
            Task { await self.refreshAssistantCase(update) }
        }
        voice.onEnded = { [weak self] error in
            guard let self else { return }
            if error?.revokesAccess == true {
                // 009: the server withdrew the voice (pilot off, owner-only, upgrade needed).
                // The fox goes inactive until the next normal capability load; no restart.
                // Captions and saved messages stay.
                self.capabilities?.hintFoxVoice = nil
                self.updateHeaderVoice()
            }
            // Unsaved captions are labelled, never shown as saved; history is the source of truth.
            self.hintFoxTranscript.markUnsaved()
            self.renderMessages()
            Task { await self.refreshVisibleConversation(reportFailure: false) }
        }
        return voice
    }
    private func makeAgataVoice() -> ChatAgataInlineVoice {
        let voice = ChatAgataInlineVoice(api: api)
        voice.onActive = { [weak self] active in
            guard let self, self.agataHeader.persona == .agata else { return }
            self.agataHeader.setActive(active)
        }
        voice.onPhase = { [weak self] phase, level in
            guard let self, self.agataHeader.persona == .agata else { return }
            self.agataHeader.setVoiceState(phase, level: level)
        }
        voice.onStatus = { [weak self] text in
            guard let self else { return }
            let fallback = self.appearance.isApprovedReference ? nil : NSLocalizedString("chat.disclaimer", comment: "")
            let value = text ?? fallback
            if self.statusLabel.text != value { self.statusLabel.text = value }
            self.agataHeader.accessibilityHint = text
        }
        voice.onTranscript = { [weak self] in
            guard let self else { return }
            Task { await self.refreshVisibleConversation() }
        }
        return voice
    }

    /// A menu destination is not permission to start a paid Retell session.
    func showAgataMenuConfirmation() {
        guard isCurrentOwner, presentedViewController == nil else { return }
        closeDrawer()
        guard !CallManager.shared.hasPhoneAudioSession else {
            statusLabel.text = NSLocalizedString("chat.voice.call_busy", comment: "")
            return
        }
        let alert = UIAlertController(title: NSLocalizedString("chat.agata", comment: ""),
            message: NSLocalizedString("agenda.agata.confirm", comment: ""), preferredStyle: .alert)
        alert.view.accessibilityIdentifier = "chat-agata-confirmation"
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
        alert.addAction(UIAlertAction(title: NSLocalizedString("agenda.agata.start", comment: ""), style: .default) { [weak self, weak alert] _ in
            // Recheck the existing owner/capability/audio/admission guards at Start.
            alert?.dismiss(animated: true) { [weak self] in self?.openVoiceMode() }
        })
        present(alert, animated: true)
    }

    private func openDeviceAgenda(_ kind: ChatAgendaKind) {
        guard isCurrentOwner, navigationController != nil else { return }
        closeDrawer()
        persistDraft()
        let controller = ChatDeviceAgendaViewController(kind: kind, api: api,
            validOwner: { [weak self] in self?.isCurrentOwner == true })
        navigationController?.pushViewController(controller, animated: true)
    }

    /// Main-screen voice always starts a NEW conversation. In-chat Orb keeps this one.
    func beginNewVoiceConversation() {
        guard isCurrentOwner, !CallManager.shared.hasPhoneAudioSession else { return }
        guard hasLoadedChat else { pendingNewVoice = true; return }
        guard Self.voiceClientEnabled, capabilities?.voiceMode?.available == true,
              presentedViewController == nil, !dictation.isBusy, !isSending, !isUploadingAttachment else { return }
        createNewChat(preservingDraft: false, onCreated: { [weak self] in self?.openVoiceMode() })
    }

    private func sendVoiceTurn(text: String, requestID: UUID, conversationID: String) async throws -> ChatMessagePair {
        guard Self.voiceClientEnabled, capabilities?.voiceMode?.available == true,
              isCurrentOwner, currentConversation?.id == conversationID,
              let outbox else { throw APIError.decoding }
        let pending = outbox.pendingSends.first(where: { $0.id == requestID })
            ?? outbox.enqueue(conversationId: conversationID, text: text,
                              attachmentIds: attachments.map(\.id),
                              language: String((Bundle.main.preferredLocalizations.first ?? "en").prefix(2)),
                              requestId: requestID, mode: "voice")
        // Capture context once, before first send. Ambiguous retries reuse the same payload.
        if pending.state == .pending {
            let context = ChatPhoneContextCollector.isRelevant(text) ? await phoneContext.collect() : nil
            guard isCurrentOwner, currentConversation?.id == conversationID else { throw APIError.decoding }
            outbox.setContext(context, for: pending.id)
        }
        outbox.setState(.sending, for: pending.id)
        let saved = outbox.pendingSends.first(where: { $0.id == pending.id }) ?? pending
        do {
            let pair = try await api.sendChatMessage(conversationId: conversationID, requestId: saved.id,
                text: saved.text, attachmentIds: saved.attachmentIds, language: saved.language,
                context: saved.context, mode: saved.mode)
            guard isCurrentOwner, currentConversation?.id == conversationID else { throw APIError.decoding }
            outbox.remove(saved.id)
            messages = ChatOutbox.merge(messages, [pair.message] + (pair.reply.map { [$0] } ?? []))
            // Only attachments actually sent by this turn are removed from the draft.
            attachments.removeAll { saved.attachmentIds.contains($0.id) }
            persistDraft()
            return pair
        } catch {
            outbox.setState(.uncertain, for: pending.id)
            throw error
        }
    }
    private func open(_ conversation: ChatConversation) async {
        readAloud.stop()
        guard isCurrentOwner else { return }
        if currentConversation?.id != conversation.id && isUploadingAttachment {
            statusLabel.text = NSLocalizedString("chat.file.uploading", comment: "")
            return
        }
        if currentConversation?.id != conversation.id {
            cancelDictation()
            persistDraft()
            attachmentRetry = nil
            fileButton.isEnabled = (capabilities?.attachments.available ?? false)
            retryButton.isHidden = true
        }
        let changedConversation = currentConversation?.id != conversation.id
        // Text typed while the first conversation was still loading belongs to "_new";
        // keep it on screen instead of replacing it with the placeholder.
        let unopenedDraft = currentConversation == nil && hasRestoredComposer ? (text: draftText, files: attachments) : nil
        attachmentContextID = UUID()
        currentConversation = conversation
        if changedConversation {
            draftRevision += 1
            restoreDraft()
            if let unopenedDraft, !unopenedDraft.text.isEmpty || !unopenedDraft.files.isEmpty,
               draftText.isEmpty, attachments.isEmpty, let outbox {
                composer.text = unopenedDraft.text
                composer.textColor = unopenedDraft.text.isEmpty ? .secondaryLabel : .label
                attachments = unopenedDraft.files
                renderAttachmentStatus()
                persistDraft()
                var saved = outbox.composerDrafts
                saved.removeValue(forKey: "_new")
                outbox.composerDrafts = saved
            }
        }
        outbox?.selectedConversationId = conversation.id
        do {
            let page = try await api.chatMessages(conversationId: conversation.id)
            guard isCurrentOwner, currentConversation?.id == conversation.id else { return }
            messages = ChatOutbox.merge([], page.messages)
            hasMoreMessages = page.hasMore
            loadAttachmentMetadata(in: page.messages, conversationId: conversation.id)
            renderMessages()
            updatePolling()
            await recoverOutbox()
        } catch { if !Task.isCancelled, isCurrentOwner, currentConversation?.id == conversation.id { showError(error) } }
    }
    private func displayTitle(_ conversation: ChatConversation) -> String {
        ChatConversationTitle.display(conversation.title)
    }
    @objc private func closeDrawer() {
        let wasOpen = drawer != nil
        drawer?.removeFromSuperview()
        drawer = nil
        if wasOpen, viewIfLoaded?.window != nil {
            UIAccessibility.post(notification: .screenChanged, argument: drawerMenuButton)
        }
    }
    @objc private func toggleDrawer() {
        if drawer != nil { closeDrawer(); return }
        cancelDictation()
        view.endEditing(true)
        let overlay = UIView()
        overlay.accessibilityIdentifier = "chat-drawer"
        overlay.accessibilityViewIsModal = true
        overlay.translatesAutoresizingMaskIntoConstraints = false
        let dim = UIButton(type: .custom)
        dim.backgroundColor = UIColor.black.withAlphaComponent(0.2)
        dim.accessibilityLabel = NSLocalizedString("chat.close", comment: "")
        dim.accessibilityIdentifier = "chat-drawer-dismiss"
        dim.addTarget(self, action: #selector(closeDrawer), for: .touchUpInside)
        dim.translatesAutoresizingMaskIntoConstraints = false
        overlay.addSubview(dim)
        let panel = UIView(); panel.backgroundColor = .systemBackground
        panel.accessibilityIdentifier = "chat-drawer-panel"
        let swipe = UISwipeGestureRecognizer(target: self, action: #selector(closeDrawer))
        swipe.direction = .left
        panel.addGestureRecognizer(swipe)
        panel.translatesAutoresizingMaskIntoConstraints = false
        let menuScroll = UIScrollView()
        menuScroll.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(menuScroll)
        let list = UIStackView(); list.axis = .vertical; list.spacing = 6
        let title = UILabel(); title.text = NSLocalizedString("chat.screen.title", comment: ""); title.font = .preferredFont(forTextStyle: .headline)
        title.adjustsFontForContentSizeCategory = true
        list.addArrangedSubview(title)
        let create = ChatDrawerButton(title: NSLocalizedString("chat.new", comment: ""), symbol: "square.and.pencil")
        create.backgroundColor = UIColor.systemGreen.withAlphaComponent(0.1)
        create.layer.cornerRadius = 12
        create.accessibilityIdentifier = "chat-new"
        create.contentHorizontalAlignment = .leading; create.addTarget(self, action: #selector(newChat), for: .touchUpInside); list.addArrangedSubview(create)
        for (key, symbol, kind) in [("chat.calendar", "calendar", ChatAgendaKind.calendar),
                                    ("chat.tasks", "checklist", ChatAgendaKind.reminders)] {
            let item = ChatDrawerButton(title: NSLocalizedString(key, comment: ""), symbol: symbol)
            item.accessibilityIdentifier = key
            item.addAction(UIAction { [weak self] _ in self?.openDeviceAgenda(kind) }, for: .touchUpInside)
            list.addArrangedSubview(item)
        }
        let agata = ChatDrawerButton(title: NSLocalizedString("chat.agata", comment: ""), symbol: "waveform")
        agata.accessibilityIdentifier = "chat-agata"
        agata.isEnabled = Self.voiceClientEnabled && capabilities?.voiceMode?.available == true
        agata.addAction(UIAction { [weak self] _ in self?.showAgataMenuConfirmation() }, for: .touchUpInside)
        let note = UILabel()
        note.text = NSLocalizedString("chat.futureNote", comment: "")
        note.textColor = .secondaryLabel
        note.font = .preferredFont(forTextStyle: .footnote)
        note.adjustsFontForContentSizeCategory = true
        note.numberOfLines = 0
        note.accessibilityIdentifier = "chat-unavailable-note"
        let tables = ChatDrawerButton(title: NSLocalizedString("chat.tables.title", comment: ""), symbol: "tablecells")
        tables.accessibilityIdentifier = "chat-tables"
        tables.contentHorizontalAlignment = .leading
        tables.isEnabled = capabilities?.tables?.available == true
        tables.addAction(UIAction { [weak self] _ in self?.openTables() }, for: .touchUpInside)
        let unavailableGroup = UIStackView()
        unavailableGroup.axis = .vertical
        unavailableGroup.spacing = 6
        unavailableGroup.accessibilityIdentifier = "chat-unavailable-group"
        unavailableGroup.addArrangedSubview(note)
        if agata.isEnabled { list.addArrangedSubview(agata) }
        else {
            agata.accessibilityHint = NSLocalizedString("chat.coming", comment: "")
            unavailableGroup.addArrangedSubview(agata)
        }
        if tables.isEnabled {
            list.addArrangedSubview(tables)
        } else {
            tables.accessibilityHint = NSLocalizedString("chat.coming", comment: "")
            unavailableGroup.addArrangedSubview(tables)
        }
        func unavailable(_ key: String, _ symbol: String) {
            let item = ChatDrawerButton(title: NSLocalizedString(key, comment: ""), symbol: symbol)
            item.isEnabled = false
            item.accessibilityHint = NSLocalizedString("chat.coming", comment: "")
            item.accessibilityIdentifier = key
            unavailableGroup.addArrangedSubview(item)
        }
        // Menu destinations are not authorization to connect Calendar/Mail.
        for (key, symbol) in [("chat.notebook", "note.text"), ("chat.contacts", "person.crop.circle"),
                              ("chat.files", "folder"), ("chat.mail", "envelope"),
                              ("chat.connections", "link")] { unavailable(key, symbol) }
        for (key, symbol) in [("chat.card", "person.crop.rectangle"), ("chat.tariff", "creditcard"),
                              ("chat.help", "questionmark.circle"), ("chat.about", "info.circle")] { unavailable(key, symbol) }
        list.addArrangedSubview(unavailableGroup)
        let recentGroup = UIStackView()
        recentGroup.axis = .vertical
        recentGroup.spacing = 6
        recentGroup.accessibilityIdentifier = "chat-recent-group"
        let recent = UILabel()
        recent.text = NSLocalizedString("chat.recent", comment: "")
        recent.font = .preferredFont(forTextStyle: .footnote)
        recent.adjustsFontForContentSizeCategory = true
        recent.textColor = .secondaryLabel
        recentGroup.addArrangedSubview(recent)
        for conversation in conversations {
            let item = ChatDrawerButton(title: displayTitle(conversation), symbol: "bubble.left")
            item.titleLabel?.numberOfLines = 2
            item.addAction(UIAction { [weak self] _ in
                guard let self else { return }
                self.closeDrawer()
                Task { await self.open(conversation) }
            }, for: .touchUpInside)
            recentGroup.addArrangedSubview(item)
        }
        list.addArrangedSubview(recentGroup)
        let settings = ChatDrawerButton(title: NSLocalizedString("chat.settings", comment: ""), symbol: "gearshape")
        settings.accessibilityIdentifier = "chat-settings"
        settings.contentHorizontalAlignment = .leading
        settings.addTarget(self, action: #selector(openSettings), for: .touchUpInside)
        settings.titleLabel?.font = .preferredFont(forTextStyle: .body)
        settings.titleLabel?.adjustsFontForContentSizeCategory = true
        settings.titleLabel?.numberOfLines = 0
        settings.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(settings)
        let close = ChatDrawerButton(title: NSLocalizedString("chat.close", comment: ""), symbol: "xmark")
        close.accessibilityIdentifier = "chat-drawer-close"
        close.addTarget(self, action: #selector(closeDrawer), for: .touchUpInside); list.addArrangedSubview(close)
        for case let item as UIButton in list.arrangedSubviews {
            item.titleLabel?.font = .preferredFont(forTextStyle: .body)
            item.titleLabel?.adjustsFontForContentSizeCategory = true
            item.titleLabel?.numberOfLines = 0
            item.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        }
        list.translatesAutoresizingMaskIntoConstraints = false
        menuScroll.addSubview(list)
        overlay.addSubview(panel)
        view.addSubview(overlay)
        drawer = overlay
        let preferredWidth = panel.widthAnchor.constraint(equalToConstant: 320)
        preferredWidth.priority = .defaultHigh
        NSLayoutConstraint.activate([
            overlay.leadingAnchor.constraint(equalTo: view.leadingAnchor), overlay.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            overlay.topAnchor.constraint(equalTo: view.topAnchor), overlay.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            dim.leadingAnchor.constraint(equalTo: overlay.leadingAnchor), dim.trailingAnchor.constraint(equalTo: overlay.trailingAnchor),
            dim.topAnchor.constraint(equalTo: overlay.topAnchor), dim.bottomAnchor.constraint(equalTo: overlay.bottomAnchor),
            panel.leadingAnchor.constraint(equalTo: overlay.leadingAnchor), panel.topAnchor.constraint(equalTo: overlay.topAnchor),
            panel.bottomAnchor.constraint(equalTo: overlay.bottomAnchor),
            preferredWidth,
            panel.widthAnchor.constraint(lessThanOrEqualTo: overlay.widthAnchor, multiplier: 0.88),
            menuScroll.leadingAnchor.constraint(equalTo: panel.leadingAnchor), menuScroll.trailingAnchor.constraint(equalTo: panel.trailingAnchor),
            menuScroll.topAnchor.constraint(equalTo: panel.safeAreaLayoutGuide.topAnchor), menuScroll.bottomAnchor.constraint(equalTo: settings.topAnchor, constant: -8),
            settings.leadingAnchor.constraint(equalTo: panel.leadingAnchor, constant: 16),
            settings.trailingAnchor.constraint(equalTo: panel.trailingAnchor, constant: -16),
            settings.bottomAnchor.constraint(equalTo: panel.safeAreaLayoutGuide.bottomAnchor, constant: -8),
            settings.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            list.topAnchor.constraint(equalTo: menuScroll.contentLayoutGuide.topAnchor, constant: 16),
            list.bottomAnchor.constraint(equalTo: menuScroll.contentLayoutGuide.bottomAnchor, constant: -16),
            list.leadingAnchor.constraint(equalTo: menuScroll.contentLayoutGuide.leadingAnchor, constant: 16),
            list.trailingAnchor.constraint(equalTo: menuScroll.contentLayoutGuide.trailingAnchor, constant: -16),
            list.widthAnchor.constraint(equalTo: menuScroll.frameLayoutGuide.widthAnchor, constant: -32),
        ])
        panel.transform = CGAffineTransform(translationX: -320, y: 0); panel.alpha = 0
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.28, delay: 0, usingSpringWithDamping: 0.88, initialSpringVelocity: 0.2) { panel.transform = .identity; panel.alpha = 1 }
        UIAccessibility.post(notification: .screenChanged, argument: create)
    }
    @objc private func openSettings() {
        guard isCurrentOwner else { return }
        closeDrawer()
        navigationController?.pushViewController(SettingsViewController(api: api), animated: true)
    }
    private func showError(_ error: Error) {
        let message: String
        if let apiError = error as? APIError, case .http(_, let code) = apiError {
            switch code {
            case "MODEL_UNAVAILABLE": message = NSLocalizedString("chat.error.modelUnavailable", comment: "")
            case "ATTACHMENTS_UNAVAILABLE": message = NSLocalizedString("chat.error.attachmentsUnavailable", comment: "")
            case "GENERATION_INTERRUPTED": message = NSLocalizedString("chat.error.interrupted", comment: "")
            case "CHAT_BUSY": message = NSLocalizedString("chat.error.busy", comment: "")
            default: message = code.isEmpty ? NSLocalizedString("chat.error.network", comment: "") : code
            }
        } else {
            message = NSLocalizedString("chat.error.network", comment: "")
        }
        statusLabel.text = message
        statusLabel.textColor = UIColor.systemRed
        retryButton.removeTarget(self, action: #selector(retryUploadAttachment), for: .touchUpInside)
        retryButton.removeTarget(self, action: #selector(retryLoad), for: .touchUpInside)
        retryButton.setTitle(NSLocalizedString("chat.retry", comment: ""), for: .normal)
        retryButton.addTarget(self, action: #selector(retryLoad), for: .touchUpInside)
        retryButton.isHidden = false
        statusLabel.accessibilityHint = NSLocalizedString("chat.error.network", comment: "")
    }
    @objc private func retryLoad() { Task { await load() } }
    private func renderMessages() {
        let shouldStickToBottom = pendingScrollRestore == nil &&
            scroll.contentOffset.y + scroll.bounds.height >= scroll.contentSize.height - 80
        if !shouldStickToBottom { captureReadingPosition() }
        messagesStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        // Live HintFox captions follow the saved history; they are never sent or persisted here.
        hintFoxTranscript.reconcile(with: messages)
        let shown = messages + (currentConversation.map {
            hintFoxTranscript.liveMessages(conversationId: $0.id, after: messages.last?.sequence ?? 0)
        } ?? [])
        if shown.isEmpty {
            let welcome = UILabel(); welcome.text = NSLocalizedString("chat.welcome", comment: "")
            welcome.font = .preferredFont(forTextStyle: .title2); welcome.numberOfLines = 0; welcome.textAlignment = .center
            welcome.textColor = .label
            messagesStack.addArrangedSubview(UIView()); messagesStack.addArrangedSubview(welcome); return
        }
        if appearance.isApprovedReference {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            let date = formatter.date(from: shown[0].createdAt) ?? ISO8601DateFormatter().date(from: shown[0].createdAt)
            if let date {
                let dateLabel = UILabel()
                let local = DateFormatter()
                local.locale = Locale(identifier: Bundle.main.preferredLocalizations.first ?? Locale.current.identifier)
                local.doesRelativeDateFormatting = true
                local.dateStyle = .medium
                local.timeStyle = .short
                dateLabel.text = local.string(from: date)
                dateLabel.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .systemFont(ofSize: 13))
                dateLabel.adjustsFontForContentSizeCategory = true
                dateLabel.textColor = .secondaryLabel
                dateLabel.textAlignment = .center
                dateLabel.accessibilityIdentifier = "chat-date"
                messagesStack.addArrangedSubview(dateLabel)
            }
        }
        // Consecutive HintFox voice segments of one speaker read as a single bubble.
        for group in ChatHintFoxTranscript.bubbles(shown) {
            let message = group.message
            let bubble = UIView()
            bubble.layer.cornerRadius = appearance.bubbleRadius; bubble.layer.masksToBounds = true
            bubble.layer.cornerCurve = .continuous
            let isUser = message.role == "user"
            bubble.backgroundColor = appearance.bubbleColor(isUser: isUser)
            let content = UIStackView()
            content.axis = .vertical; content.spacing = 7
            content.translatesAutoresizingMaskIntoConstraints = false
            bubble.addSubview(content)
            NSLayoutConstraint.activate([
                content.topAnchor.constraint(equalTo: bubble.topAnchor, constant: appearance.bubbleVerticalInset),
                content.leadingAnchor.constraint(equalTo: bubble.leadingAnchor, constant: appearance.bubbleInset),
                content.trailingAnchor.constraint(equalTo: bubble.trailingAnchor, constant: -appearance.bubbleInset),
                content.bottomAnchor.constraint(equalTo: bubble.bottomAnchor, constant: -appearance.bubbleVerticalInset),
            ])
            if !message.text.isEmpty {
                let text = ChatMessageTextView(text: message.text, font: appearance.messageFont,
                                               markdown: message.role == "assistant")
                content.addArrangedSubview(text)
                if !isUser, !message.status.hasPrefix("voice_") {
                    // Read-aloud works per server message id; a joined bubble would read only one part.
                    addMessageControls(message, to: content, readAloud: group.parts == 1)
                }
            }
            if ChatHintFoxTranscript.isHintFoxVoice(message) {
                let icon = UIImageView(image: UIImage(systemName: "waveform"))
                icon.preferredSymbolConfiguration = UIImage.SymbolConfiguration(textStyle: .caption2)
                icon.tintColor = .secondaryLabel
                icon.contentMode = .left
                icon.isAccessibilityElement = false
                icon.accessibilityIdentifier = "chat-hintfox-voice-icon-\(message.id)"
                content.addArrangedSubview(icon)
            }
            if let key = ChatHintFoxTranscript.noteKey(for: message) {
                // Only exceptional states (not saved / interrupted) keep a short note.
                let note = UILabel()
                note.text = ChatHintFoxText.get(key)
                note.font = .preferredFont(forTextStyle: .caption2)
                note.adjustsFontForContentSizeCategory = true
                note.textColor = .secondaryLabel
                note.numberOfLines = 0
                note.accessibilityIdentifier = "chat-hintfox-note-\(message.id)"
                content.addArrangedSubview(note)
            }
            if let event = message.event {
                let details = UIButton(type: .system)
                details.setTitle(NSLocalizedString("chat.result.details", comment: ""), for: .normal)
                details.contentHorizontalAlignment = .leading
                details.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
                details.addAction(UIAction { [weak self] _ in
                    guard let self, self.isCurrentOwner else { return }
                    Task {
                        do {
                            let text = try await self.api.chatResultDetails(path: event.sourcePath)
                            guard self.isCurrentOwner else { return }
                            let screen = UIViewController()
                            screen.title = NSLocalizedString("chat.result.details", comment: "")
                            let body = UITextView()
                            body.isEditable = false
                            body.font = .preferredFont(forTextStyle: .body)
                            body.text = text
                            body.backgroundColor = .systemBackground
                            screen.view = body
                            self.navigationController?.pushViewController(screen, animated: true)
                        } catch { self.showError(error) }
                    }
                }, for: .touchUpInside)
                content.addArrangedSubview(details)
                if event.kind == "call_result" {
                    let followup = UIButton(type: .system)
                    followup.setTitle(NSLocalizedString("chat.result.followup", comment: ""), for: .normal)
                    followup.contentHorizontalAlignment = .leading
                    followup.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
                    followup.addAction(UIAction { [weak self] _ in
                        guard let self, self.isCurrentOwner else { return }
                        let alert = UIAlertController(title: NSLocalizedString("chat.result.followup", comment: ""),
                                                      message: NSLocalizedString("chat.result.notCalendar", comment: ""),
                                                      preferredStyle: .alert)
                        alert.addTextField { $0.text = message.text.components(separatedBy: "\n").last }
                        alert.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
                        alert.addAction(UIAlertAction(title: NSLocalizedString("chat.result.save", comment: ""), style: .default) { [weak self] _ in
                            guard let self, let text = alert.textFields?.first?.text, !text.isEmpty else { return }
                            Task {
                                do {
                                    try await self.api.saveChatFollowup(conversationId: message.conversationId, taskId: event.taskId, text: text)
                                    let page = try await self.api.chatMessages(conversationId: message.conversationId)
                                    guard self.isCurrentOwner, self.currentConversation?.id == message.conversationId else { return }
                                    self.messages = ChatOutbox.merge(self.messages, page.messages)
                                    self.renderMessages()
                                } catch { self.showError(error) }
                            }
                        })
                        self.present(alert, animated: true)
                    }, for: .touchUpInside)
                    content.addArrangedSubview(followup)
                }
            }
            if !isUser, message.status == "queued" || message.status == "generating" {
                let progress = UILabel()
                progress.text = NSLocalizedString(message.status == "queued" ? "chat.reply.queued" : "chat.reply.generating", comment: "")
                progress.font = .preferredFont(forTextStyle: .caption1)
                progress.textColor = .secondaryLabel
                progress.numberOfLines = 0
                progress.accessibilityIdentifier = "chat-reply-progress-\(message.id)"
                content.addArrangedSubview(progress)
            }
            for attachmentId in message.attachmentIds {
                let file = UIButton(type: .system)
                let filename = attachmentCache[attachmentId]?.name ?? NSLocalizedString("chat.attachment.label", comment: "")
                file.setTitle(filename, for: .normal)
                file.setImage(UIImage(systemName: "doc"), for: .normal)
                file.tintColor = UIColor(red: 0.34, green: 0.48, blue: 0.39, alpha: 1)
                file.contentHorizontalAlignment = .leading
                file.titleLabel?.font = .preferredFont(forTextStyle: .footnote)
                file.accessibilityLabel = filename
                file.addAction(UIAction { [weak self] _ in self?.openAttachment(id: attachmentId) }, for: .touchUpInside)
                content.addArrangedSubview(file)
            }
            let row = UIStackView(arrangedSubviews: isUser ? [UIView(), bubble] : [bubble, UIView()])
            row.axis = .horizontal; row.alignment = .top; row.spacing = 4
            row.accessibilityIdentifier = "chat-message-row-\(message.id)"
            if !content.arrangedSubviews.isEmpty { messagesStack.addArrangedSubview(row) }
            // The bubble and the scroll view only share an ancestor once the row is in the
            // stack; activating this earlier throws NSGenericException ("no common ancestor").
            if !content.arrangedSubviews.isEmpty {
                if isUser {
                    bubble.widthAnchor.constraint(lessThanOrEqualTo: scroll.frameLayoutGuide.widthAnchor,
                                                  multiplier: 0.85).isActive = true
                } else {
                    bubble.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor,
                                                  multiplier: 0.96).isActive = true
                }
            }
            if message.role == "assistant", isCompleteAssistantMessage(message), let action = message.action {
                messagesStack.addArrangedSubview(callPlanCard(for: message, action: action))
            }
            if message.role == "assistant", isCompleteAssistantMessage(message), let memory = message.memoryAction {
                messagesStack.addArrangedSubview(ChatMemoryCardView(action: memory,
                    pending: decidingMemoryMessageIDs.contains(message.id),
                    onSave: { [weak self] in self?.decideMemory(message, decision: .save) },
                    onCancel: { [weak self] in self?.decideMemory(message, decision: .cancel) }))
            }
            if ["failed", "interrupted"].contains(message.status) {
                let label = UILabel(); label.text = NSLocalizedString("chat.reply.incomplete", comment: "")
                label.textColor = .secondaryLabel; label.font = .preferredFont(forTextStyle: .caption1)
                label.numberOfLines = 0
                label.adjustsFontForContentSizeCategory = true
                messagesStack.addArrangedSubview(label)
                if message.role == "assistant", message.id == messages.last?.id,
                   capabilities?.answerRetry?.revision == 1, capabilities?.answerRetry?.responseOnly == true {
                    let retry = UIButton(type: .system)
                    retry.setTitle(NSLocalizedString("chat.reply.retryAnswer", comment: ""), for: .normal)
                    retry.accessibilityIdentifier = "chat-answer-retry-\(message.id)"
                    retry.isEnabled = !retryingAnswers.contains(message.id)
                    retry.addAction(UIAction { [weak self] _ in self?.retryAnswer(message) }, for: .touchUpInside)
                    messagesStack.addArrangedSubview(retry)
                }
            }
            if message.status == "queued", let pendingId = UUID(uuidString: message.id),
               outbox?.pendingSends.contains(where: { $0.id == pendingId }) == true {
                let retry = UIButton(type: .system)
                retry.setTitle(NSLocalizedString("chat.retry", comment: ""), for: .normal)
                retry.contentHorizontalAlignment = .leading
                retry.addAction(UIAction { [weak self] _ in self?.retrySend(pendingId) }, for: .touchUpInside)
                messagesStack.addArrangedSubview(retry)
            }
        }
        if !shouldStickToBottom { scheduleReadingRestore() }
        newMessagesButton.isHidden = shouldStickToBottom
        let generation = readingRestoreGeneration
        DispatchQueue.main.async {
            if shouldStickToBottom, self.readingRestoreGeneration == generation,
               self.pendingScrollRestore == nil, self.viewIfLoaded?.window != nil {
                self.scroll.scrollRectToVisible(CGRect(x: 0, y: self.scroll.contentSize.height - 1, width: 1, height: 1), animated: true)
            }
        }
    }

    @objc private func showNewestMessages() {
        cancelReadingRestore()
        view.layoutIfNeeded()
        scroll.setContentOffset(CGPoint(x: 0, y: max(-scroll.adjustedContentInset.top,
            scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)), animated: false)
        newMessagesButton.isHidden = true
    }

    private func retryAnswer(_ message: ChatMessage) {
        guard isCurrentOwner, message.id == messages.last?.id, capabilities?.answerRetry?.revision == 1,
              capabilities?.answerRetry?.responseOnly == true,
              !retryingAnswers.contains(message.id) else { return }
        // Persist the id BEFORE transport: a lost HTTP response is reconciled with
        // the same id, even after reopening. Never replay a normal send or its tools.
        let key = "chat.answer-only.\(AppConfig.baseURL.absoluteString).\(sessionScope.ownerId ?? "").\(message.conversationId).\(message.id)"
        let request = UserDefaults.standard.string(forKey: key).flatMap(UUID.init(uuidString:)) ?? UUID()
        UserDefaults.standard.set(request.uuidString, forKey: key)
        retryingAnswers.insert(message.id)
        renderMessages()
        Task {
            defer { retryingAnswers.remove(message.id) }
            do {
                let reply = try await api.retryChatAnswer(conversationId: message.conversationId,
                    messageId: message.id, requestId: request)
                guard isCurrentOwner, currentConversation?.id == message.conversationId else { return }
                messages = ChatOutbox.merge(messages, [reply])
                renderMessages()
                updatePolling()
            } catch {
                guard isCurrentOwner, currentConversation?.id == message.conversationId else { return }
                statusLabel.text = NSLocalizedString("chat.reply.retryUnknown", comment: "")
                retryingAnswers.remove(message.id)
                renderMessages()
            }
        }
    }

    private func isCompleteAssistantMessage(_ message: ChatMessage) -> Bool {
        message.status == "complete"
    }

    private func addMessageControls(_ message: ChatMessage, to content: UIStackView, readAloud allowReadAloud: Bool = true) {
        let actions = UIStackView(); actions.axis = .horizontal; actions.spacing = 16
        let copy = UIButton(type: .system)
        copy.setImage(UIImage(systemName: "doc.on.doc"), for: .normal)
        copy.accessibilityIdentifier = "chat-copy-message"
        copy.accessibilityLabel = NSLocalizedString("chat.copy.all", comment: "")
        copy.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        copy.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        copy.addAction(UIAction { [weak self] _ in
            guard let self, self.isCurrentOwner else { return }
            self.copyToPasteboard(ChatMarkdown.plain(message.text))
            UIAccessibility.post(notification: .announcement, argument: NSLocalizedString("chat.copy.done", comment: ""))
        }, for: .touchUpInside)
        actions.addArrangedSubview(copy)
        if allowReadAloud, message.status == "complete", let speech = capabilities?.readAloud {
            let play = UIButton(type: .system)
            let active = readAloud.messageId == message.id
            play.setImage(UIImage(systemName: active ? "stop.fill" : "play"), for: .normal)
            play.accessibilityIdentifier = "chat-read-aloud"
            play.accessibilityLabel = NSLocalizedString(active ? "chat.read.stop" : "chat.read.play", comment: "")
            play.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            play.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            play.isEnabled = active ||
                (speech.available && ChatAudioOwnership.shared.owner == nil && !dictation.isBusy)
            play.accessibilityHint = speech.available ? nil :
                NSLocalizedString(ChatFeatureErrors.readAloudUnavailableKey(speech.reason), comment: "")
            play.addAction(UIAction { [weak self] _ in
                guard let self, active || (speech.available && !self.dictation.isBusy) else { return }
                self.readAloud.onChange = { [weak self] in self?.renderMessages() }
                self.readAloud.onError = { [weak self] error in
                    self?.showPlanError(ChatFeatureErrors.message(error, feature: .speech))
                }
                self.readAloud.play(message)
            }, for: .touchUpInside)
            actions.addArrangedSubview(play)
        }
        actions.addArrangedSubview(UIView()); content.addArrangedSubview(actions)
        if allowReadAloud, message.status == "complete", let speech = capabilities?.readAloud, !speech.available {
            let reason = UILabel()
            reason.accessibilityIdentifier = "chat-read-aloud-unavailable"
            reason.text = NSLocalizedString(ChatFeatureErrors.readAloudUnavailableKey(speech.reason), comment: "")
            reason.font = .preferredFont(forTextStyle: .caption1)
            reason.adjustsFontForContentSizeCategory = true
            reason.textColor = .secondaryLabel
            reason.numberOfLines = 0
            content.addArrangedSubview(reason)
        }
        let items = message.presentation?.copyItems ?? []
        for item in items.prefix(2) {
            let button = UIButton(type: .system)
            button.setTitle(ChatCopyItemLabel.text(item), for: .normal)
            button.titleLabel?.numberOfLines = 1
            button.titleLabel?.lineBreakMode = .byTruncatingMiddle
            button.contentHorizontalAlignment = .leading
            button.accessibilityIdentifier = "chat-copy-\(item.kind)"
            button.accessibilityHint = NSLocalizedString("chat.copy.all", comment: "")
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            button.addAction(UIAction { [weak self] _ in
                guard let self, self.isCurrentOwner else { return }
                self.copyToPasteboard(item.value)
                UIAccessibility.post(notification: .announcement, argument: NSLocalizedString("chat.copy.done", comment: ""))
            }, for: .touchUpInside)
            content.addArrangedSubview(button)
        }
        if items.count > 2 {
            let more = UIButton(type: .system)
            more.contentHorizontalAlignment = .leading
            more.accessibilityIdentifier = "chat-copy-more"
            more.setTitle(String(format: NSLocalizedString("chat.copy.more", comment: ""), items.count - 2), for: .normal)
            more.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            more.showsMenuAsPrimaryAction = true
            more.menu = UIMenu(children: items.dropFirst(2).map { item in
                UIAction(title: ChatCopyItemLabel.text(item), image: UIImage(systemName: "doc.on.doc")) { [weak self] _ in
                    guard let self, self.isCurrentOwner else { return }
                    self.copyToPasteboard(item.value)
                }
            })
            content.addArrangedSubview(more)
        }
    }

    private func openTables() {
        guard isCurrentOwner, capabilities?.tables?.available == true else { return }
        closeDrawer()
        guard let conversation = currentConversation else {
            createNewChat(preservingDraft: true, onCreated: { [weak self] in self?.openTables() })
            return
        }
        let screen = ChatTablesViewController(api: api, conversationId: conversation.id,
            valid: { [weak self] in self?.isCurrentOwner == true })
        present(UINavigationController(rootViewController: screen), animated: true)
    }

    private func callPlanCard(for message: ChatMessage, action: ChatMessageAction) -> UIView {
        let card = UIView()
        card.backgroundColor = .secondarySystemBackground
        card.layer.cornerRadius = 16
        card.layer.borderWidth = 1
        card.layer.borderColor = UIColor.separator.cgColor
        let content = UIStackView()
        content.axis = .vertical
        content.spacing = 9
        content.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(content)
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: card.topAnchor, constant: 14),
            content.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 14),
            content.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -14),
            content.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -14),
        ])

        let title = UILabel()
        title.text = NSLocalizedString("chat.plan.title", comment: "")
        title.font = .preferredFont(forTextStyle: .headline)
        title.adjustsFontForContentSizeCategory = true
        content.addArrangedSubview(title)
        let state = UILabel()
        state.text = NSLocalizedString(action.status == "confirmed"
                                      ? "chat.plan.status.confirmed" : "chat.plan.status.proposed", comment: "")
        state.font = .preferredFont(forTextStyle: .caption1)
        state.textColor = .secondaryLabel
        state.adjustsFontForContentSizeCategory = true
        content.addArrangedSubview(state)
        let current = isCurrentPlan(message)
        if !current {
            state.text = NSLocalizedString("chat.plan.replaced", comment: "")
            state.numberOfLines = 0
            state.accessibilityIdentifier = "chat-plan-superseded-\(message.id)"
            return card // Keep the history, not a second task form/start button.
        }
        if let missing = ChatPlanPresentation.missing(action.warnings) {
            let advisory = UILabel()
            advisory.font = .preferredFont(forTextStyle: .footnote)
            advisory.adjustsFontForContentSizeCategory = true
            advisory.textColor = .secondaryLabel
            advisory.numberOfLines = 0
            advisory.text = String(format: NSLocalizedString("chat.plan.missing", comment: ""), missing)
            advisory.accessibilityIdentifier = "chat-plan-missing-\(message.id)"
            content.addArrangedSubview(advisory)
        }
        addPlanSection(NSLocalizedString("chat.plan.goal", comment: ""), values: [action.plan.goal], to: content)
        if let summary = content.arrangedSubviews.last as? UILabel {
            summary.numberOfLines = 3; summary.lineBreakMode = .byTruncatingTail
        }
        addPlanSection(NSLocalizedString("chat.plan.phone", comment: ""),
            values: [action.plan.targetPhone ?? NSLocalizedString("chat.plan.notProvided", comment: "")], to: content)
        addPlanSection(NSLocalizedString("chat.plan.checklist", comment: ""),
            values: Array(action.plan.sayAsk.prefix(1)), to: content)
        let toggle = UIButton(type: .system)
        let expanded = expandedPlans.contains(message.id)
        toggle.setTitle(NSLocalizedString(expanded ? "chat.plan.less" : "chat.plan.details", comment: ""), for: .normal)
        toggle.accessibilityIdentifier = "chat-plan-details-\(message.id)"
        toggle.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            if self.expandedPlans.contains(message.id) { self.expandedPlans.remove(message.id) }
            else { self.expandedPlans.insert(message.id) }
            self.renderMessages()
        }, for: .touchUpInside)
        content.addArrangedSubview(toggle)
        let firstDetail = content.arrangedSubviews.count
        addPlanSection(NSLocalizedString("chat.plan.goal", comment: ""), values: [action.plan.goal], to: content)
        addPlanSection(NSLocalizedString("chat.plan.checklist", comment: ""),
                       values: action.plan.sayAsk.enumerated().map { "\($0.offset + 1). \($0.element)" },
                       to: content)
        addPlanSection(NSLocalizedString("chat.plan.facts", comment: ""), values: action.plan.ownerFacts, to: content)
        addPlanSection(NSLocalizedString("chat.plan.allowed", comment: ""),
                       values: action.plan.disclosurePolicy.allowed, to: content)
        addPlanSection(NSLocalizedString("chat.plan.forbidden", comment: ""),
                       values: action.plan.disclosurePolicy.forbidden, to: content)
        addPlanSection(NSLocalizedString("chat.plan.unknowns", comment: ""), values: action.plan.unknowns, to: content)
        let expected = action.plan.expectedQuestions.map {
            "\($0.q) — \($0.answer.flatMap { $0.isEmpty ? nil : $0 } ?? NSLocalizedString("chat.plan.unknownAnswer", comment: ""))"
        }
        addPlanSection(NSLocalizedString("chat.plan.expected", comment: ""), values: expected, to: content)
        addPlanSection(NSLocalizedString("chat.plan.language", comment: ""),
                       values: [NSLocalizedString("chat.plan.language.\(action.plan.language)", comment: "")], to: content)
        addPlanSection(NSLocalizedString("chat.plan.executor", comment: ""),
                       values: [NSLocalizedString(action.plan.executor == "hint"
                                                 ? "chat.plan.executor.hint" : "chat.plan.executor.secretary", comment: "")],
                       to: content)
        addPlanSection(NSLocalizedString("chat.plan.phone", comment: ""),
                       values: [action.plan.targetPhone ?? NSLocalizedString("chat.plan.notProvided", comment: "")], to: content)
        addPlanSection(NSLocalizedString("chat.plan.voicemail", comment: ""),
                       values: [action.plan.voicemail.map {
                           NSLocalizedString("chat.plan.voicemail.\($0)", comment: "")
                       } ?? NSLocalizedString("chat.plan.notProvided", comment: "")], to: content)

        for detail in content.arrangedSubviews.dropFirst(firstDetail) { detail.isHidden = !expanded }
        let edit = UIButton(type: .system)
        edit.setTitle(NSLocalizedString("chat.plan.edit", comment: ""), for: .normal)
        edit.accessibilityIdentifier = "chat-plan-edit-\(message.id)"
        edit.isEnabled = current
        edit.addAction(UIAction { [weak self] _ in
            guard let self, self.isCurrentPlan(message) else { return }
            self.composer.text = NSLocalizedString("chat.plan.editDraft", comment: "")
            self.composer.textColor = .label
            self.textViewDidChange(self.composer)
            self.composer.becomeFirstResponder()
        }, for: .touchUpInside)
        content.addArrangedSubview(edit)
        let button = UIButton(type: .system)
        let isHint = action.plan.executor == "hint"
        let savedHint = isHint && action.status == "confirmed"
        // 025/027: a Hint plan the server already stored (HintFox proposed+pending or an
        // owner-confirmed Agata/text card) opens the saved plan — navigation only, no 2nd save.
        let storedHint = action.isSavedHintPlan
        button.setTitle(NSLocalizedString(storedHint ? "chat.plan.openSavedHint" : savedHint ? "chat.plan.saved" :
                                            (isHint ? "chat.plan.saveHint" : "chat.plan.reviewSecretary"), comment: ""),
                        for: .normal)
        button.contentHorizontalAlignment = .leading
        button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        button.titleLabel?.numberOfLines = 0
        button.titleLabel?.lineBreakMode = .byWordWrapping
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        button.accessibilityIdentifier = storedHint ? "chat-plan-open-saved-\(message.id)" : "chat-plan-action-\(message.id)"
        button.isEnabled = storedHint || (current && !savedHint && !confirmingPlanMessageIDs.contains(message.id))
        if !current && !storedHint { state.text = NSLocalizedString("chat.plan.stale", comment: "") }
        button.alpha = button.isEnabled ? 1 : 0.65
        if storedHint {
            button.addAction(UIAction { [weak self] _ in self?.openSavedHintPlan(message: message) }, for: .touchUpInside)
        } else {
            button.addAction(UIAction { [weak self] _ in self?.reviewPlan(message: message) }, for: .touchUpInside)
        }
        content.addArrangedSubview(button)
        return card
    }

    /// 025: offline XCTest hook — receives the navigation instead of presenting Prepare.
    var openSavedHintPlanFixture: ((PrepareViewController) -> Void)?

    /// 025: opens the ordinary Prepare screen with its saved-plans list (GET
    /// /api/prepare/hint-plans) showing this stored plan first. Navigation only: no confirm,
    /// no second save, no Start, no dial. The owner picks the plan there and places the call
    /// with the ordinary call button; the number is the card's own targetPhone.
    private func openSavedHintPlan(message: ChatMessage) {
        guard isCurrentOwner, currentConversation?.id == message.conversationId,
              let current = messages.first(where: { $0.id == message.id }),
              let action = current.action, action.isSavedHintPlan else { return }
        let focus = action.savedHintPlanFocus
        if focus == nil { HintCallLaunch.logPlan("chat.savedPlan.focus") }
        let prepare = PrepareViewController(mode: .hint, targetPhone: action.plan.targetPhone, focusPlan: focus)
        if let openSavedHintPlanFixture { openSavedHintPlanFixture(prepare); return }
        guard presentedViewController == nil else { return }
        let nav = UINavigationController(rootViewController: prepare)
        if let sheet = nav.sheetPresentationController {
            sheet.detents = [.medium(), .large()]
            sheet.prefersGrabberVisible = true
        }
        present(nav, animated: true)
    }

    private func addPlanSection(_ heading: String, values: [String], to stack: UIStackView) {
        let label = UILabel()
        label.numberOfLines = 0
        label.adjustsFontForContentSizeCategory = true
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.textColor = .secondaryLabel
        let body = values.isEmpty ? NSLocalizedString("chat.plan.none", comment: "") : values.joined(separator: "\n")
        label.text = "\(heading)\n\(body)"
        stack.addArrangedSubview(label)
    }

    private func reviewPlan(message: ChatMessage) {
        guard isCurrentOwner, isCurrentPlan(message), currentConversation?.id == message.conversationId,
              let action = message.action, ["proposed", "confirmed"].contains(action.status),
              !confirmingPlanMessageIDs.contains(message.id) else { return }
        if action.plan.executor == "secretary", navigationController == nil {
            showPlanError(NSLocalizedString("chat.plan.navigationUnavailable", comment: ""))
            return
        }
        let alert = UIAlertController(title: NSLocalizedString("chat.plan.confirm.title", comment: ""),
                                      message: String(format: NSLocalizedString("chat.plan.confirm.message", comment: ""),
                                                      planReviewSummary(action.plan)),
                                      preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
        alert.addAction(UIAlertAction(title: NSLocalizedString("chat.plan.confirm.action", comment: ""), style: .default) {
            [weak self] _ in self?.confirmPlan(message: message, planHash: action.planHash)
        })
        present(alert, animated: true)
    }
    private func isCurrentPlan(_ message: ChatMessage) -> Bool {
        guard let current = messages.last(where: { $0.action != nil }), current.id == message.id else { return false }
        return !messages.contains { later in
            later.sequence > message.sequence && later.role == "user" &&
                !["да", "yes", "ok", "okay", "хорошо", "sí", "si"].contains(
                    later.text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
        }
    }

    private func planReviewSummary(_ plan: ChatCallPlan) -> String {
        [
            NSLocalizedString("chat.plan.goal", comment: "") + ": \(plan.goal)",
            NSLocalizedString("chat.plan.checklist", comment: "") + ": " + plan.sayAsk.joined(separator: "; "),
            NSLocalizedString("chat.plan.facts", comment: "") + ": " + plan.ownerFacts.joined(separator: "; "),
            NSLocalizedString("chat.plan.allowed", comment: "") + ": " + plan.disclosurePolicy.allowed.joined(separator: "; "),
            NSLocalizedString("chat.plan.forbidden", comment: "") + ": " + plan.disclosurePolicy.forbidden.joined(separator: "; "),
            NSLocalizedString("chat.plan.unknowns", comment: "") + ": " + plan.unknowns.joined(separator: "; "),
            NSLocalizedString("chat.plan.expected", comment: "") + ": " + plan.expectedQuestions.map {
                "\($0.q) — \($0.answer ?? NSLocalizedString("chat.plan.unknownAnswer", comment: ""))"
            }.joined(separator: "; "),
            NSLocalizedString("chat.plan.language", comment: "") + ": " +
                NSLocalizedString("chat.plan.language.\(plan.language)", comment: ""),
            NSLocalizedString("chat.plan.executor", comment: "") + ": " +
                NSLocalizedString(plan.executor == "hint" ? "chat.plan.executor.hint" : "chat.plan.executor.secretary", comment: ""),
            NSLocalizedString("chat.plan.phone", comment: "") + ": " + (plan.targetPhone ?? NSLocalizedString("chat.plan.notProvided", comment: "")),
            NSLocalizedString("chat.plan.voicemail", comment: "") + ": " + (plan.voicemail ?? NSLocalizedString("chat.plan.notProvided", comment: "")),
        ].joined(separator: "\n")
    }

    private func confirmPlan(message: ChatMessage, planHash: String) {
        guard isCurrentOwner, isCurrentPlan(message), currentConversation?.id == message.conversationId,
              let current = messages.first(where: { $0.id == message.id }),
              !confirmingPlanMessageIDs.contains(message.id) else { return }
        guard let currentAction = current.action, currentAction.planHash == planHash else {
            showPlanError(NSLocalizedString("chat.plan.stale", comment: ""))
            return
        }
        confirmingPlanMessageIDs.insert(message.id)
        renderMessages()
        Task {
            defer {
                confirmingPlanMessageIDs.remove(message.id)
                if isCurrentOwner, currentConversation?.id == message.conversationId { renderMessages() }
            }
            do {
                let result = try await api.confirmChatPlan(conversationId: message.conversationId,
                                                           messageId: message.id, planHash: planHash)
                guard isCurrentOwner, isCurrentPlan(message), currentConversation?.id == message.conversationId else { return }
                guard let index = messages.firstIndex(where: { $0.id == message.id }),
                      messages[index].action?.planHash == planHash,
                      result.message.id == message.id,
                      result.message.conversationId == message.conversationId,
                      result.message.action?.planHash == planHash else {
                    showPlanError(NSLocalizedString("chat.plan.requestFailed", comment: ""))
                    return
                }
                guard result.dialed == false else {
                    showPlanError(NSLocalizedString("chat.plan.unexpectedDial", comment: ""))
                    return
                }
                messages[index] = result.message
                renderMessages()
                if currentAction.plan.executor == "secretary" {
                    guard let review = result.review else {
                        showPlanError(NSLocalizedString("chat.plan.reviewUnavailable", comment: ""))
                        return
                    }
                    guard viewIfLoaded?.window != nil, let navigationController else {
                        showPlanError(NSLocalizedString("chat.plan.navigationUnavailable", comment: ""))
                        return
                    }
                    navigationController.pushViewController(
                        SecretaryTaskReviewViewController(phoneNumber: review.phoneNumber,
                                                           instruction: review.instruction,
                                                           confirmationToken: review.confirmationToken,
                                                           displayInstruction: planReviewSummary(currentAction.plan)),
                        animated: true)
                }
            } catch {
                guard isCurrentOwner, currentConversation?.id == message.conversationId else { return }
                if let apiError = error as? APIError, case .http(_, let detail) = apiError,
                   ["PLAN_STALE", "PLAN_CHANGED"].contains(detail) {
                    showPlanError(NSLocalizedString("chat.plan.stale", comment: ""))
                } else {
                    showPlanError(NSLocalizedString("chat.plan.requestFailed", comment: ""))
                }
            }
        }
    }

    private func decideMemory(_ message: ChatMessage, decision: ChatMemoryDecision) {
        guard isCurrentOwner, currentConversation?.id == message.conversationId,
              let index = messages.firstIndex(where: { $0.id == message.id }),
              isCompleteAssistantMessage(messages[index]),
              let action = messages[index].memoryAction,
              action.memoryHash == message.memoryAction?.memoryHash,
              !decidingMemoryMessageIDs.contains(message.id) else { return }
        guard action.canDecide() else { renderMessages(); return }
        decidingMemoryMessageIDs.insert(message.id)
        renderMessages()
        Task {
            defer {
                decidingMemoryMessageIDs.remove(message.id)
                if isCurrentOwner, currentConversation?.id == message.conversationId { renderMessages() }
            }
            guard isCurrentOwner, currentConversation?.id == message.conversationId else { return }
            do {
                let response = try await api.decideChatMemory(conversationId: message.conversationId,
                    messageId: message.id, memoryHash: action.memoryHash, decision: decision)
                guard isCurrentOwner, currentConversation?.id == message.conversationId else { return }
                guard response.dialed == false,
                      response.message.id == message.id, response.message.conversationId == message.conversationId,
                      response.message.memoryAction?.memoryHash == action.memoryHash,
                      response.message.memoryAction?.status == (decision == .save ? "saved" : "cancelled"),
                      let current = messages.firstIndex(where: { $0.id == message.id }),
                      messages[current].memoryAction?.memoryHash == action.memoryHash else {
                    showPlanError(NSLocalizedString("chat.memory.failed", comment: "")); return
                }
                messages[current] = response.message
            } catch {
                guard isCurrentOwner, currentConversation?.id == message.conversationId else { return }
                // The server persists stale/expired before returning 409. Refresh even after
                // a lost Save response: an idempotent applied Save may already have succeeded.
                if let fresh = try? await api.chatMessage(conversationId: message.conversationId, messageId: message.id),
                   isCurrentOwner, currentConversation?.id == message.conversationId,
                   fresh.id == message.id, fresh.conversationId == message.conversationId,
                   fresh.memoryAction?.memoryHash == action.memoryHash,
                   let current = messages.firstIndex(where: { $0.id == message.id }) {
                    messages[current] = fresh
                    if ["saved", "cancelled", "expired", "stale"].contains(fresh.memoryAction?.status ?? "") { return }
                }
                guard isCurrentOwner, currentConversation?.id == message.conversationId else { return }
                if let apiError = error as? APIError, case .http(_, let detail) = apiError,
                   let status = ChatMemoryAction.rejectionStatus(for: detail),
                   let current = messages.firstIndex(where: { $0.id == message.id }),
                   messages[current].memoryAction?.memoryHash == action.memoryHash {
                    messages[current].memoryAction?.status = status
                    return
                }
                showPlanError(NSLocalizedString("chat.memory.failed", comment: ""))
            }
        }
    }

    private func showPlanError(_ message: String) {
        guard isCurrentOwner else { return }
        let alert = UIAlertController(title: NSLocalizedString("common.error", comment: ""),
                                      message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.ok", comment: ""), style: .default))
        present(alert, animated: true)
    }

    @objc private func dismissKeyboard() {
        guard !dictation.isBusy else { return }
        persistDraft()
        composer.resignFirstResponder()
    }

    @objc private func dismissKeyboardFromMessageSpace() {
        guard composer.isFirstResponder, !dictation.isBusy else { return }
        persistDraft()
        composer.resignFirstResponder()
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        var hitView: UIView? = touch.view
        while let candidate = hitView, candidate !== scroll {
            if candidate is UIControl || candidate is UITextView || candidate is UITextField { return false }
            hitView = candidate.superview
        }
        return hitView === scroll || hitView?.isDescendant(of: scroll) == true
    }
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        if scrollView === scroll { cancelReadingRestore() }
    }
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard scrollView.panGestureRecognizer.state == .changed,
              scrollView.panGestureRecognizer.velocity(in: scrollView).y > 0,
              scrollView.contentOffset.y < 45, hasMoreMessages, !isLoadingOlder,
              let conversation = currentConversation,
              let before = messages.map(\.sequence).min() else { return }
        isLoadingOlder = true
        let previousHeight = scrollView.contentSize.height
        Task {
            defer { isLoadingOlder = false }
            do {
                let page = try await api.chatMessages(conversationId: conversation.id, beforeSequence: before)
                guard isCurrentOwner, currentConversation?.id == conversation.id else { return }
                hasMoreMessages = page.hasMore
                messages = ChatOutbox.merge(messages, page.messages)
                loadAttachmentMetadata(in: page.messages, conversationId: conversation.id)
                renderMessages()
                DispatchQueue.main.async {
                    self.scroll.layoutIfNeeded()
                    self.scroll.contentOffset.y += max(0, self.scroll.contentSize.height - previousHeight)
                }
            } catch { if isCurrentOwner, currentConversation?.id == conversation.id { statusLabel.text = NSLocalizedString("chat.error.network", comment: "") } }
        }
    }
    @objc private func send() {
        guard isCurrentOwner, !dictation.isBusy else { return }
        let text = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (!text.isEmpty || !attachments.isEmpty), !isSending,
              !isUploadingAttachment, attachmentRetry == nil else { return }
        guard let conversation = currentConversation else { createNewChat(preservingDraft: true); return }
        guard let outbox else { return }
        let pending = outbox.enqueue(conversationId: conversation.id, text: text,
                                     attachmentIds: attachments.map(\.id),
                                     language: String((Bundle.main.preferredLocalizations.first ?? "en").prefix(2)).lowercased())
        outbox.setState(.sending, for: pending.id)
        isSending = true
        composer.text = ""; composer.textColor = .label
        attachments.forEach { attachmentCache[$0.id] = $0 }
        attachments = []
        draftRevision += 1
        persistDraft()
        renderAttachmentStatus()
        Task {
            do {
                let context = ChatPhoneContextCollector.isRelevant(text) ? await phoneContext.collect() : nil
                guard isCurrentOwner else { isSending = false; return }
                // 026: an owner-initiated location read also refreshes the running HintFox context.
                if context?.location != nil, isHintFoxVoiceRunning { hintFoxVoice.refreshPhoneContext() }
                outbox.setContext(context, for: pending.id)
                let pair = try await api.sendChatMessage(conversationId: conversation.id, requestId: pending.id,
                                                         text: text, attachmentIds: pending.attachmentIds, language: pending.language, context: context, mode: pending.mode)
                guard isCurrentOwner else { isSending = false; return }
                if currentConversation?.id == conversation.id {
                    messages = ChatOutbox.merge(messages, [pair.message] + (pair.reply.map { [$0] } ?? []))
                }
                outbox.remove(pending.id)
                renderMessages(); updatePolling()
            } catch {
                guard isCurrentOwner else { isSending = false; return }
                if var updated = outbox.pendingSends.first(where: { $0.id == pending.id }) {
                    updated.state = .uncertain
                    outbox.pendingSends = outbox.pendingSends.map { $0.id == pending.id ? updated : $0 }
                }
                showError(error)
                if currentConversation?.id == conversation.id {
                    messages.append(ChatMessage(id: pending.id.uuidString.lowercased(), conversationId: conversation.id,
                        sequence: (messages.last?.sequence ?? 0) + 1, role: "user", text: text,
                        status: "queued", clientRequestId: pending.id.uuidString.lowercased(), attachmentIds: pending.attachmentIds,
                        createdAt: ISO8601DateFormatter().string(from: Date()), errorCode: nil))
                    renderMessages()
                }
            }
            isSending = false
            updateComposerControls()
        }
    }
    private func recoverOutbox() async {
        guard let outbox else { return }
        guard let conversation = currentConversation else { return }
        for item in outbox.pendingSends where item.conversationId == conversation.id {
            do {
                // Reconcile server state only. A paid/model send is never replayed
                // automatically after relaunch; the user explicitly retries below.
                let latest = try await api.chatMessages(conversationId: item.conversationId)
                guard isCurrentOwner, currentConversation?.id == item.conversationId else { return }
                messages = ChatOutbox.merge(messages, latest.messages)
                if latest.messages.contains(where: { $0.clientRequestId?.lowercased() == item.id.uuidString.lowercased() }) {
                    outbox.remove(item.id)
                } else if !messages.contains(where: { $0.id.lowercased() == item.id.uuidString.lowercased() }) {
                    messages.append(ChatMessage(id: item.id.uuidString.lowercased(), conversationId: item.conversationId,
                        sequence: (messages.last?.sequence ?? 0) + 1, role: "user", text: item.text,
                        status: "queued", clientRequestId: item.id.uuidString.lowercased(), attachmentIds: item.attachmentIds,
                        createdAt: ISO8601DateFormatter().string(from: Date()), errorCode: nil))
                }
            } catch {
                statusLabel.text = NSLocalizedString("chat.error.network", comment: "")
            }
        }
        loadAttachmentMetadata(in: messages, conversationId: conversation.id)
        renderMessages()
    }
    private func retrySend(_ id: UUID) {
        guard !dictation.isBusy, !isSending, let outbox, let item = outbox.pendingSends.first(where: { $0.id == id }) else { return }
        guard currentConversation?.id == item.conversationId else { return }
        isSending = true
        outbox.setState(.sending, for: id)
        Task {
            defer { isSending = false; updateComposerControls() }
            do {
                let result = try await api.sendChatMessage(conversationId: item.conversationId, requestId: item.id,
                    text: item.text, attachmentIds: item.attachmentIds, language: item.language, context: item.context, mode: item.mode)
                guard isCurrentOwner else { return }
                outbox.remove(item.id)
                if currentConversation?.id == item.conversationId {
                    messages = ChatOutbox.merge(messages, [result.message] + (result.reply.map { [$0] } ?? []))
                    loadAttachmentMetadata(in: [result.message] + (result.reply.map { [$0] } ?? []), conversationId: item.conversationId)
                    renderMessages(); updatePolling()
                }
            } catch {
                guard isCurrentOwner else { return }
                outbox.setState(.uncertain, for: item.id)
                showError(error)
            }
        }
    }
    private func updatePolling() {
        pollTask?.cancel()
        guard let conversation = currentConversation else { return }
        pollTask = Task {
            while !Task.isCancelled {
                let generating = messages.contains(where: { $0.status == "queued" || $0.status == "generating" })
                try? await Task.sleep(nanoseconds: generating ? 1_000_000_000 : 5_000_000_000)
                guard !Task.isCancelled else { break }
                do {
                    let page = try await api.chatMessages(conversationId: conversation.id)
                    if isCurrentOwner, currentConversation?.id == conversation.id {
                        let merged = ChatOutbox.merge(messages, page.messages)
                        if merged != messages { messages = merged; renderMessages() }
                        loadAttachmentMetadata(in: page.messages, conversationId: conversation.id)
                    }
                    guard isCurrentOwner, currentConversation?.id == conversation.id else { break }
                } catch { if isCurrentOwner { statusLabel.text = NSLocalizedString("chat.error.network", comment: "") } }
            }
        }
    }
    func textViewDidBeginEditing(_ textView: UITextView) {
        textView.textColor = .label
    }
    func textViewDidChange(_ textView: UITextView) {
        if localDictation != nil { localDraftEdited = true }
        hasRestoredComposer = true
        draftRevision += 1
        persistDraft()
        updateComposerControls()
    }
    func textViewDidEndEditing(_ textView: UITextView) {
        composer.refreshPlaceholder()
    }
    @objc private func pickFile() {
        guard isCurrentOwner, !dictation.isBusy else { return }
        guard !isUploadingAttachment else { return }
        if let pending = attachmentRetry {
            uploadAttachment(name: pending.name, mime: pending.mime, data: pending.data, requestId: pending.requestId)
            return
        }
        let menu = UIAlertController(title: NSLocalizedString("chat.attach", comment: ""), message: NSLocalizedString("chat.attach.sourcesNote", comment: ""), preferredStyle: .actionSheet)
        menu.addAction(UIAlertAction(title: NSLocalizedString("chat.documents.title", comment: ""), style: .default) { [weak self] _ in
            self?.openDocuments()
        })
        if !attachments.isEmpty, attachments.allSatisfy({ $0.mimeType != "text/plain" }) {
            menu.addAction(UIAlertAction(title: NSLocalizedString("chat.documents.recognize", comment: ""), style: .default) { [weak self] _ in
                self?.recognizeDocuments()
            })
        }
        for (key, camera) in [("chat.attach.camera", true), ("chat.attach.photos", false)] {
            menu.addAction(UIAlertAction(title: NSLocalizedString(key, comment: ""), style: .default) { [weak self, weak menu] _ in
                menu?.dismiss(animated: true) { self?.pickAttachmentImage(camera: camera) }
            })
        }
        menu.addAction(UIAlertAction(title: NSLocalizedString("chat.attach.files", comment: ""), style: .default) { [weak self] _ in
            guard let self, self.isCurrentOwner, !self.dictation.isBusy else { return }
            var types: [UTType] = [.plainText, .png, .jpeg, .pdf]
            if self.capabilities?.tables?.available == true {
                types += [.commaSeparatedText]
                if let xlsx = UTType(filenameExtension: "xlsx") { types.append(xlsx) }
            }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
            picker.delegate = self
            self.present(picker, animated: true)
        })
        menu.addAction(UIAlertAction(title: NSLocalizedString("chat.dictation.cancel", comment: ""), style: .cancel))
        menu.popoverPresentationController?.sourceView = fileButton
        menu.popoverPresentationController?.sourceRect = fileButton.bounds
        present(menu, animated: true)
    }
    private func pickAttachmentImage(camera: Bool) {
        guard isCurrentOwner, !dictation.isBusy, !isSending, !isUploadingAttachment,
              imageAttachmentPicker == nil, attachmentRetry == nil else { return }
        guard attachments.count < 10 else {
            statusLabel.text = NSLocalizedString("chat.file.limit", comment: ""); return
        }
        guard capabilities?.attachments.available == true,
              capabilities?.attachments.mimeTypes.contains("image/jpeg") == true else {
            statusLabel.text = NSLocalizedString("chat.error.attachmentsUnavailable", comment: ""); return
        }
        let conversation = currentConversation?.id
        let contextID = attachmentContextID
        let picker = ChatAttachmentImagePicker(presenter: self,
            maxBytes: capabilities?.attachments.maxBytes ?? ChatAttachmentImageEncoding.maximumBytes,
            validContext: { [weak self] in
                guard let self else { return false }
                return self.isCurrentOwner && self.currentConversation?.id == conversation &&
                    self.attachmentContextID == contextID && !self.dictation.isBusy
            }, completion: { [weak self] result in
                guard let self else { return }
                self.imageAttachmentPicker = nil
                guard let result else { return } // cancel, owner or conversation changed
                switch result {
                case .success(let data):
                    guard !self.isSending, !self.isUploadingAttachment, self.attachmentRetry == nil,
                          self.attachments.count < 10 else { return }
                    let id = UUID(), name = "document-\(UUID().uuidString.lowercased()).jpg"
                    self.attachmentRetry = (name, "image/jpeg", data, id)
                    self.uploadAttachment(name: name, mime: "image/jpeg", data: data, requestId: id)
                case .failure(let error):
                    self.statusLabel.text = error.localizedDescription
                    self.statusLabel.textColor = .systemRed
                    let alert = UIAlertController(title: NSLocalizedString("chat.attach", comment: ""),
                        message: error.localizedDescription, preferredStyle: .alert)
                    alert.addAction(UIAlertAction(title: "OK", style: .cancel))
                    self.present(alert, animated: true)
                }
            })
        imageAttachmentPicker = picker
        if camera { picker.showCamera() } else { picker.showPhotos() }
    }
    private func openDocuments() {
        guard isCurrentOwner else { return }
        guard let conversation = currentConversation else {
            createNewChat(preservingDraft: true) { [weak self] in self?.openDocuments() }; return
        }
        let panel = ChatDocumentsViewController(api: api, conversation: conversation.id,
            validOwner: { [weak self] in self?.isCurrentOwner == true },
            download: { [weak self] id in self?.openAttachment(id: id) })
        present(UINavigationController(rootViewController: panel), animated: true)
    }
    private func recognizeDocuments() {
        guard isCurrentOwner, !isSending, !isUploadingAttachment, !attachments.isEmpty else { return }
        guard let conversation = currentConversation else {
            createNewChat(preservingDraft: true) { [weak self] in self?.recognizeDocuments() }; return
        }
        let ids = attachments.map(\.id)
        let requestId = UUID()
        isSending = true
        Task {
            defer { isSending = false; updateComposerControls() }
            do {
                let pair = try await api.startChatDocuments(conversation: conversation.id, ids: ids, requestId: requestId)
                guard isCurrentOwner, currentConversation?.id == conversation.id else { return }
                attachments.forEach { attachmentCache[$0.id] = $0 }
                attachments.removeAll(where: { ids.contains($0.id) })
                draftRevision += 1; persistDraft(); renderAttachmentStatus()
                messages = ChatOutbox.merge(messages, [pair.message] + (pair.reply.map { [$0] } ?? []))
                renderMessages(); updatePolling()
            } catch {
                guard isCurrentOwner else { return }
                showError(error) // attachments remain; no automatic paid retry
            }
        }
    }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard isCurrentOwner else { return }
        guard attachments.count < 10, !isUploadingAttachment else {
            statusLabel.text = NSLocalizedString("chat.file.limit", comment: "")
            return
        }
        guard let url = urls.first else { return }
        // asCopy URLs may already be inside our sandbox and need no scope.
        // A false result is not itself a read failure; surface any real I/O error.
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let values = try url.resourceValues(forKeys: [.fileSizeKey])
            guard let mime = Self.mimeType(url),
                  capabilities?.attachments.mimeTypes.contains(mime) == true ||
                    (ChatTableAttachmentPolicy.isTable(mime) && capabilities?.tables?.available == true) else {
                statusLabel.text = NSLocalizedString("chat.file.error", comment: ""); return
            }
            let maxBytes = ChatTableAttachmentPolicy.limit(mime: mime, capabilities: capabilities)
            guard let size = values.fileSize, size <= maxBytes else {
                statusLabel.text = NSLocalizedString("chat.file.too_large", comment: ""); return
            }
            let data = try Data(contentsOf: url)
            guard data.count <= maxBytes else {
                statusLabel.text = NSLocalizedString("chat.file.too_large", comment: ""); return
            }
            let requestId = UUID()
            attachmentRetry = (url.lastPathComponent, mime, data, requestId)
            uploadAttachment(name: url.lastPathComponent, mime: mime, data: data, requestId: requestId)
        } catch { statusLabel.text = NSLocalizedString("chat.file.error", comment: "") }
    }
    private func uploadAttachment(name: String, mime: String, data: Data, requestId: UUID) {
        guard isCurrentOwner, attachments.count < 10, !isUploadingAttachment else { return }
        let uploadConversationId = currentConversation?.id
        isUploadingAttachment = true
        fileButton.isEnabled = false
        statusLabel.text = "\(name) · " + NSLocalizedString("chat.file.uploading", comment: "")
        statusLabel.textColor = .secondaryLabel
        removeAttachmentButton.isHidden = false
        retryButton.isHidden = true
        Task {
            do {
                let attachment = try await api.uploadChatAttachment(requestId: requestId, name: name, mimeType: mime, data: data)
                guard isCurrentOwner else { return }
                guard attachmentRetry?.requestId == requestId else { return }
                guard currentConversation?.id == uploadConversationId else { isUploadingAttachment = false; return }
                attachments.append(attachment)
                isUploadingAttachment = false
                attachmentRetry = nil
                fileButton.isEnabled = (capabilities?.attachments.available ?? false)
                statusLabel.text = "\(attachment.name) · " + NSLocalizedString("chat.file.ready", comment: "")
                statusLabel.textColor = .secondaryLabel
                retryButton.removeTarget(self, action: #selector(retryUploadAttachment), for: .touchUpInside)
                retryButton.setTitle(NSLocalizedString("chat.retry", comment: ""), for: .normal)
                retryButton.isHidden = true
                retryButton.addTarget(self, action: #selector(retryLoad), for: .touchUpInside)
                renderAttachmentStatus()
            } catch {
                guard isCurrentOwner, attachmentRetry?.requestId == requestId,
                      currentConversation?.id == uploadConversationId else { return }
                isUploadingAttachment = false
                if let apiError = error as? APIError,
                   case .http(_, let code) = apiError, code == "ATTACHMENTS_UNAVAILABLE" {
                    statusLabel.text = NSLocalizedString("chat.error.attachmentsUnavailable", comment: "")
                } else {
                    statusLabel.text = NSLocalizedString("chat.file.error", comment: "")
                }
                statusLabel.textColor = .systemRed
                retryButton.setTitle(NSLocalizedString("chat.file.retry", comment: ""), for: .normal)
                retryButton.isHidden = false
                retryButton.removeTarget(self, action: #selector(retryLoad), for: .touchUpInside)
                retryButton.addTarget(self, action: #selector(retryUploadAttachment), for: .touchUpInside)
            }
        }
    }
    @objc private func retryUploadAttachment() {
        guard let pending = attachmentRetry else { return }
        uploadAttachment(name: pending.name, mime: pending.mime, data: pending.data, requestId: pending.requestId)
    }
    private static func mimeType(_ url: URL) -> String? {
        switch url.pathExtension.lowercased() {
        case "txt": return "text/plain"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "pdf": return "application/pdf"
        case "xlsx": return ChatTableAttachmentPolicy.xlsx
        case "csv": return ChatTableAttachmentPolicy.csv
        default: return nil
        }
    }
    private func renderAttachmentStatus() {
        removeAttachmentButton.isHidden = attachments.isEmpty && attachmentRetry == nil
        fileButton.isEnabled = (capabilities?.attachments.available ?? false)
            && !isUploadingAttachment && attachmentRetry == nil
        statusLabel.text = attachments.isEmpty
            ? (appearance.isApprovedReference ? nil : NSLocalizedString("chat.disclaimer", comment: ""))
            : attachments.map { "\($0.name) · " + NSLocalizedString("chat.file.ready", comment: "") }.joined(separator: "   ")
        persistDraft()
        updateComposerControls()
    }
    private func loadAttachmentMetadata(in messages: [ChatMessage], conversationId: String) {
        let ids = Set(messages.flatMap(\.attachmentIds)).filter { attachmentCache[$0] == nil }
        for id in ids {
            Task {
                do {
                    let attachment = try await api.chatAttachmentInfo(id: id)
                    guard isCurrentOwner else { return }
                    attachmentCache[id] = attachment
                    if currentConversation?.id == conversationId { renderMessages() }
                } catch {
                    // The message remains visible; file access is owner-checked by the API.
                }
            }
        }
    }
    private func openAttachment(id: String) {
        Task {
            do {
                let attachment: ChatAttachment
                if let cached = attachmentCache[id] {
                    attachment = cached
                } else {
                    attachment = try await api.chatAttachmentInfo(id: id)
                    guard isCurrentOwner else { return }
                    attachmentCache[id] = attachment
                }
                let data = try await api.downloadChatAttachment(id: id)
                guard isCurrentOwner else { return }
                // Do not let an untrusted filename select an HTML/script previewer.
                let ext = ["text/plain": "txt", "image/png": "png", "image/jpeg": "jpg",
                           "application/pdf": "pdf"][attachment.mimeType] ?? "file"
                let url = FileManager.default.temporaryDirectory
                    .appendingPathComponent("talkhint-\(UUID().uuidString)")
                    .appendingPathExtension(ext.isEmpty ? "file" : ext)
                try data.write(to: url, options: .atomic)
                previewURL = url
                let preview = QLPreviewController()
                previewFiles[ObjectIdentifier(preview)] = url
                preview.dataSource = self
                preview.delegate = self
                present(preview, animated: true)
            } catch { if isCurrentOwner { showError(error) } }
        }
    }
    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { previewURL == nil ? 0 : 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        previewURL! as NSURL
    }
    nonisolated func previewControllerDidDismiss(_ controller: QLPreviewController) {
        let identifier = ObjectIdentifier(controller)
        Task { @MainActor [weak self] in
            guard let self = self, let url = self.previewFiles.removeValue(forKey: identifier) else { return }
            try? FileManager.default.removeItem(at: url)
            if self.previewURL == url { self.previewURL = nil }
        }
    }
    @objc private func removeLastAttachment() {
        if attachmentRetry != nil {
            attachmentRetry = nil
            isUploadingAttachment = false
            retryButton.isHidden = true
            retryButton.removeTarget(self, action: #selector(retryUploadAttachment), for: .touchUpInside)
            fileButton.isEnabled = (capabilities?.attachments.available ?? false)
        } else {
            guard !attachments.isEmpty else { return }
            attachments.removeLast()
        }
        renderAttachmentStatus()
    }
    @objc private func toggleRecording() {
        guard isCurrentOwner, !dictation.isBusy, !isSending, !isCreatingConversation, !isUploadingAttachment,
              capabilities?.voice.available != false else { return }
        let audioSession = AVAudioSession.sharedInstance()
        guard !CallManager.shared.hasPhoneAudioSession,
              !audioSession.isOtherAudioPlaying,
              !audioSession.secondaryAudioShouldBeSilencedHint else {
            statusLabel.text = NSLocalizedString("chat.voice.call_busy", comment: "")
            return
        }
        let text = draftText
        let selection = text.isEmpty ? NSRange(location: 0, length: 0) : composer.selectedRange
        guard let id = dictation.begin(context: dictationContext, text: text, selection: selection) else { return }
        persistDraft()
        composer.resignFirstResponder()
        updateDictationUI()
        AVAudioSession.sharedInstance().requestRecordPermission { [weak self] allowed in
            DispatchQueue.main.async {
                guard let self, self.isCurrentOwner, self.viewIfLoaded?.window != nil,
                      self.dictation.capture?.context == self.dictationContext,
                      self.dictation.capture?.id == id else { return }
                if allowed, self.dictation.allow(id) {
                    self.recognitionTask = Task { [weak self] in
                        let locale = ChatDictationLanguage.locale(selected: SessionStore.shared.language)
                        let permitted = await ChatLocalDictation.permitted(locale: locale)
                        guard let self, !Task.isCancelled, self.isCurrentOwner,
                              self.dictation.capture?.id == id,
                              self.dictation.capture?.context == self.dictationContext else { return }
                        self.startRecording(localLocale: permitted ? locale : nil)
                    }
                } else {
                    self.cancelDictation()
                    let alert = UIAlertController(title: NSLocalizedString("chat.voice.permission", comment: ""), message: nil, preferredStyle: .alert)
                    alert.addAction(UIAlertAction(title: NSLocalizedString("chat.dictation.settings", comment: ""), style: .default) { _ in
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    })
                    alert.addAction(UIAlertAction(title: NSLocalizedString("chat.dictation.cancel", comment: ""), style: .cancel))
                    self.present(alert, animated: true)
                }
            }
        }
    }
    private func startRecording(localLocale: Locale? = nil) {
        readAloud.stop()
        let audioSession = AVAudioSession.sharedInstance()
        guard isCurrentOwner, !CallManager.shared.hasPhoneAudioSession,
              !audioSession.isOtherAudioPlaying, !audioSession.secondaryAudioShouldBeSilencedHint else {
            cancelDictation()
            statusLabel.text = NSLocalizedString("chat.voice.call_busy", comment: "")
            return
        }
        guard let lease = ChatAudioOwnership.shared.beginDictation() else {
            cancelDictation()
            statusLabel.text = NSLocalizedString("chat.voice.call_busy", comment: "")
            return
        }
        dictationAudioLease = lease
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("talkhint-chat-\(UUID().uuidString).m4a")
        do {
            let session = audioSession
            previousAudioCategory = session.category
            previousAudioMode = session.mode
            previousAudioOptions = session.categoryOptions
            try session.setCategory(.record, mode: .default)
            try session.setActive(true)
            if let locale = localLocale {
                let local = ChatLocalDictation()
                heardAudio = false
                localOriginalDraft = draftText
                localDraftEdited = false
                localDictation = local
                let dictationLanguage = SessionStore.shared.language
                local.onPartial = { [weak self] text in
                    guard let self, self.isCurrentOwner, !self.localDraftEdited else { return }
                    // A hypothesis in another language is noise: keep the original
                    // draft until the server transcription instead of showing it.
                    guard ChatDictationLanguage.matches(text, selected: dictationLanguage),
                          let result = self.dictation.preview(transcript: text) else {
                        if let original = self.localOriginalDraft, self.composer.text != original {
                            self.composer.text = original
                            self.composer.textColor = original.isEmpty ? .secondaryLabel : .label
                            self.updateComposerControls()
                        }
                        return
                    }
                    self.composer.text = result.text; self.composer.textColor = .label
                    self.updateComposerControls()
                }
                local.onLevel = { [weak self] level in
                    guard let self else { return }
                    if level > 0.025 { self.heardAudio = true }
                    self.dictationBar.update(level: level)
                    self.dictationBar.configure(mode: .recording,
                        elapsed: Date().timeIntervalSince(self.dictationStartedAt ?? Date()))
                }
                local.onFallback = { [weak self] in
                    self?.statusLabel.text = NSLocalizedString("chat.dictation.fallback", comment: "")
                }
                local.onStop = { [weak self] in self?.stopRecording(discard: false) }
                local.onCaptureFailure = { [weak self] in
                    self?.cancelDictation()
                    self?.statusLabel.text = NSLocalizedString("chat.voice.error", comment: "")
                }
                do {
                    try local.start(locale: locale)
                    dictationStartedAt = Date()
                    statusLabel.text = NSLocalizedString("chat.dictation.local", comment: "")
                    updateDictationUI()
                    return
                } catch {
                    local.discard(); localDictation = nil; localOriginalDraft = nil
                    // No network call: start the existing recorder instead.
                }
            }
            statusLabel.text = NSLocalizedString("chat.dictation.fallback", comment: "")
            recordingURL = url
            recorder = try AVAudioRecorder(url: url, settings: [AVFormatIDKey: Int(kAudioFormatMPEG4AAC), AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1, AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue])
            recorder?.isMeteringEnabled = true
            guard recorder?.record() == true else { throw APIError.decoding }
            heardAudio = false
            dictationStartedAt = Date()
            meterTimer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
                Task { @MainActor in self?.sampleDictationLevel() }
            }
            if let meterTimer { RunLoop.main.add(meterTimer, forMode: .common) }
            statusLabel.text = NSLocalizedString("chat.dictation.fallback", comment: "")
            updateDictationUI()
            recordingLimitTask?.cancel()
            recordingLimitTask = Task { [weak self] in
                for _ in 0..<120 {
                    try? await Task.sleep(nanoseconds: 500_000_000)
                    guard let self, !Task.isCancelled, self.recorder?.isRecording == true else { return }
                    let audio = AVAudioSession.sharedInstance()
                    if CallManager.shared.hasPhoneAudioSession || audio.isOtherAudioPlaying || audio.secondaryAudioShouldBeSilencedHint {
                        self.stopRecording(discard: true)
                        self.statusLabel.text = NSLocalizedString("chat.voice.call_busy", comment: "")
                        return
                    }
                }
                guard let self, !Task.isCancelled, self.recorder?.isRecording == true else { return }
                self.stopRecording(discard: false)
                self.statusLabel.text = NSLocalizedString("chat.voice.limit", comment: "")
            }
        } catch {
            cancelDictation()
            statusLabel.text = NSLocalizedString("chat.voice.error", comment: "")
        }
    }
    private func stopRecording(discard: Bool) {
        if discard { cancelDictation(); return }
        if localDictation != nil { stopLocalDictation(); return }
        guard let recorder else { return }
        recordingLimitTask?.cancel()
        recordingLimitTask = nil
        meterTimer?.invalidate(); meterTimer = nil
        recorder.stop(); self.recorder = nil
        let url = recordingURL; recordingURL = nil
        restoreAudioSession()
        defer { if let url { try? FileManager.default.removeItem(at: url) } }
        guard heardAudio else {
            cancelDictation()
            statusLabel.text = NSLocalizedString("chat.dictation.noSpeech", comment: "")
            return
        }
        guard let url, let data = try? Data(contentsOf: url), !data.isEmpty else {
            cancelDictation()
            statusLabel.text = NSLocalizedString("chat.voice.error", comment: "")
            return
        }
        pendingDictationAudio = data
        pendingDictationMime = "audio/m4a"
        transcribeDictation()
    }
    private func stopLocalDictation() {
        guard let local = localDictation, let attempt = dictation.recognize() else { return }
        updateDictationUI()
        if localDraftEdited {
            // User edits win over all later Speech callbacks, even if the
            // recognizer would produce a newer hypothesis.
            local.discard(); localDictation = nil; localOriginalDraft = nil
            dictation.cancel(); draftRevision += 1
            restoreAudioSession(); persistDraft(); updateDictationUI()
            statusLabel.text = NSLocalizedString("chat.dictation.review", comment: "")
            return
        }
        recognitionTask = Task { [weak self] in
            guard let self else { return }
            do {
                let captured = try await local.finish()
                defer { try? FileManager.default.removeItem(at: captured.file) }
                guard !Task.isCancelled, isCurrentOwner, dictation.accepts(attempt, context: dictationContext) else { return }
                localDictation = nil
                restoreAudioSession()
                if let text = captured.text,
                   ChatDictationLanguage.matches(text, selected: SessionStore.shared.language),
                   let result = dictation.finish(attempt, context: dictationContext, transcript: text) {
                    localOriginalDraft = nil
                    composer.text = result.text; composer.textColor = .label
                    composer.selectedRange = NSRange(location: result.caret, length: 0)
                    draftRevision += 1
                    persistDraft(); updateDictationUI()
                    statusLabel.text = NSLocalizedString("chat.dictation.review", comment: "")
                } else {
                    guard heardAudio else {
                        cancelDictation()
                        statusLabel.text = NSLocalizedString("chat.dictation.noSpeech", comment: "")
                        return
                    }
                    let data = try Data(contentsOf: captured.file)
                    guard !data.isEmpty, data.count <= 4 * 1024 * 1024 else { throw APIError.decoding }
                    pendingDictationAudio = data; pendingDictationMime = "audio/wav"
                    dictation.fail(attempt)
                    transcribeDictation() // Existing fallback, once, only AFTER explicit Stop.
                }
            } catch {
                guard !Task.isCancelled, isCurrentOwner else { return }
                cancelDictation()
                statusLabel.text = NSLocalizedString("chat.voice.error", comment: "")
            }
        }
    }
    private func sampleDictationLevel() {
        guard let recorder, recorder.isRecording else { return }
        guard isCurrentOwner, !CallManager.shared.hasPhoneAudioSession else {
            cancelDictation()
            statusLabel.text = NSLocalizedString("chat.voice.call_busy", comment: "")
            return
        }
        recorder.updateMeters()
        let db = recorder.averagePower(forChannel: 0)
        if db > -60 { heardAudio = true }
        dictationBar.update(level: min(1, max(0, (db + 60) / 60)))
        dictationBar.configure(mode: .recording, elapsed: Date().timeIntervalSince(dictationStartedAt ?? Date()))
    }
    private func transcribeDictation() {
        guard isCurrentOwner, let data = pendingDictationAudio,
              dictation.capture?.context == dictationContext,
              let attempt = dictation.recognize() else { return }
        recognitionTask?.cancel()
        updateDictationUI()
        statusLabel.text = NSLocalizedString("chat.dictation.recognizing", comment: "")
        recognitionTask = Task { [weak self] in
            guard let self else { return }
            do {
                try Task.checkCancellation()
                let transcript = try await api.prepareTranscribe(audio: data, mimeType: pendingDictationMime)
                try Task.checkCancellation()
                guard isCurrentOwner, dictation.accepts(attempt, context: dictationContext) else { return }
                guard let result = dictation.finish(attempt, context: dictationContext, transcript: transcript) else {
                    cancelDictation()
                    statusLabel.text = NSLocalizedString("chat.dictation.noSpeech", comment: "")
                    return
                }
                pendingDictationAudio = nil
                localOriginalDraft = nil
                composer.text = result.text
                composer.textColor = .label
                composer.selectedRange = NSRange(location: result.caret, length: 0)
                draftRevision += 1
                persistDraft()
                updateDictationUI()
                statusLabel.text = NSLocalizedString("chat.dictation.review", comment: "")
                composer.becomeFirstResponder()
            } catch {
                guard !Task.isCancelled, isCurrentOwner, dictation.accepts(attempt, context: dictationContext) else { return }
                dictation.fail(attempt)
                updateDictationUI()
                statusLabel.text = NSLocalizedString("chat.voice.error", comment: "")
            }
        }
    }
    private func cancelDictation() {
        localDictation?.discard(); localDictation = nil
        if let original = localOriginalDraft {
            composer.text = original; composer.textColor = original.isEmpty ? .secondaryLabel : .label
        }
        localOriginalDraft = nil
        recognitionTask?.cancel(); recognitionTask = nil
        recordingLimitTask?.cancel(); recordingLimitTask = nil
        meterTimer?.invalidate(); meterTimer = nil
        recorder?.stop(); recorder = nil
        if let recordingURL { try? FileManager.default.removeItem(at: recordingURL) }
        recordingURL = nil
        pendingDictationAudio = nil
        dictationStartedAt = nil
        dictation.cancel()
        restoreAudioSession()
        updateDictationUI()
        if isViewLoaded { renderAttachmentStatus() }
    }
    private func updateDictationUI() {
        inputControls.isHidden = dictation.isBusy
        composer.isEditable = !dictation.isBusy || (localDictation != nil && dictation.phase == .recording)
        dictationBar.isHidden = !dictation.isBusy
        switch dictation.phase {
        case .permission: dictationBar.configure(mode: .permission)
        case .recording: dictationBar.configure(mode: .recording, elapsed: Date().timeIntervalSince(dictationStartedAt ?? Date()))
        case .failed: dictationBar.configure(mode: .failed)
        default: dictationBar.configure(mode: .recognizing)
        }
        updateComposerControls()
    }
    private func updateComposerControls() {
        sendButton.isHidden = draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && attachments.isEmpty
        sendButton.isEnabled = isCurrentOwner && !dictation.isBusy && !isSending && !isUploadingAttachment && attachmentRetry == nil
        voiceButton.isEnabled = isCurrentOwner && !dictation.isBusy && !isSending && !isUploadingAttachment && capabilities?.voice.available != false
        if composer.bounds.width > 0 {
            let maxHeight = ceil((composer.font?.lineHeight ?? 20) * 6 + composer.textContainerInset.top + composer.textContainerInset.bottom)
            let height = min(maxHeight, max(44, composer.sizeThatFits(CGSize(width: composer.bounds.width, height: .greatestFiniteMagnitude)).height))
            composer.isScrollEnabled = height >= maxHeight
            if abs((composerHeight?.constant ?? 0) - height) > 0.5 { composerHeight?.constant = height }
        }
    }
    private func persistDraft() {
        guard hasRestoredComposer, isCurrentOwner, let outbox else { return }
        var saved = outbox.composerDrafts
        saved[currentConversation?.id ?? "_new"] = ChatComposerDraft(text: draftText, attachments: attachments)
        outbox.composerDrafts = saved
    }
    private func restoreDraft() {
        let saved = outbox?.composerDrafts[currentConversation?.id ?? "_new"]
        composer.text = saved?.text ?? ""
        composer.textColor = saved?.text.isEmpty == false ? .label : .secondaryLabel
        attachments = saved?.attachments ?? []
        hasRestoredComposer = true
        for attachment in attachments { attachmentCache[attachment.id] = attachment }
        renderAttachmentStatus()
    }
    private func restoreAudioSession() {
        ChatAudioOwnership.shared.endDictation(dictationAudioLease)
        dictationAudioLease = nil
        // Never deactivate another feature's audio when no recording was begun.
        guard previousAudioCategory != nil else { return }
        let session = AVAudioSession.sharedInstance()
        if !CallManager.shared.hasPhoneAudioSession {
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            if let category = previousAudioCategory, let mode = previousAudioMode {
                try? session.setCategory(category, mode: mode, options: previousAudioOptions)
            }
        }
        previousAudioCategory = nil
        previousAudioMode = nil
        previousAudioOptions = []
    }
}
