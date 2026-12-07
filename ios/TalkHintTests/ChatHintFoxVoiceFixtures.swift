import Foundation
import XCTest
@testable import TalkHint

/// 008 fixtures: no OpenAI, no Retell, no real socket, microphone or speaker.
enum HintFoxFixture {
    static let conversation = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b"
    static let session = "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d"
    static let revision = String(repeating: "a", count: 64)
    static let ticket = String(repeating: "T", count: 43)
    static let bearer = "fixture-bearer"

    static func capability(available: Bool = true, environment: String = "development",
                           contractVersion: Int = 1, transport: String = "talkhint-live-ws") -> [String: Any] {
        ["available": available, "contractVersion": contractVersion, "transport": transport,
         "model": "gpt-live-1.1", "voice": "marin", "maxSeconds": 300, "idleTimeoutSeconds": 30,
         "environment": environment, "budgetScope": "chat-voice-shared", "clientRevisionRequired": 8,
         // 014: direct start under the shared monthly postpaid policy.
         "consentRequired": false, "budgetPolicy": "monthly-postpaid-v1"]
    }

    static func budget(remaining: Int64 = 5_000_000, occupied: Int64 = 0, unknown: Bool = false,
                       active: [String: Any]? = nil) -> [String: Any] {
        ["scope": "chat-voice-shared", "day": "2026-12-01", "timeZone": "America/Chicago",
         "limitMicroUsd": 5_000_000, "occupiedMicroUsd": occupied, "remainingMicroUsd": remaining,
         "revision": revision, "blockedByUnknown": unknown, "activeSession": active ?? NSNull()]
    }

    static func prepared(conversation: String = conversation, session: String = session) -> [String: Any] {
        var budget = budget(remaining: 4_733_333, occupied: 266_667)
        budget["reservedSessionMicroUsd"] = 266_667
        return ["sessionId": session, "conversationId": conversation, "state": "prepared",
                "model": "gpt-live-1.1", "voice": "marin", "transport": "talkhint-live-ws",
                "socketPath": "/chat-hintfox-stream", "connectToken": ticket,
                "expiresAt": "2026-12-01T12:00:30Z", "maxSeconds": 300, "idleTimeoutSeconds": 30,
                "audio": ["encoding": "pcm16le", "sampleRateHz": 24000, "channels": 1, "frameMs": 20],
                "budget": budget]
    }

    static func status(_ state: String, session: String = session) -> [String: Any] {
        ["sessionId": session, "conversationId": conversation, "state": state, "endReason": NSNull(),
         "lastMessageSequence": NSNull(), "budget": budget(), "errorCode": NSNull(),
         "usage": ["providerSeconds": NSNull(), "costMicroUsd": NSNull(), "kind": "estimate_not_invoice"]]
    }

    static func ready(session: String = session) -> [String: Any] {
        ["type": "ready", "sessionId": session, "model": "gpt-live-1.1", "voice": "marin",
         "inputSampleRateHz": 24000, "outputSampleRateHz": 24000, "contextTruncated": false]
    }

    // MARK: 009 production owner pilot (v2)

    static func productionCapability() -> [String: Any] {
        var object = capability(environment: "production", contractVersion: 2)
        object["clientRevisionRequired"] = 9
        object["ownerPilot"] = true
        return object
    }
    static func productionPrepared(session: String = session) -> [String: Any] {
        var object = prepared(session: session)
        object["contractVersion"] = 2
        object["environment"] = "production"
        object["ownerPilot"] = true
        return object
    }
    static func productionReady(session: String = session) -> [String: Any] {
        var object = ready(session: session)
        object["contractVersion"] = 2
        object["environment"] = "production"
        object["ownerPilot"] = true
        return object
    }

    static func pcm(_ value: Int16, samples: Int = 480) -> Data {
        ChatHintFoxPCM.data([Int16](repeating: value, count: samples))
    }
}

