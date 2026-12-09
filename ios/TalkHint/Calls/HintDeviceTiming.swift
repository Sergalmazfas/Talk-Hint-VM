import Foundation

/// 018: single monotonic phone clock for DeepHint and LiveHint screen latency.
///
/// Both times of a `hint_device_timing` frame must come from this clock. It is
/// based on the kernel uptime (`DispatchTime`), never `Date()` or a server
/// timestamp. `clockId` identifies this process lifetime of the clock.
struct HintMonotonicClock {
    let clockId: String
    private let nowNanos: () -> UInt64

    init(clockId: String = UUID().uuidString.lowercased(),
         nowNanos: @escaping () -> UInt64 = { DispatchTime.now().uptimeNanoseconds }) {
        self.clockId = clockId
        self.nowNanos = nowNanos
    }

    static let shared = HintMonotonicClock()

    func nowMs() -> Int64 { Int64(nowNanos() / 1_000_000) }
}

/// Source of the physical end of the GUEST's speech as heard on the phone, on
/// the same monotonic clock, for a given card.
///
/// Status (proved on this build): Hint calls use Twilio `DefaultAudioDevice`,
/// which renders remote audio internally and exposes no PCM/render callback.
/// The only custom device (`CopilotAudioDevice`) is reserved for Copilot; using
/// it for Hint would change the audio session/routing, which 018 forbids.
/// The server's `/ui` frames carry no phone-clock end-of-speech either. So no
/// reliable, card-matched guest speech end exists and nothing is measured.
protocol GuestSpeechEndSource {
    func speechEndMonoMs(callSid: String, provider: HintProvider, utteranceId: Int) -> Int64?
}

/// The production source: always unknown. Never substitutes STT-final, ACK,
/// WebSocket arrival, the owner microphone or an animation timer.
struct UnavailableGuestSpeechEnd: GuestSpeechEndSource {
    func speechEndMonoMs(callSid: String, provider: HintProvider, utteranceId: Int) -> Int64? { nil }
}

/// Builds `hint_device_timing` only from two real phone-clock instants.
/// Anything unknown, ambiguous, out of range or over the per-call cap → nil
/// (no numeric payload). Purely local; never touches audio.
struct HintDeviceTimingRecorder {
    static let maxLatencyMs: Int64 = 60_000
    static let maxCardsPerCall = 200

    let clock: HintMonotonicClock
    let source: GuestSpeechEndSource
    private var reported: [String: Set<String>] = [:]

    init(clock: HintMonotonicClock = .shared, source: GuestSpeechEndSource = UnavailableGuestSpeechEnd()) {
        self.clock = clock
        self.source = source
    }

    /// Call after the card was really displayed (post layout/display pass).
    mutating func cardDisplayed(callSid: String, provider: HintProvider, utteranceId: Int,
                                cardVisibleMonoMs: Int64) -> [String: Any]? {
        guard !callSid.isEmpty, utteranceId >= 0 else { return nil }
        let key = "\(provider.rawValue):\(utteranceId)"
        var seen = reported[callSid] ?? []
        guard !seen.contains(key), seen.count < Self.maxCardsPerCall,
              let speechEnd = source.speechEndMonoMs(callSid: callSid, provider: provider,
                                                     utteranceId: utteranceId) else { return nil }
        let latency = cardVisibleMonoMs - speechEnd
        guard (0...Self.maxLatencyMs).contains(latency) else { return nil }
        seen.insert(key)
        reported[callSid] = seen
        return ["type": "hint_device_timing", "callSid": callSid, "provider": provider.rawValue,
                "utteranceId": utteranceId, "speechEndMonoMs": speechEnd,
                "cardVisibleMonoMs": cardVisibleMonoMs, "clockId": clock.clockId]
    }
}

/// 035: `hint_device_timing` v2 with `receiveToRenderMs` — the duration on the
/// phone's MONOTONIC clock (`HintMonotonicClock`, kernel uptime, never
/// `Date()`) from receiving the WebSocket `suggestion` frame of this revision
/// to the real on-screen commit of the card. The server adds its own
/// `(card_sent - EndOfTurn)` and half the ACK RTT, so no clocks are mixed.
/// Sent once per hintId for `first_words` (first render of that hintId) and
/// once for `final` (first render of its final revision); at most
/// `maxSendsPerCall` per call. Works for every provider (deepHint / liveHint /
/// katHint). Purely local; anything unknown or out of range -> nothing sent.
struct HintRenderTimingRecorder {
    static let maxSendsPerCall = 200
    static let maxReceiveToRenderMs: Int64 = 30_000
    static let timedPhases: Set<HintVisiblePhase> = [.firstWords, .final]
    static let payloadKeys: Set<String> = [
        "type", "contractVersion", "callSid", "provider", "utteranceId", "hintId", "epoch",
        "hintRevision", "visiblePhase", "receiveToRenderMs",
    ]

