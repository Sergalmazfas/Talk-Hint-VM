import AVFoundation
import Foundation

/// Injected seams so every network / audio path can run on fixtures.
struct ChatHintFoxDependencies {
    var http: ChatHintFoxHTTP
    var socketFactory: ChatHintFoxSocketFactory
    var audioFactory: @MainActor () -> ChatHintFoxAudioIO
    var requestMicrophone: @MainActor () async -> Bool
    var phoneBusy: @MainActor () -> Bool
    var clock: () -> Int64 = ChatVoiceMonoClock.nowMs
    var openTimeoutSeconds: Double = 10
    var readyTimeoutSeconds: Double = 15
    var meterIntervalSeconds: Double = 0.05
    /// 012: after `ready` the microphone must produce its first 20 ms frame within this
    /// time; otherwise the session stops visibly with MIC_NO_FRAMES instead of idling silently.
    var firstFrameTimeoutSeconds: Double = 3
    /// 012: local technical stage log (no audio, captions or tokens).
    var stageLog: ChatHintFoxStageLog = .shared
    /// 022: the owner's chosen conversation language (SessionStore, ru when not chosen) —
    /// never the iPhone interface language. Read once per tap.
    var conversationLanguage: @MainActor () -> String? = { SessionStore.shared.language }
    /// 026: foreground location for the session's PhoneContext. nil = no context feed
    /// (fixtures); the live app reads CoreLocation without ever prompting.
    var phoneContextSource: (@MainActor () -> ChatHintFoxLocationSource)? = nil
    /// 026: automatic PhoneContext refresh period (never more often than 60 s in the app).
    var phoneContextIntervalSeconds: Double = 60

    @MainActor
    static func live(api: APIClient) -> ChatHintFoxDependencies {
        var deps = ChatHintFoxDependencies(
            http: ChatHintFoxHTTP(origin: AppConfig.baseURL, token: { [weak api] in api?.currentBearerToken() },
                                  transport: ChatHintFoxHTTP.ephemeralTransport()),
            socketFactory: { ChatHintFoxURLSocket(request: $0) },
            audioFactory: { ChatHintFoxAudioEngine() },
            requestMicrophone: {
                await withCheckedContinuation { c in
                    if #available(iOS 17.0, *) {
                        AVAudioApplication.requestRecordPermission { c.resume(returning: $0) }
                    } else {
                        AVAudioSession.sharedInstance().requestRecordPermission { c.resume(returning: $0) }
                    }
                }
            },
            phoneBusy: { CallManager.shared.hasPhoneAudioSession })
        deps.phoneContextSource = { ChatHintFoxCoreLocationSource() }
        return deps
    }
}

struct ChatHintFoxSavedLine: Equatable {
    let segmentId: String
    let messageId: String
    let sequence: Int
    let role: String
    let text: String
    let completeness: String
    let playback: String
}

enum ChatHintFoxSessionEvent {
    case phase(ChatVoiceOrbView.Phase, Double)
    case partial(segmentId: String, role: String, text: String)
    case saved(ChatHintFoxSavedLine)
    /// nil error = normal end (owner stop or server `ended`).
    case ended(ChatHintFoxError?)
    /// Final server state after stop/reconcile; nil = could not be confirmed.
    case settled(String?)
    case latency(ChatVoiceLatencyReport)
    /// 024: a background assistant case changed — re-read the chat history. Not a voice line:
    /// never a transcript partial/saved, never spoken by the client.
    case caseUpdated(ChatHintFoxCaseUpdate)
}

/// One single-use HintFox voice session. Never retries, never reconnects, never falls back to Agata.
@MainActor
final class ChatHintFoxSession {
    /// 014: one explicit tap (its own clientRequestId); not a spend consent.
    let request: ChatHintFoxStartRequest
    private let deps: ChatHintFoxDependencies
    private let isCurrent: () -> Bool
    var onEvent: ((ChatHintFoxSessionEvent) -> Void)?