/// 012: an end-of-session status is "<explanation> Code: <CODE>"; this returns the
/// explanation part so older assertions keep comparing the localized text.
func hintFoxPlain(_ status: String?) -> String? {
    guard let status else { return nil }
    let format = ChatHintFoxText.get("errorCode")
    guard let first = format.range(of: "%1$@"), let second = format.range(of: "%2$@") else { return status }
    let separator = String(format[first.upperBound..<second.lowerBound])
    guard !separator.isEmpty, let cut = status.range(of: separator, options: .backwards) else { return status }
    return String(status[..<cut.lowerBound])
}

/// Shared, ordered log of HTTP/WS/audio effects (thread-safe: the HTTP transport is off-main).
final class HintFoxEventLog: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [String] = []
    func add(_ item: String) { lock.lock(); items.append(item); lock.unlock() }
    var all: [String] { lock.lock(); defer { lock.unlock() }; return items }
}

/// Fixture HTTP server for both the normal chat APIClient and the HintFox client.
final class HintFoxFixtureServer: @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: [URLRequest] = []
    private var responses: [String: (Int, Any)] = [:]
    private var failures: [String: Error] = [:]
    private var holds: Set<String> = []
    private var waiting: [String: CheckedContinuation<Void, Never>] = [:]
    let log: HintFoxEventLog
    var capabilities: [String: Any]?
    var messages: [[String: Any]] = []

    init(log: HintFoxEventLog = HintFoxEventLog(), hintFox: [String: Any]? = nil) {
        self.log = log
        capabilities = hintFox
    }

    func respond(_ key: String, _ status: Int, _ body: Any) { lock.lock(); responses[key] = (status, body); lock.unlock() }
    func fail(_ key: String, _ error: Error) { lock.lock(); failures[key] = error; lock.unlock() }
    func hold(_ key: String) { lock.lock(); holds.insert(key); lock.unlock() }
    func release(_ key: String) {
        lock.lock(); holds.remove(key); let c = waiting.removeValue(forKey: key); lock.unlock()
        c?.resume()
    }
    func isWaiting(_ key: String) -> Bool { lock.lock(); defer { lock.unlock() }; return waiting[key] != nil }
    var requests: [URLRequest] { lock.lock(); defer { lock.unlock() }; return recorded }
    var keys: [String] { requests.map { "\($0.httpMethod ?? "") \($0.url!.path)" } }
    func count(_ key: String) -> Int { keys.filter { $0 == key }.count }
    var hintFoxKeys: [String] { keys.filter { $0.contains("hintfox") || $0.contains("voice-sessions") } }

    static var prepareKey: String { "POST /api/chat-v1/conversations/\(HintFoxFixture.conversation)/hintfox/sessions" }
    static var budgetKey: String { "GET /api/chat-v1/voice-sessions/budget" }
    static func stopKey(_ id: String = HintFoxFixture.session) -> String { "POST /api/chat-v1/hintfox/sessions/\(id)/stop" }
    static func reconcileKey(_ id: String = HintFoxFixture.session) -> String {
        "POST /api/chat-v1/hintfox/sessions/\(id)/reconcile"
    }

    func transport(_ request: URLRequest) async throws -> (Data, URLResponse) {
        let key = "\(request.httpMethod ?? "") \(request.url!.path)"
        lock.lock()
        recorded.append(request)
        let held = holds.contains(key)
        lock.unlock()
        log.add("http \(key)")
        if held {
            await withCheckedContinuation { c in
                lock.lock(); waiting[key] = c; lock.unlock()
            }
        }
        lock.lock()
        let failure = failures[key]
        let configured = responses[key]
        lock.unlock()
        if let failure { throw failure }
        let (status, body) = configured ?? defaultResponse(key)
        let data = try JSONSerialization.data(withJSONObject: body)
        return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }

    private func defaultResponse(_ key: String) -> (Int, Any) {
        switch key {
        case "GET /api/chat-v1/capabilities":
            var object: [String: Any] = ["ai": ["available": false], "voice": ["available": false],
                "attachments": ["available": false, "mimeTypes": [], "maxBytes": 2097152]]
            if let capabilities { object["hintFoxVoice"] = capabilities }
            return (200, object)
        case "GET /api/chat-v1/conversations":
            return (200, ["conversations": [["id": HintFoxFixture.conversation, "title": "Fixture",
                                              "createdAt": "2026-12-01T10:00:00Z", "updatedAt": "2026-12-01T10:00:00Z"]]])
        case "GET /api/chat-v1/conversations/\(HintFoxFixture.conversation)/messages":
            return (200, ["messages": messages, "hasMore": false])
        case Self.budgetKey: return (200, HintFoxFixture.budget())
        case Self.prepareKey: return (201, HintFoxFixture.prepared())
        case Self.stopKey(), Self.reconcileKey(): return (200, HintFoxFixture.status("ended"))
        case "POST /api/chat-v1/voice-sessions/latency": return (200, ["saved": true, "measurementId": UUID().uuidString])
        default: return (404, ["error": "NOT_FOUND"])
        }
    }
}

