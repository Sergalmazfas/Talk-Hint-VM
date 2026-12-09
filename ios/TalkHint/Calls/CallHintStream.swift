import Foundation

/// An individual selectable option within a CHOICE-type suggestion, matching
/// the server's `HintOption` wire shape (`{label, en, translation}`).
struct ChoiceOption: Equatable {
    /// Short label describing the option (e.g. "yes", "no", "eSIM") — may be
    /// empty when the server omits it. Used as the button's display title when
    /// non-empty; falls back to `en` when blank.
    let label: String
    /// The English phrase the user should say if they pick this option.
    let en: String
    /// Native-language translation of the phrase (empty when translation is off).
    let translation: String
}

/// A single item rendered in the in-call assistant feed.
enum CallHintEvent: Equatable {
    /// What the caller (the other party) said, optionally translated.
    /// `confidence` is the STT confidence score when the server provides one
    /// (used to filter garbled finals on the CALLER line).
    case guestTranscript(text: String, translation: String?, confidence: Double?, isFinal: Bool)
    /// What the user (the phone owner) said. `confidence` is the STT confidence
    /// score when the server provides one (used to filter garbled finals).
    case ownerTranscript(text: String, confidence: Double?, isFinal: Bool)
    /// A GPT reply suggestion for the user to say. `options` is non-nil for
    /// CHOICE-type hints (≥ 2 entries), nil for every other hint type.
    /// `en` is always populated — for CHOICE it holds the server-composed
    /// compat string so legacy rendering paths never show an empty card.
    case suggestion(en: String, translation: String?, options: [ChoiceOption]?)
    /// A low-latency "fast layer" phrase to fill a pause.
    case fastPhrase(text: String, translation: String?)
    /// A reply to a question the user typed via "Ask AI".
    case aiResponse(text: String, isError: Bool)
    /// The server confirmed the call goal (set before/at call start). Rendered
    /// as a compact event in the conversation feed, not a persistent banner.
    case goalSet(text: String)
    /// The active goal changed mid-call (e.g. the user redefined it via the
    /// assistant input). Rendered as a compact "Goal updated" feed event.
    case goalUpdated(text: String)
    /// PREPARE stage: Sol's conversational reply. `proposedGoal` is non-nil when
    /// the model is proposing a compact call goal for explicit confirmation.
    case prepareReply(text: String, proposedGoal: String?)
    /// PREPARE stage: the goal was confirmed and Sol produced the opening phrase
    /// (American English + translation into the user's language).
    /// 025: `clientMessageId` echoes the confirmation it answers; `hintPlan` is the optional
    /// saved questionnaire plan (absent = legacy, broken = ignored and logged).
    case prepareOpening(phraseEn: String, translation: String?, clientMessageId: String? = nil,
                        hintPlan: PrepareHintPlanRef.Field = .absent)
    /// Secretary's task confirmation acknowledgement. The opaque token is
    /// required by the task-creation endpoint and is never used by Hint mode.
    case prepareSecretaryConfirmation(confirmationToken: String?)
    case prepareConfirmed(goal: String)
    /// PREPARE stage: an honest, user-facing failure (Sol unavailable, reset
    /// mid-flight, …). The text is safe to show verbatim — never substituted.
    case prepareError(text: String)
    /// 018 lifecycle: a new guest utterance started; the LiveHint card of an
    /// older epoch for this call is stale and must leave the bottom slot.
    case hintInvalidated(HintFrameOrigin)
    /// 018: the LiveHint branch failed. The call, Deepgram captions and their
    /// translation continue; DeepHint is never switched on automatically.
    case hintProviderError(provider: String, callSid: String?, code: String)
}

/// Additive 018 attribution of a `/ui` hint frame. Legacy DeepHint frames
/// carry no provider/epoch and decode exactly as before.
///
/// 019 (contract v2, shared pipeline) adds the updatable-card identity:
/// `hintId` + monotonic `hintRevision`, `hintPhase` (streaming/final, never
/// shown), `englishComplete` and, on invalidation, `retainUntilReplacement`.
struct HintFrameOrigin: Equatable {
    let provider: String?
    let callSid: String?
    let utteranceId: Int?
    let epoch: Int?
    var contractVersion: Int? = nil
    var hintId: String? = nil
    var hintRevision: Int? = nil
    var hintPhase: String? = nil
    /// nil when the frame does not carry the flag (then only `final` proves a
    /// complete English value — never guessed early).
    var englishComplete: Bool? = nil
    var retainUntilReplacement: Bool = false

    var isLiveHint: Bool { provider == HintProvider.liveHint.rawValue }
    /// 019 shared-pipeline frame (DeepHint or RealHint).
    var isShared: Bool { contractVersion == HintProviderSettings.sharedContractVersion }
    var isFinalPhase: Bool { hintPhase == "final" }
    /// The whole English value has been received (RU may still be streaming).
    var hasCompleteEnglish: Bool { isFinalPhase || englishComplete == true }
    var knownProvider: HintProvider? { provider.flatMap(HintProvider.init(rawValue:)) }

