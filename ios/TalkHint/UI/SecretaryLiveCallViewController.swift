import UIKit
import AVFoundation

/// Live Secretary call monitor («Катя звонит»). The app receives server-mixed
/// call audio. The iPhone microphone is opened ONLY while the owner holds
/// «Шепнуть Кате» (038): that clip goes to the server's STT, never to the
/// other party, and call playback is muted locally while it records.
final class SecretaryLiveCallViewController: UIViewController {
    private let task: APIClient.SecretaryTask
    var taskID: String { task.id }
    private let api: APIClient
    private let scrollView = UIScrollView()
    private let titleLabel = UILabel()
    private let subtitleLabel = UILabel()
    private let minimizeButton = UIButton(type: .system)
    // 038: the single «Вы и Катя» panel and the whisper input under it.
    private let ownerPanel = UIView()
    private let ownerTitleLabel = UILabel()
    private let ownerCountdownLabel = UILabel()
    private let ownerEmptyLabel = UILabel()
    private let ownerEntriesStack = UIStackView()
    private let ownerQuestionContainer = UIView()
    private let ownerQuestionLabel = UILabel()
    private let ownerSkipButton = UIButton(type: .system)
    private let ownerSkipRow = UIStackView()
    private let ownerWarningLabel = UILabel()
    private let whisperMicButton = UIButton(type: .system)
    private let whisperField = UITextField()
    private let whisperSendButton = UIButton(type: .system)
    private let takeoverButton = UIButton(type: .system)
    private(set) var ownerChannel = SecretaryOwnerChannel()
    private(set) var ownerSendTask: Task<Void, Never>?
    private(set) var isRecordingWhisper = false
    private var isSendingOwnerInput = false
    private var whisperAutoStop: DispatchWorkItem?
    private var whisperActivatedSession = false
    private lazy var whisperRecorder: SecretaryWhisperRecording =
        whisperRecorderForTesting ?? SecretaryWhisperRecorder()
    private var clockTimer: Timer?
    private var pendingTranslations: [String: String] = [:]
    private let localStartedAt: Date
    var whisperRecorderForTesting: SecretaryWhisperRecording?
    var microphoneAccessForTesting: (() -> Bool)?
    var now: () -> Date = Date.init
    private let feed = UIStackView()
    private let statusLabel = UILabel()
    private let sourceStatusLabel = UILabel()
    private let audioDiagnosticLabel = UILabel()
    /// 037: shared audio-output picker (iPhone / Speaker / headphones / Bluetooth).
    private let routeControl = CallAudioRouteControl(
        accessibilityIdentifier: "button-secretary-live-speaker",
        style: CallAudioRouteControl.Style(
            diameter: 54, captionFont: .systemFont(ofSize: 11), captionColor: .secondaryLabel,
            background: .secondarySystemBackground, tint: Theme.green,
            activeBackground: Theme.green.withAlphaComponent(0.12), activeTint: Theme.green,
            borderWidth: 0, spacing: 4))
    private let endButton = UIButton(type: .system)
    private let retryButton = UIButton(type: .system)
    private var monitorState = SecretaryMonitorState()
    private var monitorError: String?
    private var audioRecovery = SecretaryMonitorRecovery()
    private var isAudioInterrupted = false
    private var manualAudioResumeRequired = false
    private var lastRenderedAt = Date()
    private var receivedFrames = 0
    private var playedBuffers = 0
    private var hasSourceMonitoring = false
    private var sourceConnected: Bool?
    private var sourceReconnectSupported: Bool?
    private var guestTrackReceived: Bool?
    private var secretaryTrackReceived: Bool?
    private var sourceTransport: String?
    private var audioWatchdog: Timer?
    private var lastAudioAt = Date()
    private var audioRecoveryWork: DispatchWorkItem?
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var stream: SecretaryLiveCallStream?
    /// Screen default is the loudspeaker, but only when no headphones/Bluetooth
    /// are connected (037). `userChoseSpeaker` records an explicit menu choice.
    private var isSpeaker = true
    private var userChoseSpeaker = false
    private var didEnd = false
    private var audioSessionActive = false
    private var isMonitorVisible = false
    private var reconnectWork: DispatchWorkItem?
    private var connectionTimeout: DispatchWorkItem?
    private var reconnectAttempt = 0
    private var renderedTranscript: String?
    private var turnCardsByID: [String: SecretaryTurnCard] = [:]
    var onFeedSubscriptionRequested: (() -> Void)?
    var audioPlaybackConfigurationForTesting: (() -> Bool)?
    var audioPlaybackIsReadyForTesting: (() -> Bool)?
    var audioEnqueueForTesting: ((Data, String) -> Bool)?
    var feedConnectionForTesting: (() -> Void)?
    var onCallEnded: (() -> Void)?

    init(task: APIClient.SecretaryTask, api: APIClient = .shared) {
        self.task = task
        self.api = api
        localStartedAt = task.createdAt.map { min($0, Date()) } ?? Date()
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        title = NSLocalizedString("secretary.live.title", comment: "")
        navigationItem.hidesBackButton = true
        buildUI()
        observeLifecycle()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        isMonitorVisible = true
        // 038: the global return strip hides while this screen is on top.
        SecretaryLiveCallCenter.shared.liveScreenDidAppear(taskID: task.id)
        guard !didEnd else { return }
        startClock()
        // A task already known to be terminal wins over any audio-source state.
        if let result = Self.terminalResult(status: task.status, outcome: task.outcome) {
            finishLiveCall(result: result)
            return
        }
        if canPlaySourceAudio {
            _ = configureAudioPlayback()
        } else {
            showSourceUnavailable()
        }
        // Subscribe to the read-only monitor feed even when the last reported
        // source state was absent. It may have started while this screen was away.
        connectStream()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        isMonitorVisible = false
        // 038: a whisper never keeps recording off-screen; the strip shows the way back.
        finishWhisperRecording(send: false)
        stopClock()
        view.endEditing(true)
        SecretaryLiveCallCenter.shared.liveScreenDidDisappear(taskID: task.id)
        connectionTimeout?.cancel()
        reconnectWork?.cancel()
        stream?.disconnect()
        stream = nil
        // Leaving this read-only monitor must not hang up the server's call.
        stopPlayback()
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        clockTimer?.invalidate()
        whisperAutoStop?.cancel()
        stream?.disconnect()
        stopPlayback()
    }