@MainActor
final class FakeHintFoxSocket: ChatHintFoxSocket {
    let request: URLRequest
    var onOpen: (() -> Void)?
    var onText: ((String) -> Void)?
    var onClose: ((ChatHintFoxSocketEnd) -> Void)?
    private(set) var sent: [[String: Any]] = []
    /// Wall-clock (uptime ns) of each `send`, same order as `sent`.
    private(set) var sentAtNs: [UInt64] = []
    private(set) var connected = false
    private(set) var closed = false
    let log: HintFoxEventLog

    init(request: URLRequest, log: HintFoxEventLog) { self.request = request; self.log = log }
    func connect() { connected = true; log.add("ws connect") }
    func send(_ text: String) {
        let object = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:]
        sent.append(object)
        sentAtNs.append(DispatchTime.now().uptimeNanoseconds)
        log.add("ws send \(object["type"] as? String ?? "?")")
    }
    func close() { closed = true; log.add("ws close") }
    var types: [String] { sent.map { $0["type"] as? String ?? "?" } }

    func open() { onOpen?() }
    func server(_ object: [String: Any]) {
        let data = try! JSONSerialization.data(withJSONObject: object)
        onText?(String(data: data, encoding: .utf8)!)
    }
    func drop(httpStatus: Int? = nil) { onClose?(ChatHintFoxSocketEnd(httpStatus: httpStatus, failed: true)) }
}

/// Fake audio layer using the REAL bounded playback buffer and render logic.
@MainActor
final class FakeHintFoxAudio: ChatHintFoxAudioIO {
    var onFrame: ((Data, Int64) -> Void)?
    var onFailure: ((String) -> Void)?
    let buffer = ChatHintFoxPlaybackBuffer()
    private(set) var started = false
    private(set) var stopped = false
    private(set) var flushes = 0
    private(set) var enqueued = 0
    private(set) var permit: ChatHintFoxCapturePermit?
    var outputLatencyMs = 12.0
    var route = "speaker"
    let log: HintFoxEventLog

    /// 012: a start failure the real engine can raise (e.g. MICROPHONE_DENIED).
    var startError: ChatHintFoxError?
    /// 012: like a real tap — the first 20 ms microphone buffer arrives asynchronously
    /// this many seconds after `start` (nil = the test captures by hand).
    var autoCaptureAfter: Double?