    private(set) var sessionId: String?
    private(set) var closed = false
    private(set) var ready = false
    private(set) var stopReason: String?
    private(set) var outSeq = 0
    private(set) var epoch = 0
    private(set) var awaitingReset = false
    private(set) var phase: ChatVoiceOrbView.Phase = .thinking
    private var opened = false
    private var lastInSeq = -1
    private var socket: ChatHintFoxSocket?
    private var audio: ChatHintFoxAudioIO?
    private var permit: ChatHintFoxCapturePermit?
    private var lease: UUID?
    private var vad = ChatHintFoxVAD()
    private var latency: ChatHintFoxLatencyTracker?
    /// 026: this session's PhoneContext feed; stopped with the voice (stop/background/end).
    private(set) var contextFeed: ChatHintFoxContextFeed?
    private var waitingForAnswer = false
    private var timers: [Task<Void, Never>] = []
    private var meter: Task<Void, Never>?
    private var reportedLevel = 0.0
    /// 031: monotonic ms when playback last became active / the last valid playback.reset
    /// (start of the Bluetooth barge-in hold-off).
    private var playbackSinceMs: Int64?
    private var lastResetAtMs: Int64?
    private var maxSeconds = 300
    private var readyAtMs: Int64?
    private(set) var firstFrameAtMs: Int64?
    /// 023: valid `audio.delta` frames that arrived before a valid `ready` (bounded RAM only).
    private var pendingDeltas: [(seq: Int, epoch: Int, pcm: Data)] = []
    private(set) var pendingDeltaBytes = 0
    private(set) var pendingDeltaDropped = 0
    /// 023: the last rejected `ready` rule, named when the handshake watchdog fires.
    private var rejectedReadyCheck: String?
    /// 023: number of skipped / handled anomalous frames (diagnostics only).
    private(set) var anomalies = 0
    private var log: ChatHintFoxStageLog { deps.stageLog }

    init(request: ChatHintFoxStartRequest, deps: ChatHintFoxDependencies, isCurrent: @escaping () -> Bool) {
        self.request = request; self.deps = deps; self.isCurrent = isCurrent
    }

    private var live: Bool { !closed && isCurrent() }

    func start() async {
        guard live else { return }
        log.record("session.start", "contract=\(request.contract.contractVersion)")
        // Phone call, Agata, dictation or another voice already owns audio: no second voice.
        guard !deps.phoneBusy(), let lease = ChatAudioOwnership.shared.beginHintFox() else {
            fail(.audioBusy); return
        }
        self.lease = lease
        let granted = await deps.requestMicrophone()
        log.record("permission", "granted=\(granted)")
        guard live else { releaseLocal(); return }
        // A system denial never reaches the server. The iOS permission is never bypassed.
        guard granted else { fail(.permissionDenied); return }
        guard !deps.phoneBusy() else { fail(.audioBusy); return }
        // Unstructured: a late receipt still arrives so it can be stopped, never retried.
        let http = deps.http, startRequest = request
        let result = await Task { () -> Result<ChatHintFoxPrepared, Error> in
            do { return .success(try await http.prepare(startRequest)) } catch { return .failure(error) }
        }.value
        var prepared: ChatHintFoxPrepared
        switch result {
        case .failure(let error):
            log.record("prepare.failed", (error as? ChatHintFoxError)?.code ?? "PREPARE_INVALID_OR_LOST")
            if let rejected = error as? ChatHintFoxPrepareRejected {
                // 201 that contradicts the frozen snapshot: no socket, no audio; the
                // prepared reservation is stopped (best effort), never retried.
                sessionId = rejected.sessionId
                if closed { remoteCleanup() } else { fail(.protocolViolation("PREPARE_INVALID")) }
                return
            }
            guard !closed else { return }
            if let known = error as? ChatHintFoxError { fail(known) }
            else { fail(.server("PREPARE_LOST")) } // Lost response: the server closes it on the next start.
            return
        case .success(let value): prepared = value
        }
        sessionId = prepared.sessionId
        maxSeconds = prepared.maxSeconds
        log.record("prepare.ok", "maxSeconds=\(prepared.maxSeconds)")
        latency = ChatHintFoxLatencyTracker(sessionId: prepared.sessionId)
        guard live else {
            // Stopped / persona or chat changed while preparing: release the reservation.
            if closed { remoteCleanup() } else { finish(error: .cancelled, notifyServer: false) }
            return
        }
        startContextFeed(sessionId: prepared.sessionId)
        let socketRequest: URLRequest
        do {
            guard let bearer = deps.http.token() else { throw ChatHintFoxError.http(401, "UNAUTHORIZED") }
            socketRequest = try ChatHintFoxSocketRequest.make(origin: deps.http.origin, socketPath: prepared.socketPath,
                                                         bearer: bearer, connectToken: prepared.connectToken)
        } catch {
            fail((error as? ChatHintFoxError) ?? .protocolViolation("SOCKET_URL_REJECTED")); return
        }
        prepared.connectToken = "" // single use: drop our copy right away
        let socket = deps.socketFactory(socketRequest)
        self.socket = socket
        socket.onOpen = { [weak self] in self?.socketDidOpen() }
        socket.onText = { [weak self] in self?.received($0) }
        socket.onClose = { [weak self] in self?.socketClosed($0) }
        schedule(after: deps.openTimeoutSeconds) { [weak self] in
            guard let self, !self.opened else { return }
            self.fail(.transportLost)
        }
        log.record("ws.connect")
        socket.connect()
    }