    private func buildUI() {
        statusLabel.text = NSLocalizedString(
            hasSourceMonitoring ? "secretary.live.feed_connecting" : "secretary.live.connecting",
            comment: "")
        statusLabel.font = .systemFont(ofSize: 12, weight: .medium)
        statusLabel.textColor = .secondaryLabel
        statusLabel.numberOfLines = 2
        statusLabel.textAlignment = .center
        statusLabel.accessibilityIdentifier = "text-secretary-live-status"

        spinner.hidesWhenStopped = true
        spinner.startAnimating()

        // 038 header: «Катя звонит» + «<number> · 02:14».
        titleLabel.text = NSLocalizedString("secretary.live.title", comment: "")
        titleLabel.font = .systemFont(ofSize: 24, weight: .bold)
        titleLabel.textColor = .label
        titleLabel.textAlignment = .center
        titleLabel.accessibilityIdentifier = "text-secretary-live-title"
        subtitleLabel.font = .systemFont(ofSize: 15, weight: .medium)
        subtitleLabel.textColor = .secondaryLabel
        subtitleLabel.textAlignment = .center
        subtitleLabel.lineBreakMode = .byTruncatingMiddle
        subtitleLabel.accessibilityIdentifier = "text-secretary-live-subtitle"
        refreshSubtitle()

        minimizeButton.setImage(UIImage(systemName: "chevron.down"), for: .normal)
        minimizeButton.tintColor = .secondaryLabel
        minimizeButton.accessibilityIdentifier = "button-secretary-live-minimize"
        minimizeButton.accessibilityLabel = NSLocalizedString("secretary.live.minimize", comment: "")
        minimizeButton.addTarget(self, action: #selector(minimizeTapped), for: .touchUpInside)
        minimizeButton.translatesAutoresizingMaskIntoConstraints = false
        let titleRow = UIView()
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleRow.addSubview(titleLabel)
        titleRow.addSubview(minimizeButton)
        NSLayoutConstraint.activate([
            titleLabel.topAnchor.constraint(equalTo: titleRow.topAnchor),
            titleLabel.bottomAnchor.constraint(equalTo: titleRow.bottomAnchor),
            titleLabel.centerXAnchor.constraint(equalTo: titleRow.centerXAnchor),
            titleLabel.leadingAnchor.constraint(greaterThanOrEqualTo: minimizeButton.trailingAnchor, constant: 4),
            minimizeButton.leadingAnchor.constraint(equalTo: titleRow.leadingAnchor),
            minimizeButton.centerYAnchor.constraint(equalTo: titleLabel.centerYAnchor),
            minimizeButton.widthAnchor.constraint(equalToConstant: 44),
            minimizeButton.heightAnchor.constraint(equalToConstant: 44),
        ])

        retryButton.setTitle(NSLocalizedString("secretary.live.retry", comment: ""), for: .normal)
        retryButton.titleLabel?.font = .systemFont(ofSize: 13, weight: .semibold)
        retryButton.isHidden = true
        retryButton.accessibilityIdentifier = "button-secretary-live-retry"
        retryButton.addTarget(self, action: #selector(retryConnection), for: .touchUpInside)
        let statusRow = UIStackView(arrangedSubviews: [spinner, statusLabel, retryButton])
        statusRow.axis = .horizontal
        statusRow.alignment = .center
        statusRow.spacing = 8
        statusRow.distribution = .fill
        statusRow.translatesAutoresizingMaskIntoConstraints = false

        sourceStatusLabel.font = .systemFont(ofSize: 11)
        sourceStatusLabel.textColor = .secondaryLabel
        // Compact: the transcript keeps the top of the screen (038 layout).
        sourceStatusLabel.numberOfLines = 3
        sourceStatusLabel.textAlignment = .center
        sourceStatusLabel.isHidden = true
        sourceStatusLabel.accessibilityIdentifier = "text-secretary-source-status"

        audioDiagnosticLabel.font = .monospacedSystemFont(ofSize: 10, weight: .regular)
        audioDiagnosticLabel.textColor = .secondaryLabel
        audioDiagnosticLabel.numberOfLines = 3
        audioDiagnosticLabel.textAlignment = .center
        audioDiagnosticLabel.isHidden = true
        audioDiagnosticLabel.accessibilityIdentifier = "text-secretary-audio-diagnostic"

        feed.axis = .vertical
        feed.spacing = 10
        feed.accessibilityIdentifier = "feed-secretary-live-transcript"
        feed.translatesAutoresizingMaskIntoConstraints = false
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.alwaysBounceVertical = true
        scrollView.accessibilityIdentifier = "scroll-secretary-live-transcript"
        scrollView.addSubview(feed)

        routeControl.presenter = self
        routeControl.canChangeRoute = { [weak self] in self?.canChangeAudioRoute ?? false }
        routeControl.onRouteSelected = { [weak self] choice in self?.routeSelected(choice) }
        routeControl.onRouteFailure = { [weak self] _, error in
            self?.reportAudioFailure("output_route:\(SecretaryAudioPlayer.safeErrorCode(error as NSError))")
        }
        // 038 bottom bar: sound menu (037) · «Завершить» · «Перехватить».
        endButton.setImage(UIImage(systemName: "phone.down.fill"), for: .normal)
        endButton.tintColor = .white
        endButton.backgroundColor = .systemRed
        endButton.layer.cornerRadius = 32
        endButton.widthAnchor.constraint(equalToConstant: 64).isActive = true
        endButton.heightAnchor.constraint(equalToConstant: 64).isActive = true
        endButton.accessibilityIdentifier = "button-secretary-live-end"
        endButton.accessibilityLabel = NSLocalizedString("secretary.live.end", comment: "")
        endButton.addTarget(self, action: #selector(endCallTapped), for: .touchUpInside)

        configureCircle(takeoverButton, symbol: "person", color: .label)
        takeoverButton.accessibilityIdentifier = "button-secretary-live-takeover"
        takeoverButton.accessibilityLabel = NSLocalizedString("secretary.live.takeover", comment: "")
        takeoverButton.addTarget(self, action: #selector(takeoverTapped), for: .touchUpInside)

        let controls = UIStackView(arrangedSubviews: [
            routeControl,
            verticalControl(button: endButton, caption: caption("secretary.live.end")),
            verticalControl(button: takeoverButton, caption: caption("secretary.live.takeover")),
        ])
        controls.axis = .horizontal
        controls.alignment = .bottom
        controls.distribution = .equalCentering
        controls.accessibilityIdentifier = "bar-secretary-live-controls"
        controls.translatesAutoresizingMaskIntoConstraints = false

        buildOwnerPanel()
        let inputRow = buildWhisperInput()

        let header = UIStackView(arrangedSubviews: [
            titleRow, subtitleLabel, statusRow, sourceStatusLabel, audioDiagnosticLabel,
        ])
        header.axis = .vertical
        header.alignment = .fill
        header.spacing = 4
        header.setCustomSpacing(8, after: subtitleLabel)
        header.translatesAutoresizingMaskIntoConstraints = false
        scrollView.backgroundColor = .secondarySystemBackground
        view.addSubview(header)
        view.addSubview(scrollView)
        view.addSubview(ownerPanel)
        view.addSubview(inputRow)
        view.addSubview(controls)
        // Bars pinned to the bottom: when the keyboard is up, the input row stays
        // above it and the transcript shrinks; nothing floats over the feed.
        let controlsAtBottom = controls.bottomAnchor.constraint(
            equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -10)
        controlsAtBottom.priority = .defaultHigh
        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 6),
            header.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 12),
            header.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -12),

            scrollView.topAnchor.constraint(equalTo: header.bottomAnchor, constant: 10),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: ownerPanel.topAnchor, constant: -10),

            feed.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: 14),
            feed.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor, constant: -14),
            feed.leadingAnchor.constraint(equalTo: scrollView.frameLayoutGuide.leadingAnchor, constant: 16),
            feed.trailingAnchor.constraint(equalTo: scrollView.frameLayoutGuide.trailingAnchor, constant: -16),

            ownerPanel.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 14),
            ownerPanel.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -14),
            ownerPanel.bottomAnchor.constraint(equalTo: inputRow.topAnchor, constant: -10),

            inputRow.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 14),
            inputRow.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -14),
            inputRow.bottomAnchor.constraint(lessThanOrEqualTo: view.keyboardLayoutGuide.topAnchor, constant: -8),

            controls.topAnchor.constraint(equalTo: inputRow.bottomAnchor, constant: 12),
            controls.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 36),
            controls.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -36),
            controlsAtBottom,
        ])
        renderOwnerPanel()
    }

    private func caption(_ key: String) -> UILabel {
        let label = UILabel()
        label.text = NSLocalizedString(key, comment: "")
        label.font = .systemFont(ofSize: 12, weight: .medium)
        label.textColor = .secondaryLabel
        label.textAlignment = .center
        return label
    }

    private func configureCircle(_ button: UIButton, symbol: String, color: UIColor) {
        button.setImage(UIImage(systemName: symbol), for: .normal)
        button.tintColor = color
        button.backgroundColor = .secondarySystemBackground
        button.layer.cornerRadius = 27
        button.widthAnchor.constraint(equalToConstant: 54).isActive = true
        button.heightAnchor.constraint(equalToConstant: 54).isActive = true
    }

    private func verticalControl(button: UIButton, caption: UILabel) -> UIView {
        let stack = UIStackView(arrangedSubviews: [button, caption])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 4
        return stack
    }

    private func configureAudioPlayback() -> Bool {
        guard isMonitorVisible, !didEnd, !isAudioInterrupted,
              !manualAudioResumeRequired else { return false }
        if let audioPlaybackConfigurationForTesting {
            return audioPlaybackConfigurationForTesting()
        }
        guard !CallManager.shared.hasPhoneAudioSession else {
            stopPlayback()
            reportAudioFailure("phone_audio_busy")
            setConnectionFailure(NSLocalizedString("secretary.live.audio_interrupted", comment: ""))
            return false
        }
        var stage = "session_category"
        do {
            let session = AVAudioSession.sharedInstance()
            // playAndRecord supplies a controllable receiver/speaker route. No
            // input node, tap, recorder, or microphone permission is used.
            try session.setCategory(.playAndRecord, mode: .default,
                                    options: [.allowBluetooth])
            stage = "session_activation"
            try session.setActive(true)
            audioSessionActive = true
            stage = "output_route"
            // 037: connected headphones/Bluetooth win over the speaker default.
            try session.overrideOutputAudioPort(CallAudioRoutePolicy.startOverride(
                defaultSpeaker: isSpeaker, userChoseSpeaker: userChoseSpeaker, session: session))
            guard SecretaryAudioPlayer.shared.start() else {
                let code = SecretaryAudioPlayer.shared.lastFailure ?? "engine_start"
                stopPlayback()
                reportAudioFailure(code)
                return false
            }
            monitorState.resetAudio()
            lastAudioAt = Date()
            lastRenderedAt = Date()
            NSLog("[SecretaryMonitor] route=%@ rate=%.0f volume=%.2f",
                  session.currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: ","),
                  session.sampleRate, session.outputVolume)
            SecretaryAudioPlayer.shared.onPlayed = { [weak self] in
                self?.recordAudioPlayback()
            }
            updateRouteControl()
            startAudioWatchdog()
            return true
        } catch {
            let failure = error as NSError
            NSLog("[SecretaryAudio] session failed (%@:%ld)", failure.domain, failure.code)
            stopPlayback()
            reportAudioFailure("\(stage):\(SecretaryAudioPlayer.safeErrorCode(failure))")
            return false
        }
    }

    private func startAudioWatchdog() {
        audioWatchdog?.invalidate()
        audioWatchdog = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            guard let self, self.isMonitorVisible, !self.didEnd,
                  self.monitorState.connected, self.canPlaySourceAudio,
                  !self.isAudioInterrupted else { return }
            if !self.isLocalAudioReady {
                self.attemptLocalAudioRecovery()
                return
            }
            if Date().timeIntervalSince(self.lastAudioAt) > 8 {
                self.setConnectionFailure(NSLocalizedString("secretary.live.audio_missing", comment: ""))
            } else if self.monitorState.received,
                      Date().timeIntervalSince(self.lastRenderedAt) > 8 {
                self.reportAudioFailure("playback_stalled")
                self.attemptLocalAudioRecovery()
            }
        }
    }

    private func observeLifecycle() {
        NotificationCenter.default.addObserver(
            self, selector: #selector(audioConfigurationChanged),
            name: .AVAudioEngineConfigurationChange, object: SecretaryAudioPlayer.shared.engine)
        NotificationCenter.default.addObserver(
            self, selector: #selector(audioInterrupted(_:)),
            name: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance())
        NotificationCenter.default.addObserver(
            self, selector: #selector(appDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(
            self, selector: #selector(appDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc private func audioConfigurationChanged() {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in self?.audioConfigurationChanged() }
            return
        }
        guard isMonitorVisible, !didEnd, audioSessionActive, !isAudioInterrupted else { return }
        audioRecoveryWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.isMonitorVisible, !self.didEnd, self.audioSessionActive,
                  !self.isAudioInterrupted else { return }
            self.reportAudioFailure("audio_configuration_changed")
            self.attemptLocalAudioRecovery()
        }
        audioRecoveryWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: work)
    }

    private func connectStream() {
        guard isMonitorVisible, !didEnd, UIApplication.shared.applicationState == .active else { return }
        onFeedSubscriptionRequested?()
        if let feedConnectionForTesting {
            resetFeedObservation()
            feedConnectionForTesting()
            return
        }
        guard let token = SessionStore.shared.token, !token.isEmpty else {
            setConnectionFailure(NSLocalizedString("secretary.live.sign_in", comment: ""))
            return
        }
        stream?.disconnect()
        resetFeedObservation()
        lastAudioAt = Date()
        startAudioWatchdog()
        let liveStream = SecretaryLiveCallStream(taskID: task.id, token: token)
        stream = liveStream
        liveStream.onMessage = { [weak self, weak liveStream] message in
            guard let self, self.stream === liveStream else { return }
            self.receive(message)
        }
        liveStream.onDisconnect = { [weak self, weak liveStream] error in
            guard let self, self.stream === liveStream else { return }
            self.handleDisconnect(error)
        }
        liveStream.connect()
        spinner.startAnimating()
        if monitorError == nil {
            statusLabel.textColor = .secondaryLabel
            statusLabel.text = NSLocalizedString(
                hasSourceMonitoring ? "secretary.live.feed_connecting" : "secretary.live.connecting",
                comment: "")
            retryButton.isHidden = true
        } else { refreshMonitorStatus() }
        let timeout = DispatchWorkItem { [weak self, weak liveStream] in
            guard let self, let liveStream, self.stream === liveStream, !self.didEnd else { return }
            liveStream.disconnect()
            self.handleDisconnect(nil)
        }
        connectionTimeout?.cancel()
        connectionTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: timeout)
    }

    func receive(_ message: [String: Any]) {
        guard isMonitorVisible, !didEnd, let type = message["type"] as? String else { return }
        if type == "snapshot", let snapshot = message["task"] as? [String: Any],
           Self.terminalResult(snapshot) != nil {
            // The server snapshot is authoritative: a terminal result is accepted
            // before (and instead of) its audio-source metadata.
            renderSnapshot(snapshot)
            return
        }
        if let monitoring = message["monitoring"] as? [String: Any] {
            applyMonitoring(monitoring)
        } else if type == "monitor_state" {
            // monitor_state carries these fields at the top level. Older GPT
            // servers omit the capability entirely and retain legacy behavior.
            applyMonitoring(message)
        }
        connectionTimeout?.cancel()
        connectionTimeout = nil
        switch type {
        case "snapshot":
            reconnectAttempt = 0
            spinner.stopAnimating()
            monitorState.connect()
            if let snapshot = message["task"] as? [String: Any] {
                renderSnapshot(snapshot)
            }
            refreshMonitorStatus()
        case "turn":
            guard let role = message["role"] as? String,
                  let text = message["text"] as? String, !text.isEmpty else { return }
            spinner.stopAnimating()
            monitorState.connect()
            refreshMonitorStatus()
            let turnId = message["turnId"] as? String
            upsertTurn(id: turnId, role: role, text: text, translation: nil)
        case "monitor_state":
            spinner.stopAnimating()
            monitorState.connect()
            refreshMonitorStatus()
        case "subtitle":
            // 038: each turn shows its original plus the translation.
            guard let turnId = message["turnId"] as? String,
                  let translation = message["translation"] as? String else { return }
            applyTranslation(turnID: turnId, translation: translation)
        case "subtitle_unavailable":
            break // The original stays; a missing translation is not an error.
        case "owner_question", "owner_question_resolved", "whisper_ack":
            if let event = SecretaryOwnerEvent.decode(message) { applyOwnerEvent(event) }
        case "audio":
            if hasSourceMonitoring, sourceConnected != true { return }
            guard !isAudioInterrupted, !manualAudioResumeRequired,
                  !CallManager.shared.hasPhoneAudioSession else { return }
            guard let role = message["role"] as? String,
                  ["guest", "secretary"].contains(role),
                  let payload = message["payload"] as? String,
                  payload.count <= 32_000,
                  let data = Data(base64Encoded: payload), !data.isEmpty,
                  data.count <= 24_000 else {
                reportAudioFailure("invalid_audio_frame")
                return
            }
            receivedFrames += 1
            guard isLocalAudioReady else {
                reportAudioFailure(audioRecovery.failure ?? "player_not_ready")
                attemptLocalAudioRecovery()
                return
            }
            guard audioEnqueueForTesting?(data, role) ??
                    SecretaryAudioPlayer.shared.enqueue(muLaw: data, role: role) else {
                reportAudioFailure(SecretaryAudioPlayer.shared.lastFailure ?? "enqueue_failed")
                return
            }
            lastAudioAt = Date()
            monitorState.receiveAudio()
            refreshMonitorStatus()
        case "status":
            guard let status = message["status"] as? String else { return }
            if let result = Self.terminalResult(status: status, outcome: message["outcome"] as? String) {
                finishLiveCall(result: result)
            } else { refreshMonitorStatus() }
        default:
            break
        }
    }

    private var canPlaySourceAudio: Bool {
        // Missing metadata is the legacy GPT behavior. For the Retell source
        // protocol, wait for server confirmation before opening playback.
        !hasSourceMonitoring || sourceConnected == true
    }

    private var isLocalAudioReady: Bool {
        audioPlaybackIsReadyForTesting?() ?? SecretaryAudioPlayer.shared.isReady
    }

    func recordAudioPlayback() {
        guard isMonitorVisible, !didEnd, !isAudioInterrupted, !manualAudioResumeRequired,
              !CallManager.shared.hasPhoneAudioSession else { return }
        lastRenderedAt = Date()
        playedBuffers += 1
        monitorState.renderAudio()
        if monitorState.played {
            audioRecovery.rendered()
            monitorError = nil
            audioDiagnosticLabel.isHidden = true
            retryButton.isHidden = true
        }
        refreshMonitorStatus()
    }

    /// Server track receipt is intentionally separate from local playback:
    /// received packets cannot prove that audio was audible on this phone.
    func applyMonitoring(_ fields: [String: Any]) {
        // After a terminal call result, late monitor/source updates are stale.
        guard !didEnd else { return }
        let wasConnected = sourceConnected
        hasSourceMonitoring = true
        sourceTransport = fields["transport"] as? String
        sourceConnected = fields["sourceConnected"] as? Bool
        sourceReconnectSupported = fields["sourceReconnectSupported"] as? Bool
        guestTrackReceived = fields["guestReceived"] as? Bool
        secretaryTrackReceived = fields["secretaryReceived"] as? Bool
        updateSourceStatus()

        guard isMonitorVisible, !didEnd else { return }
        if sourceConnected == true, wasConnected != true {
            // The server says an existing source is connected. Re-arm only
            // local playback; never issue a source-start request.
            retryButton.isHidden = true
            guard configureAudioPlayback() else { return }
            refreshMonitorStatus()
        } else if sourceConnected != true {
            showSourceUnavailable()
        }
    }

    private func updateSourceStatus() {
        guard hasSourceMonitoring else {
            sourceStatusLabel.isHidden = true
            return
        }
        sourceStatusLabel.isHidden = false
        retryButton.setTitle(
            NSLocalizedString("secretary.live.feed_retry", comment: ""), for: .normal)
        if sourceConnected == true {
            sourceStatusLabel.text = String(
                format: NSLocalizedString("secretary.live.source.connected", comment: ""),
                sourceTransport ?? "—",
                localizedTrackReceipt(guestTrackReceived),
                localizedTrackReceipt(secretaryTrackReceived))
            sourceStatusLabel.textColor = .secondaryLabel
        } else if sourceConnected == false && sourceReconnectSupported == false {
            sourceStatusLabel.text = NSLocalizedString("secretary.live.source.unavailable", comment: "")
            // Monitoring is read-only; a lost audio feed does NOT mean the PSTN call failed.
            sourceStatusLabel.textColor = .systemOrange
        } else {
            sourceStatusLabel.text = NSLocalizedString("secretary.live.source.unknown", comment: "")
            sourceStatusLabel.textColor = .systemOrange
        }
    }

    private func localizedTrackReceipt(_ received: Bool?) -> String {
        guard let received else {
            return NSLocalizedString("secretary.live.source.receipt_unknown", comment: "")
        }
        return NSLocalizedString(
            received ? "secretary.live.source.received" : "secretary.live.source.not_received",
            comment: "")
    }

    private func showSourceUnavailable() {
        guard hasSourceMonitoring, sourceConnected != true else { return }
        // A missing source affects only local audio playback. The read-only feed
        // remains subscribed for transcript, status, and later source updates.
        monitorState.resetAudio()
        stopPlayback()
        if monitorError == NSLocalizedString("secretary.live.audio_missing", comment: ""),
           audioRecovery.failure == nil {
            self.monitorError = nil
        }
        if monitorState.connected { refreshMonitorStatus() }
    }

    // Shared rendering entry points are internal so UIKit regression tests can
    // replay real feed data without starting audio, transport or a phone call.
    func renderSnapshot(_ snapshot: [String: Any]) {
        let terminal = Self.terminalResult(snapshot)
        defer {
            if let terminal { finishLiveCall(result: terminal) }
        }
        if let terminal, !didEnd { statusLabel.text = Self.resultTitle(terminal) }
        if let turns = snapshot["transcriptTurns"] as? [[String: Any]], !turns.isEmpty {
            for turn in turns {
                guard let id = turn["id"] as? String,
                      let role = turn["role"] as? String,
                      let text = turn["text"] as? String, !text.isEmpty else { continue }
                upsertTurn(
                    id: id,
                    role: role,
                    text: text,
                    translation: turn["translation"] as? String)
            }
            return
        }
        guard let transcript = snapshot["transcript"] else { return }
        if let text = transcript as? String, !text.isEmpty, text != renderedTranscript {
            renderedTranscript = text
            turnCardsByID.removeAll()
            feed.arrangedSubviews.forEach { $0.removeFromSuperview() }
            for line in text.components(separatedBy: .newlines) where !line.isEmpty {
                if let colon = line.firstIndex(of: ":") {
                    let rawRole = String(line[..<colon]).trimmingCharacters(in: .whitespacesAndNewlines)
                    let role = rawRole.lowercased()
                    switch role {
                    case "secretary", "assistant":
                        appendTurn(role: "secretary", text: String(line[line.index(after: colon)...]))
                    case "guest", "other party":
                        appendTurn(role: "guest", text: String(line[line.index(after: colon)...]))
                    default:
                        appendTurn(role: "transcript", text: line)
                    }
                } else {
                    appendTurn(role: "transcript", text: line)
                }
            }
        }
    }

    func upsertTurn(id: String?, role: String, text: String, translation: String?) {
        let pending = id.flatMap { pendingTranslations.removeValue(forKey: $0) }
        let translated = translation.flatMap { $0.isEmpty ? nil : $0 } ?? pending
        if let id, let existing = turnCardsByID[id] {
            existing.update(text: text)
            if let translated { existing.updateTranslation(translated) }
            return
        }
        guard let card = appendTurn(role: role, text: text, translation: translated) else { return }
        if let id { turnCardsByID[id] = card }
    }

    /// 038: `subtitle` — the translation of an already shown turn into the app
    /// language. A subtitle that arrives first waits for its turn.
    func applyTranslation(turnID: String, translation: String) {
        let trimmed = translation.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if let card = turnCardsByID[turnID] {
            card.updateTranslation(trimmed)
        } else {
            pendingTranslations[turnID] = trimmed
        }
    }

    private final class SecretaryTurnCard {
        let bubble: UIView
        let originalLabel: UILabel
        let translationLabel: UILabel

        init(bubble: UIView, originalLabel: UILabel, translationLabel: UILabel) {
            self.bubble = bubble
            self.originalLabel = originalLabel
            self.translationLabel = translationLabel
        }

        func update(text: String) {
            originalLabel.text = text
            if let translation = translationLabel.text { updateTranslation(translation) }
        }

        /// A translation identical to the original adds nothing and stays hidden.
        func updateTranslation(_ translation: String) {
            translationLabel.text = translation
            translationLabel.isHidden = Self.sameText(translation, originalLabel.text ?? "")
        }

        static func sameText(_ lhs: String, _ rhs: String) -> Bool {
            lhs.trimmingCharacters(in: .whitespacesAndNewlines)
                .caseInsensitiveCompare(rhs.trimmingCharacters(in: .whitespacesAndNewlines)) == .orderedSame
        }
    }

    @discardableResult
    private func appendTurn(role: String, text: String, translation: String? = nil) -> SecretaryTurnCard? {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        let normalizedRole = role.lowercased()
        let isSecretary = normalizedRole == "secretary" || normalizedRole == "assistant"
        let isGuest = normalizedRole == "guest"
        // 038 (mockup): Katya on the right in light green, the other party on
        // the left in a white card; role caption, original, then translation.
        let roleLabel = UILabel()
        roleLabel.font = .systemFont(ofSize: 12, weight: .heavy)
        roleLabel.textColor = isSecretary ? Theme.greenDark : .secondaryLabel
        roleLabel.accessibilityIdentifier = "text-secretary-turn-role"
        if isSecretary {
            roleLabel.text = NSLocalizedString("secretary.live.role.secretary", comment: "").uppercased()
        } else if isGuest {
            roleLabel.text = NSLocalizedString("secretary.live.role.guest", comment: "").uppercased()
        } else {
            roleLabel.isHidden = true
        }

        let label = UILabel()
        label.text = text
        label.font = .preferredFont(forTextStyle: .body)
        label.textColor = .label
        label.numberOfLines = 0
        label.accessibilityIdentifier = "text-secretary-turn-original"
        label.translatesAutoresizingMaskIntoConstraints = false

        let translationLabel = UILabel()
        translationLabel.font = .systemFont(ofSize: 14)
        translationLabel.textColor = isSecretary ? Theme.greenDark : .secondaryLabel
        translationLabel.numberOfLines = 0
        translationLabel.accessibilityIdentifier = "text-secretary-turn-translation"
        translationLabel.isHidden = true
        let labels = UIStackView(arrangedSubviews: [roleLabel, label, translationLabel])
        labels.axis = .vertical
        labels.spacing = 3
        labels.translatesAutoresizingMaskIntoConstraints = false

        let bubble = UIView()
        bubble.accessibilityIdentifier = "card-secretary-turn-\(isGuest ? "guest" : (isSecretary ? "secretary" : "transcript"))"
        bubble.backgroundColor = isSecretary ? Self.katyaBubbleColor :
            (isGuest ? .systemBackground : .tertiarySystemBackground)
        if isGuest {
            bubble.layer.borderWidth = 1
            bubble.layer.borderColor = UIColor.separator.cgColor
        }
        bubble.layer.cornerRadius = 18
        bubble.translatesAutoresizingMaskIntoConstraints = false
        bubble.addSubview(labels)
        NSLayoutConstraint.activate([
            labels.topAnchor.constraint(equalTo: bubble.topAnchor, constant: 10),
            labels.bottomAnchor.constraint(equalTo: bubble.bottomAnchor, constant: -10),
            labels.leadingAnchor.constraint(equalTo: bubble.leadingAnchor, constant: 14),
            labels.trailingAnchor.constraint(equalTo: bubble.trailingAnchor, constant: -14),
        ])
        let card = SecretaryTurnCard(bubble: bubble, originalLabel: label, translationLabel: translationLabel)
        if let translation, !translation.isEmpty { card.updateTranslation(translation) }
        let row = UIStackView(arrangedSubviews: isSecretary ? [UIView(), bubble] : [bubble, UIView()])
        row.axis = .horizontal
        row.alignment = .top
        feed.addArrangedSubview(row)
        // A cross-view constraint may only be activated after both views have
        // a common ancestor. Activating this before insertion crashes on the
        // first live turn and on replaying any non-empty snapshot.
        bubble.widthAnchor.constraint(lessThanOrEqualTo: feed.widthAnchor, multiplier: 0.88).isActive = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let bottom = CGPoint(x: 0, y: max(0, self.scrollView.contentSize.height - self.scrollView.bounds.height))
            self.scrollView.setContentOffset(bottom, animated: true)
        }
        return card
    }

    private static let katyaBubbleColor = UIColor { traits in
        traits.userInterfaceStyle == .dark ? Theme.green.withAlphaComponent(0.22) : Theme.greenBg
    }

    private func handleDisconnect(_ error: Error?) {
        guard isMonitorVisible, !didEnd else { return }
        spinner.stopAnimating()
        audioWatchdog?.invalidate()
        monitorState.reset()
        if canPlaySourceAudio {
            SecretaryAudioPlayer.shared.stop()
        } else {
            stopPlayback()
        }
        if let error = error as NSError? {
            NSLog("[SecretaryMonitor] feed disconnected (%@:%ld)", error.domain, error.code)
        }
        reconnectAttempt += 1
        if reconnectAttempt > 5 {
            setConnectionFailure(NSLocalizedString("secretary.live.connection_lost", comment: ""))
            return
        }
        let reconnectKey = hasSourceMonitoring
            ? "secretary.live.feed_reconnecting"
            : "secretary.live.reconnecting"
        statusLabel.text = String(format: NSLocalizedString(reconnectKey, comment: ""),
                                  reconnectAttempt, 5)
        if audioRecovery.failure != nil { refreshMonitorStatus() }
        let delay = min(Double(reconnectAttempt) * 1.5, 6)
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            if self.canPlaySourceAudio {
                _ = self.configureAudioPlayback()
            } else {
                self.showSourceUnavailable()
            }
            self.connectStream()
        }
        reconnectWork?.cancel()
        reconnectWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
        _ = error
    }

    private func setConnectionFailure(_ text: String) {
        // A late feed/audio failure must not replace an accepted call result.
        guard !didEnd else { return }
        monitorError = text
        spinner.stopAnimating()
        statusLabel.text = text
        statusLabel.textColor = .systemRed
        retryButton.isHidden = didEnd
    }

    /// Testable without opening a socket or reading credentials.
    func resetFeedObservation() {
        monitorState.reset()
        // Feed reconnection cannot repair or erase a local audio failure.
        if audioRecovery.failure == nil { monitorError = nil }
        refreshMonitorStatus()
    }

    func reportAudioFailure(_ code: String) {
        let changed = audioRecovery.failure != code
        audioRecovery.recordFailure(code)
        setConnectionFailure(NSLocalizedString("secretary.live.audio_failed", comment: ""))
        let session = AVAudioSession.sharedInstance()
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        // Only codes and counters: never phone, transcript, payload, token or URL.
        audioDiagnosticLabel.text = "\(code) · retry \(audioRecovery.attempts)/3\n" +
            "rx \(receivedFrames) · played \(playedBuffers) · \(version)(\(build)) · iOS \(UIDevice.current.systemVersion)\n" +
            "\(session.currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: ",")) · " +
            "\(Int(session.sampleRate)) Hz · volume \(Int(session.outputVolume * 100))%"
        audioDiagnosticLabel.isHidden = false
        if changed { NSLog("[SecretaryMonitor] local failure=%@", code) }
        if isMonitorVisible, !didEnd, audioWatchdog?.isValid != true { startAudioWatchdog() }
    }

    private func attemptLocalAudioRecovery() {
        guard isMonitorVisible, !didEnd, canPlaySourceAudio, !isAudioInterrupted,
              !manualAudioResumeRequired,
              !CallManager.shared.hasPhoneAudioSession,
              audioRecovery.requestAttempt(now: ProcessInfo.processInfo.systemUptime) else { return }
        SecretaryAudioPlayer.shared.stop()
        _ = configureAudioPlayback()
        // Keep an earlier failure visible until a real playback callback.
        if let failure = audioRecovery.failure { reportAudioFailure(failure) }
    }

    private func refreshMonitorStatus() {
        guard !didEnd else { return }
        if let monitorError {
            statusLabel.text = monitorError
            statusLabel.textColor = .systemRed
            retryButton.isHidden = didEnd
        } else {
            statusLabel.text = NSLocalizedString(monitorState.statusKey, comment: "")
            statusLabel.textColor = .secondaryLabel
        }
    }

    @objc private func retryConnection() {
        guard isMonitorVisible, !didEnd, !isAudioInterrupted else { return }
        reconnectAttempt = 0
        audioRecovery.retryByOwner()
        manualAudioResumeRequired = false // Explicit owner retry, unlike auto-resume.
        statusLabel.textColor = .secondaryLabel
        if canPlaySourceAudio { _ = configureAudioPlayback() }
        else { showSourceUnavailable() }
        connectStream()
    }

    private static func normalized(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            .replacingOccurrences(of: "-", with: "_")
    }

    private static func isTerminal(_ status: String) -> Bool {
        ["completed", "failed", "cancelled", "canceled", "no_answer", "busy", "needs_action", "unknown",
         "ended", "hangup", "hung_up", "disconnected"]
            .contains(normalized(status))
    }

    /// Final result of the current attempt, or `nil` while the call is active.
    /// `outcome` is trusted only together with a terminal status, so a stale
    /// `not_reached` from an earlier attempt cannot end a new active call.
    /// Audio-source state never takes part in this decision.
    static func terminalResult(status: String?, outcome: String?) -> String? {
        guard let raw = status, isTerminal(raw) else { return nil }
        let value = normalized(raw)
        // busy/failed/cancelled keep their own, more specific result.
        if ["no_answer", "busy", "failed", "cancelled", "canceled"].contains(value) { return value }
        if let outcome, normalized(outcome) == "not_reached" { return "no_answer" }
        return value
    }

    static func terminalResult(_ snapshot: [String: Any]) -> String? {
        terminalResult(status: snapshot["status"] as? String, outcome: snapshot["outcome"] as? String)
    }

    /// Live-monitor wording for a final result. Only "no answer" differs from
    /// the shared task status titles (owner decision 013: «Не ответил»).
    static func resultTitle(_ result: String) -> String {
        if normalized(result) == "no_answer" {
            return NSLocalizedString("secretary.live.result.no_answer", comment: "")
        }
        return taskStatusTitle(result)
    }

    private static func taskStatusTitle(_ status: String) -> String {
        let key: String
        switch status.lowercased().replacingOccurrences(of: "-", with: "_") {
        case "queued", "pending": key = "secretary.status.queued"
        case "starting", "ringing", "calling": key = "secretary.status.calling"
        case "connected", "finalizing", "in_progress": key = "secretary.status.in_progress"
        case "completed": key = "secretary.status.completed"
        case "needs_action", "requires_action", "action_required", "follow_up", "needs_follow_up":
            key = "secretary.status.needs_action"
        case "no_answer", "not_reached": key = "secretary.status.no_answer"
        case "busy": key = "secretary.status.busy"
        case "failed": key = "secretary.status.failed"
        case "cancelled", "canceled": key = "secretary.status.cancelled"
        case "unknown": key = "secretary.status.unknown"
        default: return status.replacingOccurrences(of: "_", with: " ").capitalized
        }
        return NSLocalizedString(key, comment: "")
    }

    private var canChangeAudioRoute: Bool {
        isMonitorVisible && !didEnd && !isAudioInterrupted && !manualAudioResumeRequired
            && !CallManager.shared.hasPhoneAudioSession
    }

    /// Remembers the picker choice so a playback restart keeps it.
    private func routeSelected(_ choice: CallAudioRouteControl.Choice) {
        switch choice {
        case .speaker:
            isSpeaker = true
            userChoseSpeaker = true
        case .receiver:
            isSpeaker = false
            userChoseSpeaker = false
        case .external:
            userChoseSpeaker = false
        }
    }

    private func updateRouteControl() {
        routeControl.refresh()
    }

    @objc private func endCallTapped() {
        guard !didEnd else { return }
        let alert = UIAlertController(
            title: NSLocalizedString("secretary.live.end.confirm.title", comment: ""),
            message: NSLocalizedString("secretary.live.end.confirm.message", comment: ""),
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
        alert.addAction(UIAlertAction(title: NSLocalizedString("secretary.live.end", comment: ""), style: .destructive) { [weak self] _ in
            self?.hangup()
        })
        present(alert, animated: true)
    }

    private func hangup() {
        endButton.isEnabled = false
        spinner.startAnimating()
        statusLabel.text = NSLocalizedString("secretary.live.ending", comment: "")
        Task {
            do {
                let updated = try await APIClient.shared.hangupSecretaryTask(id: task.id)
                await MainActor.run {
                    self.finishLiveCall(result: Self.terminalResult(
                        status: updated.status, outcome: updated.outcome) ?? updated.status)
                }
            } catch {
                await MainActor.run {
                    guard !self.didEnd else { return }
                    self.spinner.stopAnimating()
                    self.endButton.isEnabled = true
                    self.setConnectionFailure(error.localizedDescription)
                }
            }
        }
    }

    @objc private func appDidEnterBackground() {
        guard isMonitorVisible, !didEnd else { return }
        if hasSourceMonitoring {
            statusLabel.text = NSLocalizedString("secretary.live.feed_background_active", comment: "")
        } else {
            statusLabel.text = NSLocalizedString("secretary.live.background_active", comment: "")
        }
    }

    @objc private func appDidBecomeActive() {
        guard isMonitorVisible, !didEnd else { return }
        if canPlaySourceAudio { _ = configureAudioPlayback() }
        else { showSourceUnavailable() }
        reconnectAttempt = 0
        connectStream()
    }

    @objc private func audioInterrupted(_ notification: Notification) {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in self?.audioInterrupted(notification) }
            return
        }
        guard isMonitorVisible, !didEnd else { return }
        guard let info = notification.userInfo,
              let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        if type == .began {
            isAudioInterrupted = true
            SecretaryAudioPlayer.shared.pause()
            monitorState.resetAudio()
            audioRecovery.recordFailure("audio_interrupted")
            setConnectionFailure(NSLocalizedString("secretary.live.audio_interrupted", comment: ""))
        } else {
            isAudioInterrupted = false
            let rawOptions = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let options = AVAudioSession.InterruptionOptions(rawValue: rawOptions)
            guard options.contains(.shouldResume) else {
                // No implicit restart when iOS denies automatic resumption.
                manualAudioResumeRequired = true
                reportAudioFailure("interruption_resume_denied")
                return
            }
            if canPlaySourceAudio { _ = configureAudioPlayback() }
            else { showSourceUnavailable() }
            if !didEnd { refreshMonitorStatus() }
        }
    }

    private func stopPlayback() {
        audioWatchdog?.invalidate()
        audioRecoveryWork?.cancel()
        guard audioSessionActive else { return }
        SecretaryAudioPlayer.shared.stop()
        audioSessionActive = false
        guard !CallManager.shared.hasPhoneAudioSession else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func finishLiveCall(result: String) {
        guard !didEnd else { return }
        didEnd = true
        connectionTimeout?.cancel()
        reconnectWork?.cancel()
        spinner.stopAnimating()
        endButton.isEnabled = false
        monitorError = nil
        statusLabel.text = Self.resultTitle(result)
        statusLabel.textColor = .label
        statusLabel.font = .preferredFont(forTextStyle: .headline)
        statusLabel.adjustsFontForContentSizeCategory = true
        // The call result supersedes any audio-monitor warning or diagnostic.
        sourceStatusLabel.isHidden = true
        audioDiagnosticLabel.isHidden = true
        retryButton.isHidden = true
        // 038: no whispers after the call; the return strip disappears.
        finishWhisperRecording(send: false)
        stopClock()
        refreshOwnerInputState()
        renderOwnerPanel()
        SecretaryLiveCallCenter.shared.end(taskID: task.id)
        stream?.disconnect()
        stopPlayback()
        onCallEnded?()
    }
}