    static func parse(_ obj: [String: Any]) -> HintFrameOrigin {
        func int(_ key: String) -> Int? {
            guard let n = obj[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
            let d = n.doubleValue
            guard d.isFinite, d >= 0, d.rounded() == d, d <= 9_007_199_254_740_991 else { return nil }
            return Int(d)
        }
        func bool(_ key: String) -> Bool? {
            guard let n = obj[key] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
            return n.boolValue
        }
        let sid = (obj["callSid"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        var origin = HintFrameOrigin(provider: obj["provider"] as? String, callSid: sid,
                                     utteranceId: int("utteranceId"), epoch: int("epoch"))
        origin.contractVersion = int("contractVersion")
        origin.hintId = (obj["hintId"] as? String).flatMap { $0.isEmpty || $0.count > 64 ? nil : $0 }
        origin.hintRevision = int("hintRevision")
        origin.hintPhase = obj["hintPhase"] as? String
        origin.englishComplete = bool("englishComplete")
        origin.retainUntilReplacement = bool("retainUntilReplacement") ?? false
        return origin
    }

    /// Complete v2 suggestion identity (anything missing → frame not shown).
    var isValidSharedSuggestion: Bool {
        guard isShared, knownProvider != nil, callSid != nil, utteranceId != nil,
              let epoch, epoch >= 1, hintId != nil, let hintRevision, hintRevision >= 1,
              hintPhase == "streaming" || hintPhase == "final" else { return false }
        return true
    }

    static func parse(frame text: String) -> HintFrameOrigin? {
        guard let data = text.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return parse(obj)
    }
}

/// Per-call monotonic LiveHint epoch filter. A suggestion with a lower epoch
/// than anything already seen for its call is dropped; an invalidation is
/// accepted only when it moves the epoch forward. Frames without LiveHint
/// provider + epoch (all DeepHint frames) always pass unchanged.
struct HintEpochGate {
    private var latest: [String: Int] = [:]

    mutating func admit(_ event: CallHintEvent, origin: HintFrameOrigin?) -> Bool {
        // 019 v2 frames are ordered by `HintRevisionGate`, never by this 018 gate.
        if let origin, origin.isShared { return true }
        guard let origin, origin.isLiveHint, let epoch = origin.epoch else {
            if case .hintInvalidated = event { return false } // unattributed lifecycle is ignored
            return true
        }
        let key = origin.callSid ?? ""
        let previous = latest[key]
        switch event {
        case .hintInvalidated:
            guard previous.map({ epoch > $0 }) ?? true else { return false }
            latest[key] = epoch
            return true
        case .suggestion:
            if let previous, epoch < previous { return false }
            latest[key] = max(previous ?? epoch, epoch)
            return true
        default:
            return true
        }
    }
}

/// 019: ordering of the updatable shared-pipeline card (contract v2).
///
/// Key = active callSid + hintId. A NEW hintId is accepted only with an epoch
/// not below the known one (and never a hintId that was already replaced);
/// the CURRENT hintId only with a strictly higher `hintRevision` and an epoch
/// that no invalidation has moved past. Frames of a finished/other call are
/// dropped. Everything is decided BEFORE the delegate, ACK or visibility.
struct HintRevisionGate {
    enum Verdict: Equatable {
        /// First frame of a new hintId: replaces the card content in place.
        case newHint
        /// Higher revision of the current hintId: updates text in place.
        case revision
        /// Accepted `hint_invalidated` (moves the epoch forward).
        case invalidate
        case drop
    }

    /// The call this screen belongs to, when known. Other calls are dropped.
    var activeCallSid: String?
    private struct CallState {
        var epoch = 0
        var hintId: String?
        var revision = 0
        var retired: [String] = []
        var acked: Set<Int> = []
    }
    private var calls: [String: CallState] = [:]
    private var ended: Set<String> = []
    private static let retiredCap = 256

    private mutating func state(for sid: String) -> CallState? {
        if let activeCallSid, sid != activeCallSid { return nil }
        if ended.contains(sid) { return nil }
        if calls[sid] == nil {
            // A different call started on this stream: the previous call is
            // finished and its late frames must never render again.
            for old in calls.keys { ended.insert(old) }
            calls.removeAll()
            calls[sid] = CallState()
        }
        return calls[sid]
    }

    mutating func admit(_ origin: HintFrameOrigin, invalidation: Bool) -> Verdict {
        guard origin.isShared, let sid = origin.callSid, let epoch = origin.epoch,
              var call = state(for: sid) else { return .drop }
        defer { calls[sid] = call }
        if invalidation {
            guard epoch > call.epoch else { return .drop }
            call.epoch = epoch
            return .invalidate
        }
        guard origin.isValidSharedSuggestion, let id = origin.hintId,
              let revision = origin.hintRevision else { return .drop }
        if id == call.hintId {
            guard epoch >= call.epoch, revision > call.revision else { return .drop }
            call.revision = revision
            return .revision
        }
        guard epoch >= call.epoch, !call.retired.contains(id) else { return .drop }
        if let previous = call.hintId {
            call.retired.append(previous)
            if call.retired.count > Self.retiredCap { call.retired.removeFirst() }
        }
        call.hintId = id
        call.revision = revision
        call.epoch = epoch
        return .newHint
    }

    /// One `suggestion_ack` per utterance of a call: revisions and replacement
    /// IDs are never acknowledged as a new suggestion.
    mutating func shouldAck(callSid: String, utteranceId: Int) -> Bool {
        guard var call = calls[callSid] else { return false }
        let inserted = call.acked.insert(utteranceId).inserted
        calls[callSid] = call
        return inserted
    }
}

protocol CallHintStreamDelegate: AnyObject {
    /// Called after a main-queue turn. Return only actually visible UI kinds.
    func callHintStream(_ stream: CallHintStream, visibleKindsFor event: CallHintEvent) -> [String]
    func callHintStream(_ stream: CallHintStream, didReceive event: CallHintEvent)
    func callHintStreamDidConnect(_ stream: CallHintStream)
    /// The socket dropped mid-call and the stream is about to retry. `attempt` is
    /// the 1-based count of consecutive failed reconnects so far and `maxAttempts`
    /// is the give-up ceiling, so the UI can convey recovery progress (e.g.
    /// "attempt 2 of 5") instead of a static "Reconnecting…" label before the
    /// terminal `callHintStreamDidFailTerminally` state is reached.
    func callHintStream(_ stream: CallHintStream,
                        didDisconnectWillRetryAttempt attempt: Int,
                        of maxAttempts: Int)
    /// The socket dropped and reconnecting failed `maxReconnectAttempts` times in
    /// a row, so the stream has given up. The feed is now stopped (no further
    /// auto-reconnects); the UI should surface a terminal "connection lost" state
    /// and offer the user a way to retry via `retry()`.
    func callHintStreamDidFailTerminally(_ stream: CallHintStream)
    /// The stream cannot authenticate because there is no valid session token —
    /// the user is signed out. The stream has stopped (`isActive == false`) and
    /// will not retry on its own. Distinct from `callHintStreamDidFailTerminally`
    /// (a network/server give-up): here the user must sign in, so the UI should
    /// surface an actionable "sign in" state rather than a stuck "Reconnecting…"
    /// label. This is the silent-failure case the manual-reconnect retry path
    /// would otherwise hit when `openSocket()` returns early with no token.
    func callHintStreamDidRequireSignIn(_ stream: CallHintStream)
}

extension CallHintStreamDelegate {
    func callHintStream(_ stream: CallHintStream, visibleKindsFor event: CallHintEvent) -> [String] { [] }
}

/// Subscribes to the backend `/ui` WebSocket and surfaces live transcripts and
/// AI hints during an active call. Authenticates with the user's session token
/// (passed as a query param) so it connects "as the same user".
///
/// Lifecycle is driven by `CallManager`: `connect()` on call connect,
/// `disconnect()` on call end. The task auto-reconnects while it is supposed to
/// be running, so a brief network blip during a call does not lose the feed.
final class CallHintStream: NSObject {
    /// Incoming calls use their own goal field, not the pending outgoing PREP.
    var callGoalOverride: String?
    private var lastVisibilityFrame: (text: String, event: CallHintEvent)?

    func reportCurrentHintVisibility() {
        guard let frame = lastVisibilityFrame else { return }
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"
        // 019: a revised/replaced card of the same utterance is not a new
        // display event; each kind is reported once per utterance.
        let shared = HintFrameOrigin.parse(frame: frame.text).flatMap { $0.isShared ? $0 : nil }
        for kind in delegate?.callHintStream(self, visibleKindsFor: frame.event) ?? [] {
            if let shared {
                let key = "\(shared.callSid ?? "")|\(shared.utteranceId ?? -1)|\(kind)"
                guard !reportedSharedVisibility.contains(key) else { continue }
                guard let payload = Self.visibilityPayload(forFrame: frame.text, kind: kind, at: Date(), build: build)
                else { continue }
                reportedSharedVisibility.insert(key)
                send(payload)
                continue
            }
            if let payload = Self.visibilityPayload(forFrame: frame.text, kind: kind, at: Date(), build: build) {
                send(payload)
            }
        }
    }
    weak var delegate: CallHintStreamDelegate?

    private var task: CallHintSocket?
    private let tokenProvider: () -> String?
    private let socketFactory: (URL) -> CallHintSocket

    init(tokenProvider: @escaping () -> String? = { SessionStore.shared.token },
         socketFactory: @escaping (URL) -> CallHintSocket = { URLSessionCallHintSocket(url: $0) }) {
        self.tokenProvider = tokenProvider
        self.socketFactory = socketFactory
        super.init()
    }
    /// Whether the stream currently considers itself live — `true` from `connect()`
    /// (and through auto-reconnect attempts) until `disconnect()` or a terminal
    /// give-up. The setter stays private; the getter is exposed so tests can
    /// confirm the manual `retry()` path actually re-armed the stream rather than
    /// no-opping.
    private(set) var isActive = false
    private var reconnectAttempts = 0

    /// Starts the connection. Safe to call once per call session.
    func connect() {
        guard !isActive else { return }
        isActive = true
        reconnectAttempts = 0
        openSocket()
    }

    /// Re-arms the stream after it gave up (see `callHintStreamDidFailTerminally`).
    /// Backs the user-facing "retry" affordance: resets the failure counter and
    /// reopens the socket. No-op while the stream is already active.
    func retry() {
        guard !isActive else { return }
        connect()
    }

    /// Tears the connection down cleanly. Safe to call multiple times.
    func disconnect() {
        isActive = false
        let previous = task
        task = nil
        previous?.cancel()
    }

    /// Sends a free-form question to the assistant. The reply arrives as an
    /// `ai_response` event on the feed.
    func askAI(_ question: String, goal: String? = nil) {
        send(CallHintStream.askAIPayload(question: question, goal: goal))
    }

    /// Sets (or updates) the goal for the active call.
    func setGoal(_ goal: String) {
        if callGoalOverride != nil { callGoalOverride = goal }
        send(CallHintStream.setGoalPayload(goal: goal))
    }

    /// Sets the native language used for translations/hints. Server honors
    /// "ru" / "es".
    func setLanguage(_ language: String) {
        send(CallHintStream.setLanguagePayload(language: language))
    }

    /// Sets the built-in assistant mode (universal / massage / dispatcher).
    func setMode(_ mode: String) {
        send(CallHintStream.setModePayload(mode: mode))
    }

    // MARK: - PREPARE stage (pre-call preparation chat)

    /// Sends one PREPARE turn (typed or transcribed). The reply arrives as a
    /// `prepareReply` event (or `prepareError` on an honest failure).
    ///
    /// `clientMessageId` makes retries idempotent: resending the SAME text with
    /// the SAME id after a reconnect returns the original server reply instead
    /// of creating a duplicate user turn (server-side dedup in prepare.ts).
    /// Returns `false` when there is no open socket — the caller must keep the
    /// text pending and resend after reconnect instead of losing it.
    @discardableResult
    func sendPrepareMessage(_ text: String, clientMessageId: String? = nil,
                            mode: PrepareMode = .hint) -> Bool {
        send(CallHintStream.prepareMessagePayload(text: text, clientMessageId: clientMessageId, mode: mode))
    }

    /// Confirms the proposed goal. Hint mode activates the live goal and returns
    /// an opening phrase; Secretary mode acknowledges the task without changing
    /// the live Hint goal or generating an opening phrase.
    ///
    /// `clientMessageId` makes confirmation retries idempotent: a reconnect
    /// resend with the same id replays the original response instead of
    /// re-firing side effects.
    /// Returns `false` when there is no open socket.
    @discardableResult
    func confirmPrepareGoal(_ goal: String, clientMessageId: String? = nil,
                            mode: PrepareMode = .hint, targetPhone: String? = nil) -> Bool {
        send(CallHintStream.prepareConfirmGoalPayload(goal: goal, clientMessageId: clientMessageId, mode: mode,
                                                      targetPhone: targetPhone))
    }

    /// Resets the server-side PREPARE conversation so the next preparation
    /// starts from a clean slate.
    func resetPrepare(mode: PrepareMode = .hint) {
        send(CallHintStream.prepareResetPayload(mode: mode))
    }

    // MARK: - Pure outgoing-payload builders
    //
    // These mirror `decode(_:)` on the inbound side: side-effect free (no
    // networking, no dispatch) so the exact JSON contract sent to the backend
    // can be unit-tested directly. A renamed key or dropped field (e.g.
    // "question", "goal", "language", "mode") would silently break live-call
    // control, so the builders are the single source of truth for what we send.

    /// Builds the `ask_ai` control message. The optional `goal` is omitted
    /// entirely when nil or empty (the server treats an absent goal as "unchanged").
    static func askAIPayload(question: String, goal: String? = nil) -> [String: Any] {
        var payload: [String: Any] = ["type": "ask_ai", "question": question]
        if let goal = goal, !goal.isEmpty { payload["goal"] = goal }
        return payload
    }

    /// Builds the `set_goal` control message.
    static func setGoalPayload(goal: String) -> [String: Any] {
        ["type": "set_goal", "goal": goal]
    }

    /// Builds the `set_language` control message.
    static func setLanguagePayload(language: String) -> [String: Any] {
        ["type": "set_language", "language": language]
    }

    /// Builds the `set_mode` control message.
    static func setModePayload(mode: String) -> [String: Any] {
        ["type": "set_mode", "mode": mode]
    }

    /// Builds the `suggestion_ack` delivery confirmation for an inbound
    /// `suggestion` frame, or `nil` when the frame is not a suggestion or lacks
    /// the identifiers (`utteranceId` + `callSid`) the server needs to attribute
    /// the ack. Pure (no networking) so the ack contract is unit-testable —
    /// a dropped field here would silently zero out device-delivery latency data.
    static func suggestionAckPayload(forFrame text: String) -> [String: Any]? {
        guard let data = text.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (obj["type"] as? String) == "suggestion",
              let utteranceId = obj["utteranceId"] as? NSNumber,
              let callSid = obj["callSid"] as? String, !callSid.isEmpty else { return nil }
        return ["type": "suggestion_ack", "utteranceId": utteranceId, "callSid": callSid]
    }

    static func visibilityPayload(forFrame text: String, kind: String, at: Date, build: String) -> [String: Any]? {
        guard ["opening", "hint", "translation_ru"].contains(kind),
              let data = text.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              ["suggestion", "prepare_opening"].contains(obj["type"] as? String ?? ""),
              let id = obj["utteranceId"] as? NSNumber, id.doubleValue >= 0,
              id.doubleValue.rounded() == id.doubleValue,
              let sid = obj["callSid"] as? String, !sid.isEmpty else { return nil }
        return ["type": "ui_visible", "kind": kind, "callSid": sid,
                "utteranceId": id, "visibleAt": ISO8601DateFormatter().string(from: at),
                "build": String(build.prefix(40))]
    }

    /// Builds the `prepare_message` control message (one PREPARE turn). The
    /// optional `clientMessageId` is the idempotency key for reconnect resends.
    enum PrepareMode: String {
        case hint
        case secretary
    }

    static func prepareMessagePayload(text: String, clientMessageId: String? = nil,
                                      mode: PrepareMode = .hint) -> [String: Any] {
        var payload: [String: Any] = ["type": "prepare_message", "text": text]
        if let id = clientMessageId, !id.isEmpty { payload["clientMessageId"] = id }
        if mode == .secretary { payload["mode"] = mode.rawValue }
        return payload
    }

    /// Builds the `prepare_confirm_goal` control message. The optional
    /// `clientMessageId` is the idempotency key for reconnect resends.
    /// 025: Hint mode adds `targetPhone` — the owner's chosen number on the call screen, E.164
    /// only (never the UI locale, a user id or a number from free text). Secretary never sends it.
    static func prepareConfirmGoalPayload(goal: String, clientMessageId: String? = nil,
                                          mode: PrepareMode = .hint,
                                          targetPhone: String? = nil) -> [String: Any] {
        var payload: [String: Any] = ["type": "prepare_confirm_goal", "goal": goal]
        if let id = clientMessageId, !id.isEmpty { payload["clientMessageId"] = id }
        if mode == .secretary { payload["mode"] = mode.rawValue }
        if mode == .hint, let phone = targetPhone, PrepareHintPlanRef.isE164(phone) { payload["targetPhone"] = phone }
        return payload
    }

    /// Builds the `prepare_reset` control message.
    static func prepareResetPayload(mode: PrepareMode = .hint) -> [String: Any] {
        var payload: [String: Any] = ["type": "prepare_reset"]
        if mode == .secretary { payload["mode"] = mode.rawValue }
        return payload
    }

    /// Pushes the user's saved Assistant-tab selections (mode, language, goal) to
    /// the live socket so each call reflects what they chose. Called right after
    /// the socket connects.
    private func applyPersistedSelections() {
        let store = SessionStore.shared
        setMode(store.activeMode)
        setLanguage(store.language)
        let goal = (callGoalOverride ?? store.callGoal).trimmingCharacters(in: .whitespacesAndNewlines)
        if !goal.isEmpty || callGoalOverride != nil {
            setGoal(goal)
        }
    }

    /// Serializes and sends a control payload. Returns `false` (instead of
    /// silently dropping the message) when there is no open socket, so callers
    /// with user-typed content can preserve it for a retry.
    @discardableResult
    private func send(_ payload: [String: Any]) -> Bool {
        guard let task = task,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return false }
        task.send(.string(text)) { _ in }
        return true
    }

    /// Reports a real local Prepare presentation, not a generated/sent hint ID.
    func reportOpeningVisible(callSid: String, presentationId: String, at: Date,
                              translationVisible: Bool) {
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"
        for kind in translationVisible ? ["opening", "translation_ru"] : ["opening"] {
            send(["type": "ui_visible", "kind": kind, "origin": "prepare",
                  "callSid": callSid, "presentationId": presentationId,
                  "visibleAt": ISO8601DateFormatter().string(from: at),
                  "build": String(build.prefix(40))])
        }
    }

    private func openSocket() {
        guard isActive else { return }

        // No valid session token means the user is signed out, so the live `/ui`
        // socket can never authenticate. Stop the stream and surface an actionable
        // "sign in" state instead of silently leaving `isActive == true` (which
        // would strand the manual "Reconnect" path on a frozen "Reconnecting…"
        // label with no recovery).
        guard let token = tokenProvider(), !token.isEmpty else {
            isActive = false
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.delegate?.callHintStreamDidRequireSignIn(self)
            }
            return
        }

        var components = URLComponents(
            url: AppConfig.webSocketBaseURL.appendingPathComponent("ui"),
            resolvingAgainstBaseURL: false
        )!
        components.queryItems = [URLQueryItem(name: "token", value: token)]
        guard let url = components.url else { return }

        let task = socketFactory(url)
        self.task = task
        task.resume()
        receiveNext()
        applyPersistedSelections()

        DispatchQueue.main.async { [weak self, weak task] in
            guard let self = self, let task = task,
                  self.isActive, self.task === task else { return }
            self.delegate?.callHintStreamDidConnect(self)
        }
    }

    private func receiveNext() {
        guard let current = task else { return }
        current.receive { [weak self, weak current] result in
            // A cancelled connection can finish after a manual retry. Its
            // callback must not tear down or overwrite the newer connection.
            guard let self = self, let current = current,
                  self.task === current else { return }
            switch result {
            case .failure:
                self.handleDisconnect()
            case .success(let message):
                switch message {
                case .string(let text):
                    self.handle(text: text)
                case .data(let data):
                    if let text = String(data: data, encoding: .utf8) {
                        self.handle(text: text)
                    }
                @unknown default:
                    break
                }
                self.receiveNext()
            }
        }
    }

    private func handleDisconnect() {
        guard isActive else { return }

        // The server rejects an expired/revoked session by refusing the WebSocket
        // upgrade with an HTTP 401 (see `setupWebSocket` on the backend), which
        // surfaces here as the handshake response on the failed task. The decision
        // of how to react — sign-in vs. terminal give-up vs. another retry — is
        // factored into the pure `disconnectAction(...)` below so it can be
        // unit-tested without a live socket; this method just reads the handshake
        // status, tears the socket down, and applies the chosen action.
        let statusCode = (task?.response as? HTTPURLResponse)?.statusCode

        // Connection dropped mid-call: tear the socket down before reacting.
        let previous = task
        task = nil
        previous?.cancel()

        switch CallHintStream.disconnectAction(handshakeStatusCode: statusCode,
                                               priorAttempts: reconnectAttempts) {
        case .signIn:
            // Auth rejection (expired/revoked session): stop and surface the
            // actionable "sign in" state instead of retrying into the misleading
            // "Live assistant unavailable. Check your connection." terminal path —
            // same recovery affordance as the no-token case in `openSocket()`.
            isActive = false
            reconnectAttempts = 0
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.delegate?.callHintStreamDidRequireSignIn(self)
            }

        case .giveUp:
            // Too many consecutive failures (server outage, etc.): stop retrying
            // behind a frozen feed and surface a terminal state the user can
            // retry by hand.
            reconnectAttempts += 1
            isActive = false
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.delegate?.callHintStreamDidFailTerminally(self)
            }

        case .retry(let attempt):
            // Transient drop: notify progress and reconnect with backoff.
            reconnectAttempts = attempt
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.isActive else { return }
                self.delegate?.callHintStream(self,
                                              didDisconnectWillRetryAttempt: attempt,
                                              of: CallHintStream.maxReconnectAttempts)
            }

