import Foundation

/// HintFox REST (same login, same app origin). A separate ephemeral URLSession,
/// redirects refused, no cookies/cache, `Cache-Control: no-store`. Bearer and the
/// connect ticket are never logged. No method here retries anything.
struct ChatHintFoxHTTP {
    typealias Transport = (URLRequest) async throws -> (Data, URLResponse)
    let origin: URL
    let token: () -> String?
    let transport: Transport

    static func ephemeralTransport() -> Transport {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        let session = URLSession(configuration: configuration, delegate: ChatNoRedirect(), delegateQueue: nil)
        return { request in try await session.data(for: request) }
    }

    static func url(_ path: String, origin: URL) throws -> URL {
        guard origin.scheme == "https", let host = origin.host, !host.isEmpty,
              path.hasPrefix("/api/chat-v1/"), !path.contains(".."), !path.contains("%"),
              !path.contains("?"), !path.contains("#"), !path.contains("\\"), !path.contains("//"),
              let url = URL(string: path, relativeTo: origin)?.absoluteURL,
              url.scheme == origin.scheme, url.host == origin.host, url.port == origin.port,
              url.user == nil, url.password == nil, url.query == nil else {
            throw ChatHintFoxError.protocolViolation("URL_REJECTED")
        }
        return url
    }

    func send(_ path: String, method: String, body: [String: Any]? = nil,
              headers: [String: String] = [:]) async throws -> (Data, Int) {
        guard let bearer = token() else { throw ChatHintFoxError.http(401, "UNAUTHORIZED") }
        var request = URLRequest(url: try Self.url(path, origin: origin), cachePolicy: .reloadIgnoringLocalCacheData,
                                 timeoutInterval: 15)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        headers.forEach { request.setValue($0.value, forHTTPHeaderField: $0.key) }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        }
        let (data, response) = try await transport(request)
        guard let http = response as? HTTPURLResponse else { throw ChatHintFoxError.transportLost }
        // A followed redirect would show a different final URL: refuse its content.
        if let final = http.url, final.host != request.url?.host || final.scheme != request.url?.scheme {
            throw ChatHintFoxError.protocolViolation("REDIRECT_REJECTED")
        }
        guard (200..<300).contains(http.statusCode) else {
            let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let code = (object?["error"] as? String).flatMap { Self.validCode($0) ? $0 : nil } ?? "HTTP_\(http.statusCode)"
            throw ChatHintFoxError.http(http.statusCode, code)
        }
        return (data, http.statusCode)
    }

    static func validCode(_ value: String) -> Bool {
        !value.isEmpty && value.count <= 80 && value.unicodeScalars.allSatisfy {
            CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_").contains($0)
        }
    }

    func budget() async throws -> ChatHintFoxBudget {
        let (data, _) = try await send("/api/chat-v1/voice-sessions/budget", method: "GET")
        guard let budget = try? JSONDecoder().decode(ChatHintFoxBudget.self, from: data), budget.isValid else {
            throw ChatHintFoxError.protocolViolation("BUDGET_INVALID")
        }
        return budget
    }

    /// Strict body from the contract; nothing else (server JSON is strict). The version is
    /// the frozen session snapshot's: 1 for Dev, 2 for the production pilot. Never
    /// ownerPilot, environment, model/voice or a client budget.
    static func prepareBody(_ consent: ChatHintFoxConsent) -> [String: Any] {
        ["clientRequestId": consent.clientRequestId.uuidString.lowercased(),
         "contractVersion": consent.contract.contractVersion,
         "language": consent.language,
         "consent": ["accepted": true, "budgetScope": consent.budgetScope,
                     "budgetRevision": consent.budgetRevision]]
    }

    /// `X-TalkHint-Voice-Revision`: 9 for production, 8 for Dev — same snapshot as the body.
    static func prepareHeaders(_ consent: ChatHintFoxConsent) -> [String: String] {
        ["X-TalkHint-Voice-Revision": String(consent.contract.clientRevision)]
    }

    func prepare(_ consent: ChatHintFoxConsent) async throws -> ChatHintFoxPrepared {
        guard ChatHintFoxContract.isUUID(consent.conversationId) || APIClient.validAgataComponent(consent.conversationId) else {
            throw ChatHintFoxError.protocolViolation("CONVERSATION_INVALID")
        }
        let (data, status) = try await send("/api/chat-v1/conversations/\(consent.conversationId)/hintfox/sessions",
            method: "POST", body: Self.prepareBody(consent), headers: Self.prepareHeaders(consent))
        guard status == 201, let prepared = ChatHintFoxPrepared.decode(data) else {
            throw ChatHintFoxPrepareRejected(sessionId: status == 201 ? ChatHintFoxPrepared.sessionId(in: data) : nil)
        }
        do {
            try prepared.validate(for: consent)
        } catch {
            // Wrong environment/pilot/version/identity: never connect, but the server did
            // prepare (and reserve) a session — hand its id back so it is stopped.
            throw ChatHintFoxPrepareRejected(sessionId: ChatHintFoxContract.isUUID(prepared.sessionId)
                                             ? prepared.sessionId.lowercased() : nil)
        }
        return prepared
    }

    func status(_ sessionId: String) async throws -> ChatHintFoxStatus {
        try await sessionCall(sessionId, suffix: "", method: "GET")
    }
    func stop(_ sessionId: String) async throws -> ChatHintFoxStatus {
        try await sessionCall(sessionId, suffix: "/stop", method: "POST")
    }
    func reconcile(_ sessionId: String) async throws -> ChatHintFoxStatus {
        try await sessionCall(sessionId, suffix: "/reconcile", method: "POST")
    }
    private func sessionCall(_ sessionId: String, suffix: String, method: String) async throws -> ChatHintFoxStatus {
        guard ChatHintFoxContract.isUUID(sessionId) else { throw ChatHintFoxError.protocolViolation("SESSION_INVALID") }
        let (data, _) = try await send("/api/chat-v1/hintfox/sessions/\(sessionId.lowercased())\(suffix)",
                                       method: method, body: method == "POST" ? [:] : nil)
        guard let status = try? JSONDecoder().decode(ChatHintFoxStatus.self, from: data),
              status.sessionId.lowercased() == sessionId.lowercased() else {
            throw ChatHintFoxError.protocolViolation("STATUS_INVALID")
        }
        return status
    }

    func latency(_ report: ChatVoiceLatencyReport) async throws {
        let (data, _) = try await send("/api/chat-v1/voice-sessions/latency", method: "POST", body: report.json)
        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        guard object?["saved"] as? Bool == true else { throw ChatHintFoxError.protocolViolation("LATENCY_NOT_SAVED") }
    }
}