// MARK: - 038: «Вы и Катя», «Шепнуть Кате», clock, minimize, takeover

extension SecretaryLiveCallViewController: UITextFieldDelegate {
    private static let ownerPurple = UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor.systemPurple : Theme.purple
    }
    private static let ownerPanelBackground = UIColor { traits in
        traits.userInterfaceStyle == .dark ? UIColor.systemPurple.withAlphaComponent(0.16) : Theme.purpleBg
    }
    /// Keeps the panel compact: the newest entries only (the feed is the history).
    static let visibleOwnerEntries = 2

    fileprivate func buildOwnerPanel() {
        ownerPanel.accessibilityIdentifier = "panel-secretary-owner"
        ownerPanel.backgroundColor = Self.ownerPanelBackground
        ownerPanel.layer.cornerRadius = 18
        ownerPanel.layer.borderWidth = 1
        ownerPanel.layer.borderColor = Theme.purple.withAlphaComponent(0.35).cgColor
        ownerPanel.translatesAutoresizingMaskIntoConstraints = false

        ownerTitleLabel.text = NSLocalizedString("secretary.live.owner.title", comment: "")
        ownerTitleLabel.font = .systemFont(ofSize: 16, weight: .bold)
        ownerTitleLabel.textColor = Self.ownerPurple
        ownerTitleLabel.accessibilityIdentifier = "text-secretary-owner-title"
        ownerCountdownLabel.font = .monospacedDigitSystemFont(ofSize: 14, weight: .bold)
        ownerCountdownLabel.textColor = .systemOrange
        ownerCountdownLabel.textAlignment = .right
        ownerCountdownLabel.accessibilityIdentifier = "text-secretary-owner-countdown"
        ownerCountdownLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        let headerRow = UIStackView(arrangedSubviews: [ownerTitleLabel, UIView(), ownerCountdownLabel])
        headerRow.axis = .horizontal
        headerRow.alignment = .firstBaseline
        headerRow.spacing = 8

        ownerEmptyLabel.text = NSLocalizedString("secretary.live.owner.empty", comment: "")
        ownerEmptyLabel.font = .systemFont(ofSize: 13)
        ownerEmptyLabel.textColor = .secondaryLabel
        ownerEmptyLabel.numberOfLines = 2
        ownerEmptyLabel.accessibilityIdentifier = "text-secretary-owner-empty"

        ownerEntriesStack.axis = .vertical
        ownerEntriesStack.spacing = 6
        ownerEntriesStack.accessibilityIdentifier = "stack-secretary-owner-entries"

        ownerQuestionLabel.font = .systemFont(ofSize: 16, weight: .bold)
        ownerQuestionLabel.textColor = .label
        ownerQuestionLabel.numberOfLines = 3
        ownerQuestionLabel.accessibilityIdentifier = "text-secretary-owner-question"
        ownerQuestionLabel.translatesAutoresizingMaskIntoConstraints = false
        ownerQuestionContainer.backgroundColor = Theme.purple.withAlphaComponent(0.12)
        ownerQuestionContainer.layer.cornerRadius = 14
        ownerQuestionContainer.addSubview(ownerQuestionLabel)
        NSLayoutConstraint.activate([
            ownerQuestionLabel.topAnchor.constraint(equalTo: ownerQuestionContainer.topAnchor, constant: 10),
            ownerQuestionLabel.bottomAnchor.constraint(equalTo: ownerQuestionContainer.bottomAnchor, constant: -10),
            ownerQuestionLabel.leadingAnchor.constraint(equalTo: ownerQuestionContainer.leadingAnchor, constant: 14),
            ownerQuestionLabel.trailingAnchor.constraint(equalTo: ownerQuestionContainer.trailingAnchor, constant: -14),
        ])

        var skip = UIButton.Configuration.filled()
        skip.title = NSLocalizedString("secretary.live.owner.skip", comment: "")
        skip.baseBackgroundColor = .systemBackground
        skip.baseForegroundColor = Self.ownerPurple
        skip.cornerStyle = .capsule
        skip.background.strokeColor = Theme.purple.withAlphaComponent(0.35)
        skip.background.strokeWidth = 1
        skip.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16)
        skip.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
            var updated = attributes
            updated.font = .systemFont(ofSize: 15, weight: .bold)
            return updated
        }
        ownerSkipButton.configuration = skip
        ownerSkipButton.accessibilityIdentifier = "button-secretary-owner-skip"
        ownerSkipButton.addTarget(self, action: #selector(skipTapped), for: .touchUpInside)
        ownerSkipRow.addArrangedSubview(ownerSkipButton)
        ownerSkipRow.addArrangedSubview(UIView())
        ownerSkipRow.axis = .horizontal

        ownerWarningLabel.font = .systemFont(ofSize: 13, weight: .semibold)
        ownerWarningLabel.textColor = .systemOrange
        ownerWarningLabel.numberOfLines = 2
        ownerWarningLabel.isHidden = true
        ownerWarningLabel.accessibilityIdentifier = "text-secretary-owner-warning"

        let content = UIStackView(arrangedSubviews: [
            headerRow, ownerEmptyLabel, ownerEntriesStack, ownerQuestionContainer, ownerSkipRow, ownerWarningLabel,
        ])
        content.axis = .vertical
        content.spacing = 8
        content.translatesAutoresizingMaskIntoConstraints = false
        ownerPanel.addSubview(content)
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: ownerPanel.topAnchor, constant: 12),
            content.bottomAnchor.constraint(equalTo: ownerPanel.bottomAnchor, constant: -12),
            content.leadingAnchor.constraint(equalTo: ownerPanel.leadingAnchor, constant: 14),
            content.trailingAnchor.constraint(equalTo: ownerPanel.trailingAnchor, constant: -14),
        ])
        ownerPanel.setContentCompressionResistancePriority(.required, for: .vertical)
    }

    fileprivate func buildWhisperInput() -> UIView {
        whisperMicButton.setImage(UIImage(systemName: "mic.fill"), for: .normal)
        whisperMicButton.tintColor = .white
        whisperMicButton.backgroundColor = Theme.purple
        whisperMicButton.layer.cornerRadius = 24
        whisperMicButton.accessibilityIdentifier = "button-secretary-whisper-mic"
        whisperMicButton.accessibilityLabel = NSLocalizedString("secretary.live.whisper.mic", comment: "")
        whisperMicButton.accessibilityHint = NSLocalizedString("secretary.live.whisper.mic_hint", comment: "")
        // Press-and-hold: record only while the finger is down.
        whisperMicButton.addTarget(self, action: #selector(micPressed), for: .touchDown)
        whisperMicButton.addTarget(self, action: #selector(micReleased), for: [.touchUpInside, .touchUpOutside])
        whisperMicButton.addTarget(self, action: #selector(micCancelled), for: .touchCancel)
        whisperMicButton.widthAnchor.constraint(equalToConstant: 48).isActive = true
        whisperMicButton.heightAnchor.constraint(equalToConstant: 48).isActive = true

        whisperField.placeholder = NSLocalizedString("secretary.live.whisper.placeholder", comment: "")
        whisperField.font = .systemFont(ofSize: 17)
        whisperField.backgroundColor = .secondarySystemBackground
        whisperField.layer.cornerRadius = 24
        whisperField.layer.borderWidth = 1
        whisperField.layer.borderColor = UIColor.separator.cgColor
        whisperField.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 16, height: 1))
        whisperField.leftViewMode = .always
        whisperField.returnKeyType = .send
        whisperField.autocorrectionType = .default
        whisperField.delegate = self
        whisperField.accessibilityIdentifier = "field-secretary-whisper"
        whisperField.addTarget(self, action: #selector(whisperTextChanged), for: .editingChanged)
        whisperField.heightAnchor.constraint(equalToConstant: 48).isActive = true

        var send = UIButton.Configuration.filled()
        send.title = NSLocalizedString("secretary.live.whisper.send", comment: "")
        send.baseBackgroundColor = Theme.purple
        send.baseForegroundColor = .white
        send.cornerStyle = .capsule
        send.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 18, bottom: 12, trailing: 18)
        send.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
            var updated = attributes
            updated.font = .systemFont(ofSize: 17, weight: .bold)
            return updated
        }
        whisperSendButton.configuration = send
        whisperSendButton.accessibilityIdentifier = "button-secretary-whisper-send"
        whisperSendButton.addTarget(self, action: #selector(sendTapped), for: .touchUpInside)
        whisperSendButton.setContentHuggingPriority(.required, for: .horizontal)
        whisperSendButton.setContentCompressionResistancePriority(.required, for: .horizontal)

        let row = UIStackView(arrangedSubviews: [whisperMicButton, whisperField, whisperSendButton])
        row.axis = .horizontal
        row.alignment = .center
        row.spacing = 10
        row.accessibilityIdentifier = "row-secretary-whisper"
        row.translatesAutoresizingMaskIntoConstraints = false
        refreshOwnerInputState()
        return row
    }

    // MARK: Panel rendering

    func applyOwnerEvent(_ event: SecretaryOwnerEvent) {
        guard !didEnd else { return }
        let hadQuestion = ownerChannel.question?.id
        guard ownerChannel.apply(event, now: now()) else { return }
        if case .question = event, ownerChannel.question?.id != hadQuestion {
            hideOwnerWarning()
        }
        renderOwnerPanel()
    }

    func renderOwnerPanel() {
        ownerEmptyLabel.isHidden = !ownerChannel.isEmpty
        ownerEntriesStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for entry in ownerChannel.entries.suffix(Self.visibleOwnerEntries) {
            ownerEntriesStack.addArrangedSubview(ownerEntryView(entry))
        }
        ownerEntriesStack.isHidden = ownerChannel.entries.isEmpty
        let question = didEnd ? nil : ownerChannel.question
        ownerQuestionContainer.isHidden = question == nil
        ownerSkipRow.isHidden = question == nil
        if let question {
            ownerQuestionLabel.text = String(
                format: NSLocalizedString("secretary.live.owner.katya", comment: ""), question.text)
        }
        refreshCountdown()
        SecretaryLiveCallCenter.shared.setAwaitingOwnerReply(question != nil, taskID: task.id)
        refreshOwnerInputState()
    }

    private func ownerEntryView(_ entry: SecretaryOwnerChannel.Entry) -> UIView {
        let label = UILabel()
        label.numberOfLines = 2
        label.lineBreakMode = .byTruncatingHead
        label.accessibilityIdentifier = "text-secretary-owner-entry"
        let container = UIView()
        container.layer.cornerRadius = 12
        label.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(label)
        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: container.topAnchor, constant: 7),
            label.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -7),
            label.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 12),
            label.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -12),
        ])
        switch entry.speaker {
        case .owner:
            var text = String(format: NSLocalizedString("secretary.live.owner.you", comment: ""), entry.text)
            if entry.queued { text += " · " + NSLocalizedString("secretary.live.owner.queued", comment: "") }
            label.text = text
            label.font = .systemFont(ofSize: 15)
            label.textColor = .label
            container.backgroundColor = .systemBackground
            let row = UIStackView(arrangedSubviews: [UIView(), container])
            row.axis = .horizontal
            container.widthAnchor.constraint(lessThanOrEqualTo: row.widthAnchor, multiplier: 0.92).isActive = true
            return row
        case .katya:
            label.text = String(format: NSLocalizedString("secretary.live.owner.katya", comment: ""), entry.text)
            label.font = .systemFont(ofSize: 14, weight: .semibold)
            label.textColor = .secondaryLabel
            container.backgroundColor = Theme.purple.withAlphaComponent(0.08)
            return container
        case .note:
            label.text = entry.text
            label.font = .systemFont(ofSize: 13)
            label.textColor = .secondaryLabel
            return container
        }
    }

    private func refreshCountdown() {
        if !didEnd, let seconds = ownerChannel.secondsRemaining(now: now()) {
            ownerCountdownLabel.text = String(
                format: NSLocalizedString("secretary.live.owner.waiting", comment: ""), seconds)
            ownerCountdownLabel.isHidden = false
        } else {
            ownerCountdownLabel.text = nil
            ownerCountdownLabel.isHidden = true
        }
    }

    private func showOwnerWarning(_ key: String) {
        ownerWarningLabel.text = NSLocalizedString(key, comment: "")
        ownerWarningLabel.isHidden = false
    }

    private func hideOwnerWarning() {
        ownerWarningLabel.isHidden = true
        ownerWarningLabel.text = nil
    }

    fileprivate func refreshOwnerInputState() {
        let open = !didEnd && !isSendingOwnerInput
        let hasText = !(whisperField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        whisperField.isEnabled = !didEnd && !isRecordingWhisper
        whisperSendButton.isEnabled = open && hasText && !isRecordingWhisper
        whisperMicButton.isEnabled = open || isRecordingWhisper
        whisperMicButton.backgroundColor = isRecordingWhisper ? .systemRed : Theme.purple
        whisperMicButton.alpha = whisperMicButton.isEnabled ? 1 : 0.5
        whisperField.placeholder = NSLocalizedString(
            isRecordingWhisper ? "secretary.live.whisper.recording" : "secretary.live.whisper.placeholder",
            comment: "")
        ownerSkipButton.isEnabled = open
        takeoverButton.isEnabled = !didEnd
    }

    // MARK: Sending

    @objc private func whisperTextChanged() { refreshOwnerInputState() }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        sendTapped()
        return false
    }

    @objc private func sendTapped() {
        let text = (whisperField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        submitOwnerInput(.text(text))
    }

    @objc private func skipTapped() {
        guard ownerChannel.question != nil else { return }
        submitOwnerInput(.skip)
    }

    /// With an open `owner_question` the input answers it (`owner-reply`);
    /// otherwise it is a whisper. The phone line never receives the owner's voice.
    func submitOwnerInput(_ input: APIClient.SecretaryOwnerInput) {
        guard !didEnd, !isSendingOwnerInput else { return }
        let questionID = ownerChannel.question?.id
        if input == .skip && questionID == nil { return }
        isSendingOwnerInput = true
        hideOwnerWarning()
        refreshOwnerInputState()
        let api = self.api
        let taskID = task.id
        ownerSendTask = Task { @MainActor [weak self] in
            do {
                let delivery: APIClient.SecretaryOwnerDelivery
                if let questionID {
                    delivery = try await api.sendSecretaryOwnerReply(
                        taskID: taskID, questionID: questionID, input: input)
                } else {
                    delivery = try await api.sendSecretaryWhisper(taskID: taskID, input: input)
                }
                self?.ownerInputDelivered(delivery, questionID: questionID, input: input)
            } catch {
                self?.ownerInputFailed(error, input: input)
            }
        }
    }

    private func ownerInputDelivered(_ delivery: APIClient.SecretaryOwnerDelivery,
                                     questionID: String?, input: APIClient.SecretaryOwnerInput) {
        isSendingOwnerInput = false
        if case .text = input { whisperField.text = nil }
        if let questionID {
            let fallback: SecretaryOwnerEvent.Outcome = input == .skip ? .skipped : .answered
            let outcome = delivery.outcome.flatMap(SecretaryOwnerEvent.Outcome.init(rawValue:)) ?? fallback
            ownerChannel.resolve(questionID: questionID, outcome: outcome, maskedText: delivery.maskedText)
        } else if let id = delivery.whisperId, let masked = delivery.maskedText, !masked.isEmpty {
            ownerChannel.recordWhisper(id: id, maskedText: masked, queued: delivery.status == "queued")
        }
        renderOwnerPanel()
    }

    private func ownerInputFailed(_ error: Error, input: APIClient.SecretaryOwnerInput) {
        isSendingOwnerInput = false
        if case APIError.secretarySensitiveSecretBlocked = error {
            // The secret must not stay on screen either.
            if case .text = input { whisperField.text = nil }
            showOwnerWarning("secretary.live.whisper.blocked")
        } else {
            showOwnerWarning("secretary.live.whisper.failed")
        }
        refreshOwnerInputState()
    }

    // MARK: Press-and-hold voice whisper

    @objc private func micPressed() {
        guard !didEnd, !isSendingOwnerInput, !isRecordingWhisper else { return }
        hideOwnerWarning()
        guard hasMicrophoneAccess() else { return }
        guard prepareWhisperAudioSession() else {
            showOwnerWarning("secretary.live.whisper.failed")
            return
        }
        // Mute the call locally so its audio does not leak into the clip.
        SecretaryAudioPlayer.shared.isMuted = true
        guard whisperRecorder.start() else {
            SecretaryAudioPlayer.shared.isMuted = false
            releaseWhisperAudioSession()
            showOwnerWarning("secretary.live.whisper.failed")
            return
        }
        isRecordingWhisper = true
        view.endEditing(true)
        refreshOwnerInputState()
        let autoStop = DispatchWorkItem { [weak self] in self?.finishWhisperRecording(send: true) }
        whisperAutoStop = autoStop
        DispatchQueue.main.asyncAfter(deadline: .now() + SecretaryWhisperRecorder.maxDuration, execute: autoStop)
    }

    @objc private func micReleased() { finishWhisperRecording(send: true) }
    @objc private func micCancelled() { finishWhisperRecording(send: false) }

    /// Ends the clip, immediately restores listening, then sends (or discards).
    func finishWhisperRecording(send: Bool) {
        guard isRecordingWhisper else { return }
        isRecordingWhisper = false
        whisperAutoStop?.cancel()
        whisperAutoStop = nil
        let clip: Data?
        if send {
            clip = whisperRecorder.finish()
        } else {
            whisperRecorder.cancel()
            clip = nil
        }
        SecretaryAudioPlayer.shared.isMuted = false
        releaseWhisperAudioSession()
        refreshOwnerInputState()
        if let clip, !didEnd {
            submitOwnerInput(.audio(clip, mimeType: SecretaryWhisperRecorder.mimeType))
        }
    }

    private func hasMicrophoneAccess() -> Bool {
        if let microphoneAccessForTesting {
            let granted = microphoneAccessForTesting()
            if !granted { showOwnerWarning("secretary.live.whisper.mic_denied") }
            return granted
        }
        let session = AVAudioSession.sharedInstance()
        switch session.recordPermission {
        case .granted:
            return true
        case .undetermined:
            // First use: ask, the owner presses again once allowed.
            session.requestRecordPermission { _ in }
            return false
        default:
            showOwnerWarning("secretary.live.whisper.mic_denied")
            return false
        }
    }

    /// Playback already uses playAndRecord. Without active playback (no source
    /// yet) the session is activated just for this clip and released after.
    private func prepareWhisperAudioSession() -> Bool {
        if whisperRecorderForTesting != nil { return true }
        guard !CallManager.shared.hasPhoneAudioSession else { return false }
        if audioSessionActive { return true }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetooth])
            try session.setActive(true)
            whisperActivatedSession = true
            return true
        } catch {
            return false
        }
    }

    private func releaseWhisperAudioSession() {
        guard whisperActivatedSession else { return }
        whisperActivatedSession = false
        guard !audioSessionActive, !CallManager.shared.hasPhoneAudioSession else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    // MARK: Clock, minimize, takeover

    fileprivate func startClock() {
        refreshClock()
        guard clockTimer == nil else { return }
        clockTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            DispatchQueue.main.async { self?.refreshClock() }
        }
    }

    fileprivate func stopClock() {
        clockTimer?.invalidate()
        clockTimer = nil
    }

    /// One tick: header timer, question countdown, stale question cleanup.
    func refreshClock() {
        refreshSubtitle()
        if ownerChannel.expireIfStale(now: now()) {
            renderOwnerPanel()
        } else {
            refreshCountdown()
        }
    }

    fileprivate func refreshSubtitle() {
        let center = SecretaryLiveCallCenter.shared
        let start = center.task?.id == task.id ? (center.startedAt ?? localStartedAt) : localStartedAt
        subtitleLabel.text = "\(task.phoneNumber) · \(SecretaryLiveCallCenter.elapsed(from: start, to: now()))"
    }

    @objc fileprivate func minimizeTapped() {
        view.endEditing(true)
        if let navigation = navigationController, navigation.viewControllers.count > 1,
           navigation.topViewController === self {
            navigation.popViewController(animated: true)
        } else if presentingViewController != nil {
            (navigationController ?? self).dismiss(animated: true)
        }
    }

    /// No takeover endpoint exists yet: say so honestly and keep the call running.
    @objc fileprivate func takeoverTapped() {
        guard !didEnd else { return }
        let alert = UIAlertController(
            title: NSLocalizedString("secretary.live.takeover", comment: ""),
            message: NSLocalizedString("secretary.live.takeover.unavailable", comment: ""),
            preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.ok", comment: ""), style: .default))
        present(alert, animated: true)
    }
}