            let delay = CallHintStream.reconnectDelay(for: attempt)
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self = self, self.isActive else { return }
                self.openSocket()
            }
        }
    }

    /// How the stream should react to a mid-call `/ui` socket drop, decided purely
    /// from the failed handshake's HTTP status and the count of prior consecutive
    /// reconnect failures.
    enum DisconnectAction: Equatable {
        /// The session is expired/revoked (auth rejection): stop and demand sign-in.
        case signIn
        /// Too many consecutive failures: stop and report a terminal failure.
        case giveUp
        /// A transient drop: reconnect as the given 1-based attempt number.
        case retry(attempt: Int)
    }

    /// Pure decision for `handleDisconnect`: maps a failed handshake status code
    /// and the prior reconnect-attempt count to the action the stream should take.
    /// An auth rejection (401/403) always routes to `.signIn`; otherwise the next
    /// attempt either trips the give-up ceiling (`.giveUp`) or schedules another
    /// `.retry`.
    ///
    /// Side-effect free (no networking, no dispatch) so the disconnect wiring —
    /// specifically the sign-in vs. reconnect branch the live `handleDisconnect`
    /// takes — can be unit-tested directly without a live socket. A bad edit
    /// (sending expired sessions down the retry path, or auth rejections into a
    /// reconnect loop) would otherwise be a silent regression, the same risk the
    /// `isAuthRejection` / give-up / timing helpers guard against.
    static func disconnectAction(handshakeStatusCode statusCode: Int?,
                                 priorAttempts: Int) -> DisconnectAction {
        if isAuthRejection(statusCode: statusCode) { return .signIn }
        let attempt = priorAttempts + 1
        if shouldGiveUp(after: attempt) { return .giveUp }
        return .retry(attempt: attempt)
    }

    /// Maximum number of consecutive failed reconnects before the stream gives up
    /// and reports a terminal failure instead of retrying indefinitely.
    static let maxReconnectAttempts = 5

    /// Whether the stream should stop retrying after `attempt` consecutive failed
    /// reconnects. Returns `true` once the count reaches `maxReconnectAttempts`.
    ///
    /// Pure (no networking, no dispatch) so the give-up threshold can be
    /// unit-tested directly — a bad edit (off-by-one, dropped ceiling) would
    /// otherwise either strand users on a frozen feed forever or give up after a
    /// single blip, the same silent-regression risk the timing tests guard against.
    static func shouldGiveUp(after attempt: Int) -> Bool {
        attempt >= maxReconnectAttempts
    }

    /// Whether a dropped `/ui` socket was an authentication rejection (the
    /// session token is expired or revoked) rather than a transient network
    /// failure. The backend refuses an unauthenticated WebSocket upgrade with an
    /// HTTP 401 (see `setupWebSocket`); 403 is treated the same way defensively.
    /// When `true`, the stream must surface `callHintStreamDidRequireSignIn` (the
    /// actionable "sign in" state) instead of retrying as a network blip and
    /// stranding the user on the misleading "connection lost" terminal state.
    ///
    /// Pure (no networking, no dispatch) so the auth-vs-network distinction can be
    /// unit-tested directly — a bad edit (matching the wrong codes, dropping the
    /// nil guard) would otherwise silently send expired-session users down the
    /// dead-end retry path, the same silent-regression risk the other helpers
    /// guard against.
    static func isAuthRejection(statusCode: Int?) -> Bool {
        guard let code = statusCode else { return false }
        return code == 401 || code == 403
    }

    /// Backoff delay (seconds) before the `attempt`-th reconnect after the live
    /// `/ui` socket drops mid-call. Grows linearly with the attempt count and is
    /// capped at 6s so retries neither hammer the server nor stall the feed.
    ///
    /// Pure (no networking, no dispatch) so the timing contract can be unit-tested
    /// directly — a bad edit (dropped cap, zeroed multiplier) would otherwise be a
    /// silent regression, the same risk the decode/encode tests guard against.
    static func reconnectDelay(for attempt: Int) -> Double {
        min(Double(attempt) * 1.5, 6.0)
    }

    /// Human-readable status line shown while the live `/ui` socket is retrying
    /// mid-call. Surfaces the 1-based `attempt` count out of `maxAttempts` so the
    /// feed conveys progress (not a frozen "Reconnecting…"), and escalates the
    /// wording on the final attempt before the terminal give-up state.
    ///
    /// Pure (no networking, no dispatch) so the transient-state copy can be
    /// unit-tested directly, mirroring the timing / give-up helpers — a dropped
    /// attempt count or lost escalation would otherwise be a silent UX regression.
    static func reconnectingStatusText(attempt: Int, of maxAttempts: Int) -> String {
        let lead = attempt >= maxAttempts
            ? NSLocalizedString("incall.reconnect.still_trying", comment: "")
            : NSLocalizedString("incall.reconnect.reconnecting", comment: "")
        return String(format: NSLocalizedString("incall.reconnect.status", comment: ""), lead, attempt, maxAttempts)
    }

    /// 018: attribution of the most recently delivered suggestion (nil for
    /// legacy frames). Set on the main queue right before the delegate call.
    private(set) var lastSuggestionOrigin: HintFrameOrigin?
    /// 019: how the shared-pipeline gate classified the last delivered
    /// suggestion (nil for legacy/018 frames).
    private(set) var lastSuggestionVerdict: HintRevisionGate.Verdict?
    /// 035: monotonic moment (`HintMonotonicClock`, never `Date()`) the last
    /// delivered suggestion frame was received from the socket.
    private(set) var lastSuggestionReceivedMonoMs: Int64?
    /// 035: monotonic clock for the receive moment (injectable for tests).
    var monoNowMs: () -> Int64 = { HintMonotonicClock.shared.nowMs() }
    private var epochGate = HintEpochGate()
    private var revisionGate = HintRevisionGate()
    private var reportedSharedVisibility: Set<String> = []

    /// 019: the call this stream serves, when known. v2 frames of any other
    /// call are dropped before render/ACK. Set once by the call screen.
    var activeCallSid: String? {
        get { revisionGate.activeCallSid }
        set { revisionGate.activeCallSid = newValue.flatMap { $0.isEmpty ? nil : $0 } }
    }

    /// 019/035: sends one validated `hint_device_timing` — either the
    /// monotonic pair from `HintPhaseTimingRecorder` or the `receiveToRenderMs`
    /// frame from `HintRenderTimingRecorder`. A broken socket is silent.
    @discardableResult
    func sendHintDeviceTiming(_ payload: [String: Any]) -> Bool {
        guard HintPhaseTimingRecorder.isValidPayload(payload) ||
              HintRenderTimingRecorder.isValidPayload(payload) else { return false }
        return send(payload)
    }

    private func handle(text: String) {
        // 035: monotonic receive moment, taken in the socket callback before
        // the main-queue hop (never `Date()`).
        let receivedMonoMs = monoNowMs()
        guard let event = CallHintStream.decode(text) else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            var origin: HintFrameOrigin?
            switch event {
            case .suggestion: origin = HintFrameOrigin.parse(frame: text)
            case .hintInvalidated(let marker): origin = marker
            default: break
            }
            var verdict: HintRevisionGate.Verdict?
            if let shared = origin, shared.isShared {
                // 019: stale epoch / repeated revision / replaced ID / other
                // call → dropped before render, ACK and visibility.
                var isInvalidation = false
                if case .hintInvalidated = event { isInvalidation = true }
                let decided = self.revisionGate.admit(shared, invalidation: isInvalidation)
                guard decided != .drop else { return }
                verdict = decided
            } else {
                // A stale (lower-epoch) LiveHint card is never shown, acked or
                // reported visible; a stale invalidation never hides a newer card.
                guard self.epochGate.admit(event, origin: origin) else { return }
            }
            if case .suggestion = event {
                self.lastSuggestionOrigin = origin
                self.lastSuggestionVerdict = verdict
                self.lastSuggestionReceivedMonoMs = receivedMonoMs
            }
            self.delegate?.callHintStream(self, didReceive: event)
            // ACK means delegate update completed, not proof of physical display.
            // 019: once per utterance, never per revision/replacement.
            if let ack = CallHintStream.suggestionAckPayload(forFrame: text) {
                if let shared = origin, shared.isShared {
                    if let sid = shared.callSid, let utterance = shared.utteranceId,
                       self.revisionGate.shouldAck(callSid: sid, utteranceId: utterance) {
                        self.send(ack)
                    }
                } else {
                    self.send(ack)
                }
            }
            // Diagnostic only, no UI mutation. Missing frame IDs/hidden views
            // produce no event, never a fabricated successful display.
            // Bind visibility to this render on the SAME main-queue turn.
            // A queued callback could otherwise inspect a newer card instead.
            if case .suggestion = event {
                self.lastVisibilityFrame = (text, event)
                self.reportCurrentHintVisibility()
            }
        }
    }

    /// Pure parser for a single `/ui` WebSocket text frame. Returns the decoded
    /// `CallHintEvent`, or `nil` when the payload is malformed, has an unknown
    /// `type`, or carries an empty body. Kept side-effect free (no networking, no
    /// dispatching) so it can be unit-tested directly.
    static func decode(_ text: String) -> CallHintEvent? {
        guard let data = text.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = obj["type"] as? String else { return nil }

        switch type {
        case "guest_transcript":
            guard let body = obj["text"] as? String, !body.isEmpty else { return nil }
            return .guestTranscript(
                text: body,
                translation: nonEmpty(obj["translation"]),
                confidence: (obj["confidence"] as? NSNumber)?.doubleValue,
                isFinal: (obj["isFinal"] as? Bool) ?? false
            )
        case "owner_transcript":
            guard let body = obj["text"] as? String, !body.isEmpty else { return nil }
            return .ownerTranscript(
                text: body,
                confidence: (obj["confidence"] as? NSNumber)?.doubleValue,
                isFinal: (obj["isFinal"] as? Bool) ?? false
            )
        case "suggestion":
            // 019: a frame that declares a contract version is either a valid
            // v2 shared-pipeline card or not shown at all (unknown version,
            // unknown provider, incomplete identity). 018/legacy frames carry
            // no contractVersion and keep their exact old behavior below.
            if obj["contractVersion"] != nil { return decodeSharedSuggestion(obj) }
            let isLiveHint = (obj["provider"] as? String) == HintProvider.liveHint.rawValue
            // Parse CHOICE options (additive v2.1 field). Only accepted when
            // the server sends at least 2 valid entries — a single option
            // is semantically a direct hint and should use the plain-text path.
            var options: [ChoiceOption]? = nil
            if let rawOptions = obj["options"] as? [[String: Any]], rawOptions.count >= 2 {
                let parsed: [ChoiceOption] = rawOptions.compactMap { o in
                    guard let oEn = o["en"] as? String, !oEn.isEmpty else { return nil }
                    return ChoiceOption(
                        label: (o["label"] as? String) ?? "",
                        en: oEn,
                        translation: (o["translation"] as? String) ?? ""
                    )
                }
                if parsed.count >= 2 { options = parsed }
            }
            // 018: a LiveHint fork is exactly two EN/RU options; anything else
            // is a malformed card and is not shown (no partial CHOICE).
            if isLiveHint, (obj["hint_type"] as? String) == "CHOICE", options?.count != 2 {
                return nil
            }
            // Legacy rule: `en` is required. A LiveHint CHOICE without the
            // compat string gets the same "A / B" form so the card is never empty.
            var en = (obj["en"] as? String) ?? ""
            if en.isEmpty, isLiveHint, let options { en = options.map(\.en).joined(separator: " / ") }
            guard !en.isEmpty else { return nil }
            return .suggestion(en: en, translation: nonEmpty(obj["translation"]), options: options)
        case "hint_invalidated":
            let origin = HintFrameOrigin.parse(obj)
            guard origin.callSid != nil, origin.epoch != nil else { return nil }
            if obj["contractVersion"] != nil {
                // 019: either provider of the shared pipeline, v2 only.
                guard origin.isShared, origin.knownProvider != nil else { return nil }
                return .hintInvalidated(origin)
            }
            guard origin.isLiveHint else { return nil }
            return .hintInvalidated(origin)
        case "hint_provider_error":
            guard let code = nonEmpty(obj["code"]) else { return nil }
            // 019: the server may omit `provider`; it stays empty and the
            // screen names the engine the owner actually selected.
            return .hintProviderError(provider: nonEmpty(obj["provider"]).map { String($0.prefix(32)) } ?? "",
                                      callSid: nonEmpty(obj["callSid"]), code: String(code.prefix(64)))
        case "fast_phrase":
            guard let body = obj["text"] as? String, !body.isEmpty else { return nil }
            return .fastPhrase(text: body, translation: nonEmpty(obj["translation"]))
        case "ai_response":
            guard let body = obj["text"] as? String, !body.isEmpty else { return nil }
            return .aiResponse(text: body, isError: (obj["error"] as? Bool) ?? false)
        case "goal_set":
            guard let body = obj["goal"] as? String, !body.isEmpty else { return nil }
            return .goalSet(text: body)
        case "goal_updated":
            guard let body = obj["goal"] as? String, !body.isEmpty else { return nil }
            return .goalUpdated(text: body)
        case "prepare_reply":
            guard let body = obj["text"] as? String, !body.isEmpty else { return nil }
            return .prepareReply(text: body, proposedGoal: nonEmpty(obj["proposedGoal"]))
        case "prepare_opening":
            let confirmationToken = nonEmpty(obj["confirmationToken"])
            let phrase = (obj["phraseEn"] as? String) ?? ""
            if phrase.isEmpty || confirmationToken != nil {
                return .prepareSecretaryConfirmation(confirmationToken: confirmationToken)
            }
            return .prepareOpening(phraseEn: phrase, translation: nonEmpty(obj["translation"]),
                                   clientMessageId: nonEmpty(obj["clientMessageId"]),
                                   hintPlan: PrepareHintPlanRef.field(obj["hintPlan"]))
        case "prepare_confirmed":
            guard let goal = nonEmpty(obj["goal"]) else { return nil }
            return .prepareConfirmed(goal: goal)
        case "prepare_error":
            guard let body = obj["text"] as? String, !body.isEmpty else { return nil }
            return .prepareError(text: body)
        default:
            return nil
        }
    }

    /// 019 contract-v2 `suggestion` (still `type:"suggestion"`). Same card
    /// shapes as before: SAY → plain text; CHOICE → exactly two options with
    /// the compatible `en` string. Empty RU during streaming is normal and is
    /// simply not shown (no placeholder text). `hintPhase`, `model` and
    /// `sourceTurnIndex` are service fields and never reach the screen.
    private static func decodeSharedSuggestion(_ obj: [String: Any]) -> CallHintEvent? {
        let origin = HintFrameOrigin.parse(obj)
        guard origin.isValidSharedSuggestion else { return nil }
        let hintType = (obj["hintType"] as? String) ?? (obj["hint_type"] as? String)
        if origin.knownProvider == .katHint { return decodeKatHintSuggestion(obj, hintType: hintType) }
        var options: [ChoiceOption]?
        if hintType == "CHOICE" {
            guard let raw = obj["options"] as? [[String: Any]], raw.count == 2 else { return nil }
            let parsed: [ChoiceOption] = raw.compactMap { o in
                guard let oEn = o["en"] as? String, !oEn.isEmpty else { return nil }
                return ChoiceOption(label: (o["label"] as? String) ?? "", en: oEn,
                                    translation: (o["translation"] as? String) ?? "")
            }
            guard parsed.count == 2 else { return nil }
            options = parsed
        }
        var en = (obj["en"] as? String) ?? ""
        if en.isEmpty, let options { en = options.map(\.en).joined(separator: " / ") }
        guard !en.isEmpty else { return nil }
        return .suggestion(en: en, translation: nonEmpty(obj["translation"]), options: options)
    }

    /// 033: KatHint v2 card (identity already validated). Same card shapes —
    /// SAY or CHOICE — but the server writes the type as `SAY`/`choice` and a
    /// CHOICE may carry 1–2 options: `options[0]` is the main phrase (up to ~15–20
    /// words), `options[1]` the optional fallback. Two options → the usual two
    /// pills; one option → the plain-text card. Texts are never shortened here.
    private static func decodeKatHintSuggestion(_ obj: [String: Any], hintType: String?) -> CallHintEvent? {
        var options: [ChoiceOption]?
        var en = (obj["en"] as? String) ?? ""
        var translation = nonEmpty(obj["translation"])
        if hintType?.uppercased() == "CHOICE" {
            guard let raw = obj["options"] as? [[String: Any]], (1...2).contains(raw.count) else { return nil }
            let parsed: [ChoiceOption] = raw.compactMap { o in
                guard let oEn = o["en"] as? String, !oEn.isEmpty else { return nil }
                return ChoiceOption(label: (o["label"] as? String) ?? "", en: oEn,
                                    translation: (o["translation"] as? String) ?? "")
            }
            guard parsed.count == raw.count else { return nil }
            if parsed.count == 2 {
                options = parsed
                if en.isEmpty { en = parsed.map(\.en).joined(separator: " / ") }
            } else if en.isEmpty {
                en = parsed[0].en
                translation = nonEmpty(parsed[0].translation)
            }
        }
        guard !en.isEmpty else { return nil }
        return .suggestion(en: en, translation: translation, options: options)
    }

    private static func nonEmpty(_ value: Any?) -> String? {
        guard let s = value as? String, !s.isEmpty else { return nil }
        return s
    }
}