/// A 201 that failed the contract checks. Reported as PREPARE_INVALID; the session id
/// (if the server gave one) is used only for the safe server stop/reconcile.
struct ChatHintFoxPrepareRejected: Error {
    let sessionId: String?
}

/// One monotonic device clock for speech end, render and reports (mach uptime base,
/// the same base as AVAudioTime host time). Int64 milliseconds: large uptimes are fine.
enum ChatVoiceMonoClock {
    static func nowMs() -> Int64 {
        Int64(clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1_000_000)
    }
}

/// Shared HintFox / Agata latency record. Device signal estimate, NOT proof of audible sound.
/// Contains no speech, text or audio.
struct ChatVoiceLatencyReport: Equatable {
    enum Persona: String { case agata, hintfox }
    enum Association: String { case singlePending = "single_pending", ambiguous, unavailable }
    let measurementId: UUID
    let sessionId: String
    let persona: Persona
    var segmentId: String? = nil
    let speechEndMonoMs: Int64?
    let firstRenderMonoMs: Int64?
    let outputLatencyMs: Int?
    let association: Association
    let reason: String?
    let route: String
    let interrupted: Bool

    /// Only an unambiguous, uninterrupted turn with both times has a number.
    var delayMs: Int? {
        guard association == .singlePending, !interrupted,
              let end = speechEndMonoMs, let render = firstRenderMonoMs,
              let output = outputLatencyMs, (0...10_000).contains(output) else { return nil }
        let value = render - end + Int64(output)
        return (0...600_000).contains(value) ? Int(value) : nil
    }

