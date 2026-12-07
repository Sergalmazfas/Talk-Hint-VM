import CoreLocation
import XCTest
import UIKit
@testable import TalkHint

/// 026: the running HintFox session receives the fresh foreground PhoneContext —
/// fixtures only (no CoreLocation prompt, no network, no Live).
@MainActor
final class FakeHintFoxLocationSource: ChatHintFoxLocationSource {
    var isAuthorized: Bool
    var onAuthorizationChange: (() -> Void)?
    var fix: ChatPhoneLocationFix?
    var holdFix = false
    private(set) var fixCalls = 0
    private(set) var stopped = false
    private var waiter: CheckedContinuation<ChatPhoneLocationFix?, Never>?

    init(authorized: Bool, fix: ChatPhoneLocationFix? = nil) {
        isAuthorized = authorized
        self.fix = fix
    }

    func currentFix() async -> ChatPhoneLocationFix? {
        fixCalls += 1
        if holdFix { return await withCheckedContinuation { waiter = $0 } }
        return fix
    }
    var fixPending: Bool { waiter != nil }
    func releaseFix() { let w = waiter; waiter = nil; w?.resume(returning: fix) }
    func stop() { stopped = true; onAuthorizationChange = nil; releaseFix() }
    func change(authorized: Bool) { isAuthorized = authorized; onAuthorizationChange?() }
}

@MainActor
final class ChatHintFoxContextFeedTests: XCTestCase {
    private static let other = "9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f"
    private var voices: [ChatHintFoxInlineVoice] = []

    override func tearDown() async throws {
        voices.forEach { $0.stop(reason: "user") }
        voices = []
        await HintFoxHarness.settle(3)
        XCTAssertNil(ChatAudioOwnership.shared.owner, "a fixture leaked an audio lease")
        try await super.tearDown()
    }

    // MARK: Helpers

    static func fix(age: TimeInterval, accuracy: Double = 25, now: Date = Date()) -> ChatPhoneLocationFix {
        ChatPhoneLocationFix(CLLocation(coordinate: .init(latitude: 37.2153, longitude: -93.2982),
            altitude: 400, horizontalAccuracy: accuracy, verticalAccuracy: 10,
            timestamp: now.addingTimeInterval(-age)))
    }

    private static func contextKey(_ session: String = HintFoxFixture.session) -> String {
        "POST /api/chat-v1/hintfox/sessions/\(session)/context"
    }

    private func makeVoice(_ harness: HintFoxHarness, source: FakeHintFoxLocationSource,
                       interval: Double = 60) -> ChatHintFoxInlineVoice {
        var deps = harness.deps
        deps.phoneContextSource = { source }
        deps.phoneContextIntervalSeconds = interval
        let voice = ChatHintFoxInlineVoice(deps: deps)
        voices.append(voice)
        return voice
    }