    private let monoNowMs: () -> Int64
    private var sent: Set<String> = []
    private var perCall: [String: Int] = [:]

    init(monoNowMs: @escaping () -> Int64 = { HintMonotonicClock.shared.nowMs() }) {
        self.monoNowMs = monoNowMs
    }

    /// Monotonic reading for "now" (call it inside the post-render hook).
    func nowMs() -> Int64 { monoNowMs() }

    /// Render hook: `origin`'s revision, received at `receivedMonoMs`, was
    /// really committed to the screen at `renderedMonoMs` (both on the same
    /// monotonic clock). Returns the frames to send (deduplicated by
    /// callSid + hintId + phase, capped per call).
    mutating func cardRendered(origin: HintFrameOrigin, phases: [HintVisiblePhase],
                               receivedMonoMs: Int64?, renderedMonoMs: Int64) -> [[String: Any]] {
        guard let receivedMonoMs, receivedMonoMs >= 0, renderedMonoMs >= 0,
              origin.isValidSharedSuggestion, let sid = origin.callSid,
              let provider = origin.knownProvider, let utterance = origin.utteranceId, utterance > 0,
              let hintId = origin.hintId, !hintId.isEmpty,
              let epoch = origin.epoch, let revision = origin.hintRevision else { return [] }
        let receiveToRender = max(0, renderedMonoMs - receivedMonoMs)
        guard receiveToRender <= Self.maxReceiveToRenderMs else { return [] }
        var out: [[String: Any]] = []
        for phase in phases where Self.timedPhases.contains(phase) {
            guard (perCall[sid] ?? 0) < Self.maxSendsPerCall else { break }
            guard sent.insert("\(sid)|\(hintId)|\(phase.rawValue)").inserted else { continue }
            perCall[sid, default: 0] += 1
            let payload: [String: Any] = [
                "type": "hint_device_timing", "contractVersion": 2, "callSid": sid,
                "provider": provider.rawValue, "utteranceId": utterance, "hintId": hintId,
                "epoch": epoch, "hintRevision": revision, "visiblePhase": phase.rawValue,
                "receiveToRenderMs": receiveToRender,
            ]
            if Self.isValidPayload(payload) { out.append(payload) }
        }
        return out
    }

    /// Strict shape of the outgoing render frame (also re-checked by the stream).
    static func isValidPayload(_ payload: [String: Any]) -> Bool {
        func int(_ key: String) -> Int64? {
            guard let n = payload[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
            let d = n.doubleValue
            guard d.isFinite, d.rounded() == d else { return nil }
            return n.int64Value
        }
        guard Set(payload.keys) == payloadKeys,
              payload["type"] as? String == "hint_device_timing", int("contractVersion") == 2,
              let sid = payload["callSid"] as? String, !sid.isEmpty,
              (payload["provider"] as? String).flatMap(HintProvider.init(rawValue:)) != nil,
              let utterance = int("utteranceId"), utterance > 0,
              let hintId = payload["hintId"] as? String, !hintId.isEmpty,
              let epoch = int("epoch"), epoch > 0, let revision = int("hintRevision"), revision > 0,
              let phase = (payload["visiblePhase"] as? String).flatMap(HintVisiblePhase.init(rawValue:)),
              timedPhases.contains(phase),
              let duration = int("receiveToRenderMs"),
              (0...maxReceiveToRenderMs).contains(duration) else { return false }
        return true
    }
}

/// 019: phases of one updatable card that may be timed. No other values exist.
enum HintVisiblePhase: String, CaseIterable {
    case firstWords = "first_words"
    case englishComplete = "english_complete"
    case final

    /// Phases a rendered revision proves. `english_complete` needs the
    /// explicit `englishComplete:true` flag or the final frame — never guessed.
    static func proven(by origin: HintFrameOrigin) -> [HintVisiblePhase] {
        var phases: [HintVisiblePhase] = [.firstWords]
        if origin.hasCompleteEnglish { phases.append(.englishComplete) }
        if origin.isFinalPhase { phases.append(.final) }
        return phases
    }
}

/// 019: `hint_device_timing` v2 — ONE monotonic phone clock for "end of the
/// really heard remote speech" → card phase rendered on screen.
///
/// The render side is real: the call screen reports the moment the actual
/// current revision was committed to the screen (`cardRendered`). The speech
/// end side comes only from `GuestSpeechEndSource`; it may become known
/// after the render, so marks wait in `pending` until `flush()` finds it.
/// Production uses `UnavailableGuestSpeechEnd` (Twilio `DefaultAudioDevice`
/// has no remote-audio hook), so NO payload is ever produced there. Final
/// STT, server time, ACK or WebSocket arrival are never substituted.
/// A negative delta is valid (card was visible before the speech ended).
struct HintPhaseTimingRecorder {
    static let maxAbsDeltaMs: Int64 = 60_000
    static let maxMarksPerCall = 600
    static let payloadKeys: Set<String> = [
        "type", "contractVersion", "callSid", "provider", "utteranceId", "hintId", "epoch",
        "hintRevision", "visiblePhase", "speechEndMonoMs", "cardVisibleMonoMs", "clockId",
    ]