    /// 026: fire-and-forget; GPS and the POST never delay the socket or the microphone.
    private func startContextFeed(sessionId: String) {
        guard contextFeed == nil, let makeSource = deps.phoneContextSource else { return }
        let feed = ChatHintFoxContextFeed(sessionId: sessionId, http: deps.http, source: makeSource(),
                                          intervalSeconds: deps.phoneContextIntervalSeconds)
        contextFeed = feed
        feed.start()
    }

    /// 026: the owner explicitly updated the location: send the fresh context now.
    func refreshPhoneContext() {
        guard live else { return }
        contextFeed?.refreshNow()
    }

    // MARK: WS

    private func socketDidOpen() {
        guard live, !opened, let sessionId else { return }
        opened = true
        log.record("ws.open")
        // Start immediately after 101 (contract: within 5 s). Only now may paid upstream begin.
        // Version from the frozen snapshot: 1 for Dev, 2 for the production pilot.
        send(["type": "start", "contractVersion": request.contract.contractVersion, "sessionId": sessionId])
        log.record("ws.start.sent")
        // 023: one bounded watchdog for a really stuck initial handshake. Started once here,
        // never restarted by a reset or an anomalous frame; no automatic paid reconnect.
        schedule(after: deps.readyTimeoutSeconds) { [weak self] in
            guard let self, !self.ready else { return }
            if let check = self.rejectedReadyCheck {
                // Only an invalid ready (other session / contract) came: name its rule.
                self.fail(.protocolViolation("LIVE_PROTOCOL_ERROR", check: check))
            } else {
                self.fail(.server("LIVE_NOT_READY"))
            }
        }
    }

