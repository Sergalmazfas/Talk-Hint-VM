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