    struct Mark: Equatable {
        let callSid: String
        let provider: HintProvider
        let utteranceId: Int
        let hintId: String
        let epoch: Int
        let hintRevision: Int
        let phase: HintVisiblePhase
        let cardVisibleMonoMs: Int64
    }

    let clock: HintMonotonicClock
    let source: GuestSpeechEndSource
    private var marked: Set<String> = []
    private var perCall: [String: Int] = [:]
    private(set) var pending: [Mark] = []

    init(clock: HintMonotonicClock = .shared, source: GuestSpeechEndSource = UnavailableGuestSpeechEnd()) {
        self.clock = clock
        self.source = source
    }

    /// Render hook: `origin`'s revision is the current card and was really
    /// committed to the screen at `cardVisibleMonoMs` (this clock). Each
    /// hintId + phase is marked once (its first real render).
    mutating func cardRendered(origin: HintFrameOrigin, phases: [HintVisiblePhase],
                               cardVisibleMonoMs: Int64) -> [[String: Any]] {
        guard origin.isValidSharedSuggestion, let sid = origin.callSid, let provider = origin.knownProvider,
              let utterance = origin.utteranceId, utterance > 0, let hintId = origin.hintId,
              let epoch = origin.epoch, let revision = origin.hintRevision else { return [] }
        for phase in phases {
            let key = "\(sid)|\(hintId)|\(phase.rawValue)"
            guard (perCall[sid] ?? 0) < Self.maxMarksPerCall, marked.insert(key).inserted else { continue }
            perCall[sid, default: 0] += 1
            pending.append(Mark(callSid: sid, provider: provider, utteranceId: utterance, hintId: hintId,
                                epoch: epoch, hintRevision: revision, phase: phase,
                                cardVisibleMonoMs: cardVisibleMonoMs))
        }
        return flush()
    }

    /// Re-checks pending marks (call when a speech-end hook reports late).
    mutating func flush() -> [[String: Any]] {
        var ready: [[String: Any]] = []
        var waiting: [Mark] = []
        for mark in pending {
            guard let end = source.speechEndMonoMs(callSid: mark.callSid, provider: mark.provider,
                                                   utteranceId: mark.utteranceId) else {
                waiting.append(mark)
                continue
            }
            let payload: [String: Any] = [
                "type": "hint_device_timing", "contractVersion": 2, "callSid": mark.callSid,
                "provider": mark.provider.rawValue, "utteranceId": mark.utteranceId, "hintId": mark.hintId,
                "epoch": mark.epoch, "hintRevision": mark.hintRevision, "visiblePhase": mark.phase.rawValue,
                "speechEndMonoMs": end, "cardVisibleMonoMs": mark.cardVisibleMonoMs, "clockId": clock.clockId,
            ]
            if Self.isValidPayload(payload) { ready.append(payload) }
        }
        pending = Array(waiting.suffix(Self.maxMarksPerCall))
        return ready
    }

    /// Strict shape of the outgoing frame (also re-checked by the stream).
    static func isValidPayload(_ payload: [String: Any]) -> Bool {
        func int(_ key: String) -> Int64? {
            guard let n = payload[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
            let d = n.doubleValue
            guard d.isFinite, d.rounded() == d else { return nil }
            return n.int64Value
        }
        guard Set(payload.keys) == payloadKeys,
              payload["type"] as? String == "hint_device_timing", int("contractVersion") == 2,
              let sid = payload["callSid"] as? String, !sid.isEmpty,
              (payload["provider"] as? String).flatMap(HintProvider.init(rawValue:)) != nil,
              let utterance = int("utteranceId"), utterance > 0,
              let hintId = payload["hintId"] as? String, !hintId.isEmpty,
              let epoch = int("epoch"), epoch > 0, let revision = int("hintRevision"), revision > 0,
              (payload["visiblePhase"] as? String).flatMap(HintVisiblePhase.init(rawValue:)) != nil,
              let end = int("speechEndMonoMs"), end >= 0,
              let visible = int("cardVisibleMonoMs"), visible >= 0,
              let clockId = payload["clockId"] as? String, !clockId.isEmpty else { return false }
        return abs(visible - end) <= maxAbsDeltaMs
    }
}