    private func bodies(_ harness: HintFoxHarness, _ session: String = HintFoxFixture.session) throws -> [[String: Any]] {
        try harness.server.requests.filter { "\($0.httpMethod ?? "") \($0.url!.path)" == Self.contextKey(session) }
            .map { try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap($0.httpBody)) as? [String: Any]) }
    }

    private func accept(_ harness: HintFoxHarness, _ session: String = HintFoxFixture.session) {
        harness.server.respond(Self.contextKey(session), 200, ["received": true])
    }

    private func startToReady(_ harness: HintFoxHarness, _ voice: ChatHintFoxInlineVoice) async throws -> FakeHintFoxSocket {
        voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
        await HintFoxHarness.settle()
        let socket = try XCTUnwrap(harness.sockets.last, "\(harness.server.keys)")
        socket.open()
        socket.server(HintFoxFixture.ready())
        await HintFoxHarness.settle(3)
        XCTAssertNotNil(harness.audios.last, "voice reached ready")
        return socket
    }

    private func waitUntil(_ seconds: Double = 5, _ condition: () -> Bool) async {
        let end = Date().addingTimeInterval(seconds)
        while !condition(), Date() < end { try? await Task.sleep(nanoseconds: 10_000_000) }
    }

    // MARK: Tests

    func testGrantedFreshFixIsPostedAsBarePhoneContextOfThisSession() async throws {
        let harness = HintFoxHarness()
        accept(harness)
        let source = FakeHintFoxLocationSource(authorized: true, fix: Self.fix(age: 10))
        let voice = makeVoice(harness, source: source)
        _ = try await startToReady(harness, voice)
        await waitUntil { (try? self.bodies(harness).count) == 1 }

        let keys = harness.server.keys
        let prepare = try XCTUnwrap(keys.firstIndex(of: HintFoxFixtureServer.prepareKey))
        let context = try XCTUnwrap(keys.firstIndex(of: Self.contextKey()), "\(keys)")
        XCTAssertLessThan(prepare, context, "the context follows the sessionId from prepare")
        let request = try XCTUnwrap(harness.server.requests.first {
            $0.url?.path == "/api/chat-v1/hintfox/sessions/\(HintFoxFixture.session)/context" })
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer \(HintFoxFixture.bearer)")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")

        let body = try XCTUnwrap(try bodies(harness).first)
        // The body IS the PhoneContext: no wrapper object.
        XCTAssertEqual(Set(body.keys), ["localTime", "timeZone", "location"])
        XCTAssertEqual(body["timeZone"] as? String, TimeZone.current.identifier)
        let localTime = try XCTUnwrap(body["localTime"] as? String)
        XCTAssertNotNil(ISO8601DateFormatter().date(from: localTime))
        XCTAssertTrue(localTime.hasSuffix("Z") || localTime.range(of: #"[+-]\d\d:\d\d$"#, options: .regularExpression) != nil)
        let location = try XCTUnwrap(body["location"] as? [String: Any])
        XCTAssertEqual(Set(location.keys), ["latitude", "longitude", "accuracyMeters", "capturedAt"])
        XCTAssertEqual(location["latitude"] as? Double ?? 0, 37.2153, accuracy: 0.000001)
        XCTAssertEqual(location["longitude"] as? Double ?? 0, -93.2982, accuracy: 0.000001)
        XCTAssertEqual(location["accuracyMeters"] as? Double, 25)
        XCTAssertNotNil(ISO8601DateFormatter().date(from: try XCTUnwrap(location["capturedAt"] as? String)))

        let feed = try XCTUnwrap(voice.session?.contextFeed)
        XCTAssertEqual(feed.sessionId, HintFoxFixture.session)
        XCTAssertEqual(feed.acceptedCount, 1, "200 {received:true} = accepted, nothing more")
        XCTAssertNil(feed.lastErrorCode)
        XCTAssertTrue(voice.isRunning)

        // Explicit IANA zone → explicit numeric offset in localTime/capturedAt.
        let now = Date(timeIntervalSince1970: 1_796_640_000) // 2026-12-07 UTC
        let chicago = ChatHintFoxContextFeed.context(fix: Self.fix(age: 30, now: now), now: now,
                                                    timeZone: try XCTUnwrap(TimeZone(identifier: "America/Chicago")))
        XCTAssertTrue(chicago.localTime.hasSuffix("-06:00"), chicago.localTime)
        XCTAssertEqual(chicago.timeZone, "America/Chicago")
        XCTAssertTrue(chicago.location?.capturedAt.hasSuffix("-06:00") == true)
    }

    func testDeniedOrRevokedPermissionSendsOnlyTimeAndTimeZone() async throws {
        // Denied / not determined from the start: no fix is read, no location key, no prompt.
        let harness = HintFoxHarness()
        accept(harness)
        let denied = FakeHintFoxLocationSource(authorized: false, fix: Self.fix(age: 5))
        let voice = makeVoice(harness, source: denied)
        _ = try await startToReady(harness, voice)
        await waitUntil { (try? self.bodies(harness).count) == 1 }
        XCTAssertEqual(denied.fixCalls, 0)
        let body = try XCTUnwrap(try bodies(harness).first)
        XCTAssertEqual(Set(body.keys), ["localTime", "timeZone"], "server clears the previous position")
        XCTAssertTrue(voice.isRunning, "voice works without location permission")
        voice.stop(reason: "user")
        await HintFoxHarness.settle(3)

        // Granted, then revoked in Settings while the voice runs: the next context drops location.
        let second = HintFoxHarness()
        accept(second)
        let source = FakeHintFoxLocationSource(authorized: true, fix: Self.fix(age: 5))
        let running = makeVoice(second, source: source)
        _ = try await startToReady(second, running)
        await waitUntil { (try? self.bodies(second).count) == 1 }
        XCTAssertNotNil(try bodies(second).first?["location"])
        source.change(authorized: false)
        await waitUntil { (try? self.bodies(second).count) == 2 }
        let revoked = try XCTUnwrap(try bodies(second).last)
        XCTAssertNil(revoked["location"])
        XCTAssertEqual(Set(revoked.keys), ["localTime", "timeZone"])
        // Unchanged authorization (e.g. the initial CoreLocation callback) does not post again.
        source.onAuthorizationChange?()
        await HintFoxHarness.settle(3)
        XCTAssertEqual(try bodies(second).count, 2)
        XCTAssertTrue(running.isRunning)
    }

    func testStaleOrInvalidFixIsNeverSent() async throws {
        let now = Date()
        let zone = TimeZone.current
        XCTAssertNotNil(ChatHintFoxContextFeed.context(fix: Self.fix(age: 119, now: now), now: now, timeZone: zone).location)
        XCTAssertNotNil(ChatHintFoxContextFeed.context(fix: Self.fix(age: 120, now: now), now: now, timeZone: zone).location)
        XCTAssertNil(ChatHintFoxContextFeed.context(fix: Self.fix(age: 121, now: now), now: now, timeZone: zone).location)
        XCTAssertNil(ChatHintFoxContextFeed.context(fix: Self.fix(age: 3600, now: now), now: now, timeZone: zone).location)
        XCTAssertNil(ChatHintFoxContextFeed.context(fix: Self.fix(age: 5, accuracy: -1, now: now), now: now, timeZone: zone).location,
                     "negative accuracy = no valid fix")
        XCTAssertNil(ChatHintFoxContextFeed.context(fix: nil, now: now, timeZone: zone).location)

        let harness = HintFoxHarness()
        accept(harness)
        let source = FakeHintFoxLocationSource(authorized: true, fix: Self.fix(age: 600))
        let voice = makeVoice(harness, source: source)
        _ = try await startToReady(harness, voice)
        await waitUntil { (try? self.bodies(harness).count) == 1 }
        let body = try XCTUnwrap(try bodies(harness).first)
        XCTAssertNil(body["location"], "a 10-minute-old fix is not the current position")
        XCTAssertEqual(Set(body.keys), ["localTime", "timeZone"])
    }

    func testGpsAndContextErrorsNeverBlockOrStopTheVoice() async throws {
        // GPS never answers and the POST hangs: prepare, WS and the microphone still start.
        let slow = HintFoxHarness()
        accept(slow)
        slow.server.hold(Self.contextKey())
        let waiting = FakeHintFoxLocationSource(authorized: true, fix: Self.fix(age: 1))
        waiting.holdFix = true
        let first = makeVoice(slow, source: waiting)
        let socket = try await startToReady(slow, first)
        XCTAssertTrue(waiting.fixPending, "GPS is still pending")
        XCTAssertTrue(socket.connected)
        XCTAssertNotNil(slow.audios.last)
        waiting.releaseFix()
        await waitUntil { slow.server.isWaiting(Self.contextKey()) }
        XCTAssertTrue(first.isRunning, "a pending POST does not hold the voice")
        slow.server.release(Self.contextKey())
        first.stop(reason: "user")
        await HintFoxHarness.settle(3)

        let failures: [(String, (HintFoxHarness) -> Void)] = [
            ("HTTP_403", { $0.server.respond(Self.contextKey(), 403, ["detail": "x"]) }),
            ("NOT_FOUND", { $0.server.respond(Self.contextKey(), 404, ["error": "NOT_FOUND"]) }),
            ("SESSION_NOT_ACTIVE", { $0.server.respond(Self.contextKey(), 409, ["error": "SESSION_NOT_ACTIVE"]) }),
            ("CONTEXT_NOT_RECEIVED", { $0.server.respond(Self.contextKey(), 200, ["received": false]) }),
            ("URL_\(URLError.Code.notConnectedToInternet.rawValue)",
             { $0.server.fail(Self.contextKey(), URLError(.notConnectedToInternet)) }),
        ]
        for (code, configure) in failures {
            let harness = HintFoxHarness()
            configure(harness)
            let source = FakeHintFoxLocationSource(authorized: true, fix: Self.fix(age: 3))
            let voice = makeVoice(harness, source: source)
            var ended: [ChatHintFoxError?] = []
            voice.onEnded = { ended.append($0) }
            let socket = try await startToReady(harness, voice)
            let feed = try XCTUnwrap(voice.session?.contextFeed)
            await waitUntil { feed.lastErrorCode != nil }
            XCTAssertEqual(feed.lastErrorCode, code)
            await HintFoxHarness.settle(3)
            XCTAssertTrue(voice.isRunning, code)
            XCTAssertTrue(ended.isEmpty, code)
            XCTAssertFalse(socket.closed, code)
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 0, code)
            XCTAssertEqual(harness.server.count(Self.contextKey()), 1, "\(code): no retry storm")
            voice.stop(reason: "user")
            await HintFoxHarness.settle(3)
        }
    }

    func testAnotherSessionIdIsNeverSubstituted() async throws {
        let harness = HintFoxHarness()
        accept(harness)
        accept(harness, Self.other)
        let source = FakeHintFoxLocationSource(authorized: true, fix: Self.fix(age: 2))
        let voice = makeVoice(harness, source: source, interval: 0.1)
        _ = try await startToReady(harness, voice)
        await waitUntil { (try? self.bodies(harness).count) ?? 0 >= 1 }
        let oldFeed = try XCTUnwrap(voice.session?.contextFeed)
        voice.stop(reason: "user")
        await HintFoxHarness.settle(3)
        let oldCount = try bodies(harness).count

        // The next tap prepares a different session: only its id is used from now on.
        harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.prepared(session: Self.other))
        voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
        await HintFoxHarness.settle()
        let newFeed = try XCTUnwrap(voice.session?.contextFeed)
        XCTAssertFalse(oldFeed === newFeed)
        XCTAssertEqual(newFeed.sessionId, Self.other)
        oldFeed.refreshNow()
        await waitUntil { (try? self.bodies(harness, Self.other).count) ?? 0 >= 1 }
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(try bodies(harness).count, oldCount, "the ended session gets nothing more")
        XCTAssertGreaterThanOrEqual(try bodies(harness, Self.other).count, 1)
        let contextPaths = harness.server.keys.filter { $0.hasSuffix("/context") }
        XCTAssertTrue(contextPaths.allSatisfy { $0 == Self.contextKey() || $0 == Self.contextKey(Self.other) })
    }

    func testRefreshCadenceExplicitUpdateAndStopOrBackgroundCancelTheTimer() async throws {
        // App cadence (60 s): one send at start, nothing more within the minute.
        let harness = HintFoxHarness()
        accept(harness)
        let source = FakeHintFoxLocationSource(authorized: true, fix: Self.fix(age: 1))
        let voice = makeVoice(harness, source: source)
        _ = try await startToReady(harness, voice)
        await waitUntil { (try? self.bodies(harness).count) == 1 }
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertEqual(try bodies(harness).count, 1, "never more often than the interval")
        // Explicit owner location update: one send now.
        voice.refreshPhoneContext()
        await waitUntil { (try? self.bodies(harness).count) == 2 }
        XCTAssertEqual(try bodies(harness).count, 2)

        // Owner stop: the timer and the location source stop with the voice.
        let feed = try XCTUnwrap(voice.session?.contextFeed)
        XCTAssertTrue(feed.isScheduled)
        voice.stop(reason: "user")
        XCTAssertTrue(feed.stopped)
        XCTAssertFalse(feed.isScheduled)
        XCTAssertTrue(source.stopped)
        feed.refreshNow()
        voice.refreshPhoneContext()
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(try bodies(harness).count, 2)

        // Short test cadence: the periodic timer runs while active and ends on background.
        let fast = HintFoxHarness()
        accept(fast)
        let fastSource = FakeHintFoxLocationSource(authorized: true, fix: Self.fix(age: 1))
        let periodic = makeVoice(fast, source: fastSource, interval: 0.1)
        _ = try await startToReady(fast, periodic)
        await waitUntil { (try? self.bodies(fast).count) ?? 0 >= 3 }
        XCTAssertGreaterThanOrEqual(try bodies(fast).count, 3)
        let fastFeed = try XCTUnwrap(periodic.session?.contextFeed)
        NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        await waitUntil { !periodic.isRunning }
        XCTAssertFalse(periodic.isRunning)
        XCTAssertTrue(fastFeed.stopped)
        XCTAssertTrue(fastSource.stopped)
        await HintFoxHarness.settle(3)
        let afterBackground = try bodies(fast).count
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertEqual(try bodies(fast).count, afterBackground, "no updates in the background")
    }

    func testLiveWiringNeverPromptsOrTracksAndLogsNoCoordinates() throws {
        let deps = ChatHintFoxDependencies.live(api: HintFoxHarness().apiClient)
        XCTAssertNotNil(deps.phoneContextSource)
        XCTAssertEqual(deps.phoneContextIntervalSeconds, 60)
        XCTAssertNil(HintFoxHarness().deps.phoneContextSource, "fixtures stay offline unless a test opts in")
        let source = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatHintFoxContextFeed.swift"), encoding: .utf8)
        for forbidden in ["requestWhenInUseAuthorization", "requestAlwaysAuthorization", "startUpdatingLocation",
                          "allowsBackgroundLocationUpdates", "startMonitoringSignificantLocationChanges",
                          "print(", "NSLog(", "UserDefaults", "SessionStore", "profile"] {
            XCTAssertFalse(source.contains(forbidden), "context feed must not use \(forbidden)")
        }
        let logLines = source.components(separatedBy: "\n").filter { $0.contains("logger.") }
        XCTAssertEqual(logLines.count, 1)
        for line in logLines {
            for secret in ["latitude", "longitude", "location", "bearer", "token", "body", "context)"] {
                XCTAssertFalse(line.lowercased().contains(secret), "log line must not carry \(secret)")
            }
        }
        let session = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatHintFoxSession.swift"), encoding: .utf8)
        XCTAssertTrue(session.contains("startContextFeed(sessionId: prepared.sessionId)"))
        XCTAssertTrue(session.contains("contextFeed?.stop()"))
    }

    private func sourcePath(_ relative: String) -> String {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent(relative).path
    }
}