    var json: [String: Any] {
        func value<T>(_ v: T?) -> Any { v.map { $0 as Any } ?? NSNull() }
        let safeReason = reason.flatMap { ChatHintFoxHTTP.validCode($0) ? $0 : nil }
        return ["measurementId": measurementId.uuidString.lowercased(),
                "sessionId": sessionId,
                "persona": persona.rawValue,
                "segmentId": value(segmentId),
                "method": "device_signal_estimate_v1",
                "speechEndMonoMs": value(speechEndMonoMs),
                "firstRenderMonoMs": value(firstRenderMonoMs),
                "outputLatencyMs": value(outputLatencyMs),
                "delayMs": value(delayMs),
                "association": association.rawValue,
                "reason": value(safeReason),
                "route": ["speaker", "receiver", "headphones", "bluetooth"].contains(route) ? route : "unknown",
                "interrupted": interrupted]
    }

    /// Agata has no safe PCM render hook: the number is null, never RTC energy.
    static func agataNoRenderHook(sessionId: String, speechEndMonoMs: Int64) -> ChatVoiceLatencyReport {
        ChatVoiceLatencyReport(measurementId: UUID(), sessionId: sessionId, persona: .agata,
            speechEndMonoMs: speechEndMonoMs, firstRenderMonoMs: nil, outputLatencyMs: nil,
            association: .unavailable, reason: "no_render_hook", route: "unknown", interrupted: false)
    }
}

/// HintFox speech-end → first non-zero rendered PCM. Overlaps become ambiguous;
/// barge-in marks interrupted. Neither ever becomes "0 ms".
struct ChatHintFoxLatencyTracker {
    private struct Pending { var speechEnd: Int64; var ambiguous: Bool }
    private var pending: Pending?
    let sessionId: String

    init(sessionId: String) { self.sessionId = sessionId }

    var isPending: Bool { pending != nil }

    /// Returns a report to send for a previous turn that is now ambiguous, if any.
    mutating func speechEnded(at mono: Int64, playbackActive: Bool) -> ChatVoiceLatencyReport? {
        var flushed: ChatVoiceLatencyReport?
        if let previous = pending {
            // A second utterance before the first answer rendered: no single association.
            flushed = report(previous.speechEnd, render: nil, output: nil, association: .ambiguous,
                             reason: "overlapping_turns", route: "unknown", interrupted: false)
            pending = Pending(speechEnd: mono, ambiguous: true)
        } else {
            pending = Pending(speechEnd: mono, ambiguous: playbackActive)
        }
        return flushed
    }

    mutating func firstRender(at mono: Int64, outputLatencyMs: Double, route: String) -> ChatVoiceLatencyReport? {
        guard let current = pending else { return nil }
        pending = nil
        let output = outputLatencyMs.isFinite && outputLatencyMs >= 0 ? Int(outputLatencyMs.rounded()) : nil
        let valid = mono >= current.speechEnd
        return report(current.speechEnd, render: mono, output: output,
                      association: current.ambiguous || !valid ? .ambiguous : .singlePending,
                      reason: current.ambiguous ? "playback_overlap" : (valid ? nil : "clock_order"),
                      route: route, interrupted: false)
    }

    mutating func interrupted(route: String) -> ChatVoiceLatencyReport? {
        guard let current = pending else { return nil }
        pending = nil
        return report(current.speechEnd, render: nil, output: nil, association: .ambiguous,
                      reason: "interrupted", route: route, interrupted: true)
    }

    mutating func ended() -> ChatVoiceLatencyReport? {
        guard let current = pending else { return nil }
        pending = nil
        return report(current.speechEnd, render: nil, output: nil, association: .unavailable,
                      reason: "no_output_before_end", route: "unknown", interrupted: false)
    }

    private func report(_ end: Int64, render: Int64?, output: Int?, association: ChatVoiceLatencyReport.Association,
                        reason: String?, route: String, interrupted: Bool) -> ChatVoiceLatencyReport {
        ChatVoiceLatencyReport(measurementId: UUID(), sessionId: sessionId, persona: .hintfox,
            speechEndMonoMs: end, firstRenderMonoMs: render, outputLatencyMs: output,
            association: association, reason: reason, route: route, interrupted: interrupted)
    }
}