private final class SecretaryLiveCallStream {
    private let taskID: String
    private let token: String
    private var socket: URLSessionWebSocketTask?
    private var session: URLSession?
    var onMessage: (([String: Any]) -> Void)?
    var onDisconnect: ((Error?) -> Void)?
    private var isActive = false

    init(taskID: String, token: String) {
        self.taskID = taskID
        self.token = token
    }

    func connect() {
        guard !isActive else { return }
        var components = URLComponents(url: AppConfig.webSocketBaseURL.appendingPathComponent("secretary-feed"),
                                       resolvingAgainstBaseURL: false)!
        components.queryItems = [
            URLQueryItem(name: "token", value: token),
            URLQueryItem(name: "taskId", value: taskID),
        ]
        guard let url = components.url else {
            onDisconnect?(APIError.decoding)
            return
        }
        isActive = true
        let session = URLSession(configuration: .default)
        self.session = session
        let socket = session.webSocketTask(with: url)
        self.socket = socket
        socket.resume()
        receiveNext()
    }

    func disconnect() {
        isActive = false
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        session?.invalidateAndCancel()
        session = nil
    }

    private func receiveNext() {
        socket?.receive { [weak self] result in
            guard let self, self.isActive else { return }
            switch result {
            case .failure(let error):
                self.isActive = false
                self.session?.invalidateAndCancel()
                self.session = nil
                self.socket = nil
                DispatchQueue.main.async { self.onDisconnect?(error) }
            case .success(let message):
                let data: Data?
                switch message {
                case .string(let text): data = text.data(using: .utf8)
                case .data(let value): data = value
                @unknown default: data = nil
                }
                if let data,
                   let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    DispatchQueue.main.async { self.onMessage?(object) }
                }
                self.receiveNext()
            }
        }
    }
}