    init(log: HintFoxEventLog) { self.log = log }
    func start(permit: ChatHintFoxCapturePermit) throws {
        guard permit.isValid else { throw ChatHintFoxError.audio("AUDIO_START_REFUSED") }
        if let startError { log.add("audio start failed"); throw startError }
        self.permit = permit; started = true; log.add("audio start")
        if let delay = autoCaptureAfter {
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                self?.capture(HintFoxFixture.pcm(300), end: ChatVoiceMonoClock.nowMs())
            }
        }
    }
    func enqueue(_ pcm: Data) -> Bool {
        guard started, !stopped else { return false }
        enqueued += 1
        return buffer.enqueue(pcm)
    }
    func flush() { flushes += 1; buffer.flush(); log.add("audio flush") }
    func stop() { stopped = true; buffer.flush(); log.add("audio stop") }
    func armFirstRender() { buffer.arm() }
    func takeFirstRender() -> Int64? { buffer.takeFirstRender() }
    var lastNonZeroRenderMs: Int64? { buffer.lastNonZeroRenderMs }
    var queuedMs: Int { buffer.queuedSamples * 1000 / 24000 }
    var outputLevel: Double { buffer.outputLevel }

    /// Pull `frames` through the real render callback body.
    func render(frames: Int, at mono: Int64) {
        var out = [Float](repeating: 0, count: frames)
        out.withUnsafeMutableBufferPointer { buffer.render(into: $0.baseAddress!, frames: frames, startMono: mono) }
    }
    /// Captured microphone frame; only reaches the session through a valid permit.
    func capture(_ frame: Data, end: Int64) {
        guard permit?.isValid == true else { return }
        onFrame?(frame, end)
    }
}

/// Everything a HintFox fixture run observes.
@MainActor
final class HintFoxHarness {
    let log = HintFoxEventLog()
    let server: HintFoxFixtureServer
    private(set) var sockets: [FakeHintFoxSocket] = []
    private(set) var audios: [FakeHintFoxAudio] = []
    var permissionCalls = 0
    var permissionResult = true
    var holdPermission = false
    private var permissionWaiter: CheckedContinuation<Bool, Never>?
    var phoneBusy = false
    var now: Int64 = 9_000_000_000_000 // ~104 days of uptime: large values must work
    var readyTimeout = 100.0
    var openTimeout = 100.0
    var firstFrameTimeout = 100.0
    var audioStartError: ChatHintFoxError?
    var autoCaptureAfter: Double?
    /// 022: chosen conversation language; nil = not chosen (never read from UserDefaults here).
    var conversationLanguage: String?
    /// Isolated per run (not mirrored to the system log).
    let stageLog = ChatHintFoxStageLog(mirror: false)

    init(hintFox: [String: Any]? = HintFoxFixture.capability()) {
        server = HintFoxFixtureServer(log: log, hintFox: hintFox)
    }

    var deps: ChatHintFoxDependencies {
        let server = server
        return ChatHintFoxDependencies(
            http: ChatHintFoxHTTP(origin: URL(string: "https://talkhint-native-tests.invalid")!,
                                  token: { HintFoxFixture.bearer }, transport: { try await server.transport($0) }),
            socketFactory: { [unowned self] request in
                let socket = FakeHintFoxSocket(request: request, log: self.log)
                self.sockets.append(socket)
                return socket
            },
            audioFactory: { [unowned self] in
                let audio = FakeHintFoxAudio(log: self.log)
                audio.startError = self.audioStartError
                audio.autoCaptureAfter = self.autoCaptureAfter
                self.audios.append(audio)
                return audio
            },
            requestMicrophone: { [unowned self] in
                self.permissionCalls += 1
                self.log.add("permission")
                if self.holdPermission {
                    return await withCheckedContinuation { self.permissionWaiter = $0 }
                }
                return self.permissionResult
            },
            phoneBusy: { [unowned self] in self.phoneBusy },
            clock: { [unowned self] in self.now },
            openTimeoutSeconds: openTimeout, readyTimeoutSeconds: readyTimeout, meterIntervalSeconds: 0.01,
            firstFrameTimeoutSeconds: firstFrameTimeout, stageLog: stageLog,
            conversationLanguage: { [unowned self] in self.conversationLanguage })
    }

    func releasePermission(_ granted: Bool) {
        let waiter = permissionWaiter
        permissionWaiter = nil
        waiter?.resume(returning: granted)
    }
    var permissionPending: Bool { permissionWaiter != nil }

    var apiClient: APIClient {
        let server = server
        return APIClient(transport: { try await server.transport($0) }, tokenProvider: { HintFoxFixture.bearer })
    }

    static func settle(_ rounds: Int = 12) async {
        for _ in 0..<rounds {
            await Task.yield()
            try? await Task.sleep(nanoseconds: 8_000_000)
        }
    }
}