    private func send(_ object: [String: Any]) {
        guard let socket, opened,
              let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]),
              data.count <= ChatHintFoxContract.maxTextFrameBytes,
              let text = String(data: data, encoding: .utf8) else { return }
        socket.send(text)
    }

    private func received(_ text: String) {
        guard live else { return }
        guard text.utf8.count <= ChatHintFoxContract.maxTextFrameBytes,
              let object = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
              let type = object["type"] as? String else {
            anomaly(ChatHintFoxFrameCheck.frameJSON, type: "unknown"); return
        }
        switch type {
        case "ready": handleReady(object)
        case "audio.delta": handleDelta(object)
        case "playback.reset": handleReset(object)
        case "ping":
            guard let id = object["id"] as? String, ChatHintFoxContract.isUUID(id) else {
                anomaly("ping.id", type: type); return
            }
            send(["type": "pong", "id": id])
        case "state":
            if object["state"] as? String == "listening", ready, phase != .speaking {
                waitingForAnswer = false
                setPhase(.listening, level: vad.lastLevel)
            }
        case "transcript.partial": handlePartial(object)
        case "message.saved": handleSaved(object)
        case "assistant.case.updated": handleCaseUpdated(object)
        case "error":
            let code = (object["code"] as? String).flatMap { ChatHintFoxHTTP.validCode($0) ? $0 : nil } ?? "LIVE_PROTOCOL_ERROR"
            log.record("server.error", "code=\(code) fatal=\(object["fatal"] as? Bool ?? true)")
            if object["fatal"] as? Bool == false { return }
            fail(.server(code))
        case "ended":
            // 023: an `ended` naming another session is skipped; only this session's ends it.
            if let check = ChatHintFoxFrameCheck.ended(object, sessionId: sessionId) { anomaly(check, type: type); return }
            stopReason = (object["reason"] as? String).flatMap { ChatHintFoxHTTP.validCode($0) ? $0 : nil }
            log.record("server.ended", "reason=\(stopReason ?? "none")")
            // 014: an unconfirmed usage receipt is the server's accounting estimate,
            // not a user-facing failure or a block on the next start.
            finish(error: nil, notifyServer: false)
        default:
            break // Unknown server frames are ignored (forward compatible); never acted on.
        }
    }

    private func handleReady(_ object: [String: Any]) {
        // 009: production ready must carry 2 / production / ownerPilot:true;
        // Dev may omit them (008) but never contradict v1 / development.
        // 015: the failing rule is named in the stage log and on screen.
        if let check = ChatHintFoxFrameCheck.ready(object, sessionId: sessionId, contract: request.contract,
                                                  alreadyReady: ready, opened: opened) {
            // 023: an invalid or repeated ready is logged and skipped. It never enables capture
            // and never closes a healthy transport; the next valid frame is still accepted.
            log.record("ready.rejected", "check=\(check)")
            if !ready { rejectedReadyCheck = check }
            anomaly(check, type: "ready"); return
        }
        ready = true
        readyAtMs = deps.clock()
        log.record("ready.received")
        // 023: acknowledged only to a server that announced it; nothing is awaited before capture.
        if ChatHintFoxStrict.bool(object["readyAckSupported"]) == true, let sessionId {
            send(["type": "ready.ack", "sessionId": sessionId])
            log.record("ready.ack.sent")
        }
        // 012: nothing is awaited between `ready` and capture — the microphone starts
        // synchronously here and every frame goes straight to audio.append.
        let permit = ChatHintFoxCapturePermit()
        self.permit = permit
        let audio = deps.audioFactory()
        self.audio = audio
        audio.onFrame = { [weak self] frame, end in self?.captured(frame, end: end) }
        audio.onFailure = { [weak self] code in
            self?.log.record("audio.failure", code)
            self?.fail(.audio(ChatHintFoxHTTP.validCode(code) ? code : "AUDIO_INTERRUPTED"))
        }
        do {
            try audio.start(permit: permit)
        } catch {
            fail((error as? ChatHintFoxError) ?? .audio("AUDIO_START_FAILED")); return
        }
        log.record("audio.started", "route=\(audio.route)")
        drainPendingDeltas()
        guard live else { return }
        schedule(after: deps.firstFrameTimeoutSeconds) { [weak self] in
            guard let self, self.ready, self.firstFrameAtMs == nil else { return }
            // The engine runs but the microphone gives nothing: stop visibly, never idle silently.
            self.fail(.audio("MIC_NO_FRAMES"))
        }
        setPhase(.listening, level: 0)
        meter = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, !self.closed else { return }
                self.tick()
                try? await Task.sleep(nanoseconds: UInt64(self.deps.meterIntervalSeconds * 1_000_000_000))
            }
        }
        schedule(after: Double(maxSeconds) + 15) { [weak self] in self?.stop(reason: "user") }
    }

    private func handleDelta(_ object: [String: Any]) {
        let seq = object["seq"] as? Int, epoch = object["epoch"] as? Int
        guard let seq, let epoch, let base64 = object["audio"] as? String else {
            anomaly("delta.fields", type: "audio.delta", seq: seq, epoch: epoch); return
        }
        // A duplicate / old seq never updates any state.
        guard seq > lastInSeq else {
            anomaly("delta.seq", code: "INVALID_SEQUENCE", type: "audio.delta", seq: seq, epoch: epoch); return
        }
        // Unknown future epoch: skipped; the epoch only moves on a valid playback.reset.
        guard epoch <= self.epoch else { anomaly("delta.epoch", type: "audio.delta", seq: seq, epoch: epoch); return }
        guard let pcm = ChatHintFoxPCM.decodeDelta(base64) else {
            anomaly("delta.audio", code: "INVALID_AUDIO", type: "audio.delta", seq: seq, epoch: epoch); return
        }
        lastInSeq = seq
        guard ready else {
            // 023: provider audio may arrive before ready (server race). Held in a bounded RAM
            // buffer and played in order after a valid ready; never a stop.
            bufferBeforeReady(seq: seq, epoch: epoch, pcm: pcm)
            return
        }
        play(pcm, epoch: epoch)
    }

    private func play(_ pcm: Data, epoch: Int) {
        // Old-epoch audio after a reset, or anything after our interrupt before the reset: not played.
        guard epoch == self.epoch, !awaitingReset else { return }
        guard let audio, audio.enqueue(pcm) else {
            // Overflow of the 60 s playback queue is a visible stop, never silent dropping.
            fail(.audio("PLAYBACK_OVERFLOW")); return
        }
    }

    private func bufferBeforeReady(seq: Int, epoch: Int, pcm: Data) {
        if pendingDeltas.isEmpty && pendingDeltaDropped == 0 {
            anomaly("delta.beforeReady", type: "audio.delta", seq: seq, epoch: epoch, handled: true)
        }
        pendingDeltas.append((seq, epoch, pcm))
        pendingDeltaBytes += pcm.count
        var dropped = 0
        while pendingDeltaBytes > ChatHintFoxContract.preReadyAudioLimitBytes, !pendingDeltas.isEmpty {
            pendingDeltaBytes -= pendingDeltas.removeFirst().pcm.count // the oldest goes first
            dropped += 1
        }
        guard dropped > 0 else { return }
        if pendingDeltaDropped == 0 {
            anomaly("delta.preReadyOverflow", type: "audio.delta", seq: seq, epoch: epoch, handled: true)
        }
        pendingDeltaDropped += dropped
    }

    /// After a valid ready: buffered frames in arrival (= seq) order, current epoch only.
    private func drainPendingDeltas() {
        guard !pendingDeltas.isEmpty || pendingDeltaDropped > 0 else { return }
        let frames = pendingDeltas
        log.record("delta.pending.drain",
                   "count=\(frames.count) bytes=\(pendingDeltaBytes) dropped=\(pendingDeltaDropped)")
        clearPendingDeltas()
        for frame in frames {
            guard live else { return }
            play(frame.pcm, epoch: frame.epoch)
        }
    }

    private func clearPendingDeltas() {
        pendingDeltas = []; pendingDeltaBytes = 0; pendingDeltaDropped = 0
    }

    /// 023: only moves the epoch forward, clears awaitingReset and the playback queue. Never
    /// touches ready, the audio session or the microphone; a stale/repeated reset is skipped.
    private func handleReset(_ object: [String: Any]) {
        if let check = ChatHintFoxFrameCheck.reset(object, currentEpoch: epoch) {
            anomaly(check, type: "playback.reset", epoch: object["epoch"] as? Int); return
        }
        guard let next = object["epoch"] as? Int else { return }
        epoch = next
        awaitingReset = false
        lastResetAtMs = deps.clock()
        audio?.flush()
        pendingDeltas.removeAll { $0.epoch != next }
        pendingDeltaBytes = pendingDeltas.reduce(0) { $0 + $1.pcm.count }
    }

    private func handlePartial(_ object: [String: Any]) {
        guard let segment = object["segmentId"] as? String, ChatHintFoxContract.isUUID(segment),
              let role = object["role"] as? String, ["user", "assistant"].contains(role),
              let text = object["text"] as? String, text.count <= ChatHintFoxContract.maxTranscriptCharacters else {
            anomaly("partial.fields", code: "LIVE_INVALID_TRANSCRIPT", type: "transcript.partial"); return
        }
        onEvent?(.partial(segmentId: segment.lowercased(), role: role, text: text))
    }

    private func handleSaved(_ object: [String: Any]) {
        guard let segment = object["segmentId"] as? String, ChatHintFoxContract.isUUID(segment),
              let message = object["messageId"] as? String, ChatHintFoxContract.isUUID(message),
              let sequence = object["sequence"] as? Int, sequence >= 0,
              let role = object["role"] as? String, ["user", "assistant"].contains(role),
              let text = object["text"] as? String, text.count <= ChatHintFoxContract.maxTranscriptCharacters,
              object["source"] as? String == "hintfox_voice" else {
            anomaly("saved.fields", code: "LIVE_INVALID_TRANSCRIPT", type: "message.saved"); return
        }
        // 023: an empty placeholder is not a saved line (its caption stays unconfirmed).
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            anomaly("saved.empty", code: "LIVE_INVALID_TRANSCRIPT", type: "message.saved"); return
        }
        let completeness = object["completeness"] as? String ?? "uncertain"
        let playback = object["playback"] as? String ?? "unverified"
        onEvent?(.saved(ChatHintFoxSavedLine(segmentId: segment.lowercased(), messageId: message.lowercased(),
            sequence: sequence, role: role, text: text,
            completeness: ["uncertain", "complete"].contains(completeness) ? completeness : "uncertain",
            playback: ["unverified", "interrupted"].contains(playback) ? playback : "unverified")))
    }

    /// 024: validated, then passed on as a re-read signal for THIS session's conversation.
    /// A broken frame is logged and skipped; it never touches ready/epoch/audio or the socket.
    private func handleCaseUpdated(_ object: [String: Any]) {
        if let check = ChatHintFoxFrameCheck.caseUpdated(object) {
            anomaly(check, type: "assistant.case.updated"); return
        }
        guard let update = ChatHintFoxFrameCheck.caseUpdate(object, conversationId: request.conversationId) else {
            anomaly("case.conversation", type: "assistant.case.updated"); return
        }
        log.record("case.updated", "state=\(update.state) generation=\(update.generation)")
        onEvent?(.caseUpdated(update))
    }

    private func socketClosed(_ end: ChatHintFoxSocketEnd) {
        guard !closed else { return }
        socket = nil
        log.record("ws.closed", "http=\(end.httpStatus ?? 0) close=\(end.closeCode ?? 0) opened=\(opened)")
        if let status = end.httpStatus, !opened {
            let code: String
            switch status {
            case 410: code = "TOKEN_EXPIRED_OR_USED"
            case 426: code = "CLIENT_UPGRADE_REQUIRED"
            case 409: code = "AUDIO_BUSY"
            case 503: code = "HINTFOX_DISABLED"
            case 401: code = "UNAUTHORIZED"
            case 403: code = "OWNER_ONLY"
            default: code = "HTTP_\(status)"
            }
            fail(.http(status, code)); return
        }
        // A close (even 1000) without `ended`/`error` is not a success.
        fail(.transportLost)
    }

    // MARK: Audio

    private var playbackActive: Bool {
        guard let audio else { return false }
        if audio.queuedMs > 0 { return true }
        if let last = audio.lastNonZeroRenderMs { return deps.clock() - last < 300 }
        return false
    }

    private func captured(_ frame: Data, end: Int64) {
        guard live, ready, permit?.isValid == true, frame.count == ChatHintFoxContract.frameBytes else { return }
        send(["type": "audio.append", "seq": outSeq, "audio": frame.base64EncodedString()])
        if outSeq == 0 {
            let now = deps.clock()
            firstFrameAtMs = now
            log.record("audio.append.first", "seq=0 bytes=\(frame.count) afterReadyMs=\(now - (readyAtMs ?? now))")
        }
        outSeq += 1
        let activePlayback = playbackActive
        let now = deps.clock()
        if activePlayback { if playbackSinceMs == nil { playbackSinceMs = now } } else { playbackSinceMs = nil }
        switch vad.process(frame: frame, endMono: end) {
        case .speechStarted?:
            if !activePlayback { waitingForAnswer = false }
        case .speechEnded(let at)?:
            if let flushed = latency?.speechEnded(at: at, playbackActive: activePlayback) { onEvent?(.latency(flushed)) }
            audio?.armFirstRender()
            waitingForAnswer = true
        case nil: break
        }
        // Barge-in: sustained voice over our own playback (echo-cancelled input).
        // 031: Bluetooth needs louder, longer voice after a hold-off (ChatHintFoxBargeIn).
        guard activePlayback, !awaitingReset else { return }
        let since = now - max(playbackSinceMs ?? now, lastResetAtMs ?? Int64.min)
        if ChatHintFoxBargeIn.shouldInterrupt(route: audio?.route, voicedRunMs: vad.voicedRunMs,
                                              loudRunMs: vad.loudRunMs, sincePlaybackStartMs: since) {
            interrupt(trigger: "barge_in")
        }
    }

    /// Mute and drop our queue at once, then tell the server. Connection stays unless it refuses.
    /// 031: every interrupt logs its trigger, route and levels (numbers only, no audio/text).
    func interrupt(trigger: String = "manual") {
        guard live, ready, !awaitingReset else { return }
        let input = String(format: "%.4f", vad.lastLevel)
        let output = String(format: "%.4f", audio?.outputLevel ?? 0)
        log.record("interrupt", "trigger=\(trigger) route=\(ChatHintFoxBargeIn.logRoute(audio?.route)) "
                   + "voicedRunMs=\(vad.voicedRunMs) inputRms=\(input) outputLevel=\(output) queuedMs=\(audio?.queuedMs ?? 0)")
        audio?.flush()
        clearPendingDeltas()
        awaitingReset = true
        send(["type": "interrupt"])
        if let report = latency?.interrupted(route: audio?.route ?? "unknown") { onEvent?(.latency(report)) }
        waitingForAnswer = false
        setPhase(.listening, level: vad.lastLevel)
    }

    private func tick() {
        guard live, let audio else { return }
        if let rendered = audio.takeFirstRender(),
           let report = latency?.firstRender(at: rendered, outputLatencyMs: audio.outputLatencyMs, route: audio.route) {
            onEvent?(.latency(report))
            waitingForAnswer = false
        }
        // Zero PCM is not speaking: only rendered non-zero samples count.
        let speaking = audio.lastNonZeroRenderMs.map { deps.clock() - $0 < 300 } ?? false
        if speaking { setPhase(.speaking, level: min(1, audio.outputLevel * 4)) }
        else if waitingForAnswer { setPhase(.thinking, level: 0) }
        else { setPhase(.listening, level: min(1, vad.lastLevel * 6)) }
    }

    private func setPhase(_ next: ChatVoiceOrbView.Phase, level: Double) {
        let bounded = ChatVoiceOrbView.boundedLevel(level)
        guard next != phase || abs(bounded - reportedLevel) > 0.02 else { return }
        phase = next; reportedLevel = bounded
        onEvent?(.phase(next, bounded))
    }

    // MARK: Stop

    /// Owner tap, persona change, background, audio interruption. Local audio stops first.
    func stop(reason: String) {
        guard !closed else { return }
        stopReason = ChatHintFoxContract.stopReasons.contains(reason) ? reason : "user"
        finish(error: nil, notifyServer: true)
    }

    /// 015/023: a server frame broke the contract. Records code, rule, frame type, seq, epoch
    /// and the local ready flag (never the frame's audio, text or tokens) in the sanitized stage
    /// log — mirrored to os.Logger (subsystem app.talkhint, category HintFoxStages) — then SKIPS
    /// the frame: no fail/finish/stop/alert. A healthy transport keeps receiving the next valid
    /// frames. `handled` marks early audio that was buffered rather than dropped.
    private func anomaly(_ check: String, code: String = "LIVE_PROTOCOL_ERROR", type: String,
                         seq: Int? = nil, epoch: Int? = nil, handled: Bool = false) {
        guard !closed else { return }
        anomalies += 1
        let seqText = seq.map(String.init) ?? "none", epochText = epoch.map(String.init) ?? "none"
        let outcome = handled ? "buffered" : "skipped"
        log.record("protocol.violation",
                   "code=\(code) check=\(check) type=\(type) seq=\(seqText) epoch=\(epochText) ready=\(ready) \(outcome)")
    }

    private func fail(_ error: ChatHintFoxError) {
        guard !closed else { return }
        finish(error: error, notifyServer: true)
    }

    private func finish(error: ChatHintFoxError?, notifyServer: Bool) {
        guard !closed else { return }
        closed = true
        let check = error?.check.map { " check=\($0)" } ?? ""
        log.record("session.end", "code=\(error?.code ?? "none")\(check) reason=\(stopReason ?? "none") appends=\(outSeq)")
        releaseLocal()
        if let socket {
            if notifyServer, opened { send(["type": "stop", "reason": stopReason ?? "user"]) }
            socket.close()
        }
        socket = nil
        if let report = latency?.ended() { onEvent?(.latency(report)) }
        phase = .idle
        onEvent?(.ended(error))
        remoteCleanup()
    }

    /// Microphone, player, audio session and lease — synchronously, before any network.
    private func releaseLocal() {
        clearPendingDeltas()
        permit?.revoke(); permit = nil
        audio?.onFrame = nil; audio?.onFailure = nil
        audio?.stop(); audio = nil
        meter?.cancel(); meter = nil
        timers.forEach { $0.cancel() }; timers = []
        contextFeed?.stop()
        ChatAudioOwnership.shared.endHintFox(lease)
        lease = nil
    }

    /// Best-effort stop, then one status / reconcile. No new session, no paid reconnect.
    private func remoteCleanup() {
        guard let sessionId else { return }
        let http = deps.http
        Task { [weak self] in
            var state = (try? await http.stop(sessionId))?.state
            if state != "ended" { state = (try? await http.reconcile(sessionId))?.state ?? state }
            self?.onEvent?(.settled(state))
        }
    }

    private func schedule(after seconds: Double, _ action: @escaping @MainActor () -> Void) {
        timers.append(Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
            guard !Task.isCancelled, let self, !self.closed else { return }
            action()
        })
    }
}
