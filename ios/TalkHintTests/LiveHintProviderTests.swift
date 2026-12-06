import XCTest
import UIKit
@testable import TalkHint

/// 018 — DeepHint / LiveHint selection, the per-tap start, the additive `/ui`
/// lifecycle and the phone monotonic timing seam. Fixtures only: no network,
/// no microphone, no CallKit/Twilio call is ever started.
final class LiveHintProviderTests: XCTestCase {

    // MARK: - Fixtures

    private final class Recorder: @unchecked Sendable {
        private let lock = NSLock()
        private var stored: [URLRequest] = []
        func add(_ r: URLRequest) { lock.lock(); stored.append(r); lock.unlock() }
        var requests: [URLRequest] { lock.lock(); defer { lock.unlock() }; return stored }
    }

    private func client(_ recorder: Recorder,
                        respond: @escaping (URLRequest) -> (Int, [String: Any])) -> APIClient {
        APIClient(transport: { request in
            recorder.add(request)
            let (status, body) = respond(request)
            let data = try JSONSerialization.data(withJSONObject: body)
            return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "fixture-session" })
    }

    private func body(_ request: URLRequest) -> [String: Any] {
        guard let data = request.httpBody,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
        return obj
    }

    private static let devSettings: [String: Any] = [
        "provider": "deepHint", "providers": ["deepHint", "liveHint"], "environment": "development",
        "contractVersion": 1, "phoneTiming": "requires_ios_018", "seriesLimitUsd": 20,
        "liveHintAvailable": false, "unavailableReason": "LIVEHINT_VALIDATION_FAILED",
    ]

    private final class PushSocket: CallHintSocket {
        var response: URLResponse?
        private var receiver: ((Result<URLSessionWebSocketTask.Message, Error>) -> Void)?
        private(set) var sent: [String] = []
        func resume() {}
        func cancel() {}
        func receive(completionHandler: @escaping (Result<URLSessionWebSocketTask.Message, Error>) -> Void) {
            receiver = completionHandler
        }
        func send(_ message: URLSessionWebSocketTask.Message, completionHandler: @escaping (Error?) -> Void) {
            if case .string(let text) = message { sent.append(text) }
            completionHandler(nil)
        }
        func deliver(_ object: [String: Any]) {
            let data = try! JSONSerialization.data(withJSONObject: object)
            let callback = receiver
            receiver = nil
            callback?(.success(.string(String(data: data, encoding: .utf8)!)))
        }
    }

    private final class EventSink: CallHintStreamDelegate {
        var events: [CallHintEvent] = []
        func callHintStream(_ stream: CallHintStream, didReceive event: CallHintEvent) { events.append(event) }
        func callHintStreamDidConnect(_ stream: CallHintStream) {}
        func callHintStream(_ stream: CallHintStream, didDisconnectWillRetryAttempt attempt: Int, of maxAttempts: Int) {}
        func callHintStreamDidFailTerminally(_ stream: CallHintStream) {}
        func callHintStreamDidRequireSignIn(_ stream: CallHintStream) {}
    }

    private func pumpMainQueue() {
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
    }

    private func view(_ root: UIView, id: String) -> UIView? {
        if root.accessibilityIdentifier == id { return root }
        for sub in root.subviews { if let hit = view(sub, id: id) { return hit } }
        return nil
    }

    private func views(_ root: UIView, id: String) -> [UIView] {
        (root.accessibilityIdentifier == id ? [root] : []) + root.subviews.flatMap { views($0, id: id) }
    }

    private func suggestion(_ en: String, epoch: Int? = nil, provider: String? = nil,
                            callSid: String = "CA-fixture", utterance: Int = 1_000_001) -> [String: Any] {
        var frame: [String: Any] = ["type": "suggestion", "en": en, "translation": "перевод",
                                    "hint_type": "DIRECT", "callSid": callSid, "utteranceId": utterance]
        if let provider { frame["provider"] = provider; frame["model"] = "gpt-live-1.1"; frame["source"] = provider }
        if let epoch { frame["epoch"] = epoch }
        return frame
    }

    // MARK: - Settings contract

    func testSettingsParseDefaultsDeepHintAndUnavailableLiveHintCannotActivate() throws {
        let data = try JSONSerialization.data(withJSONObject: Self.devSettings)
        let settings = try HintProviderSettings.parse(data)
        XCTAssertEqual(settings.provider, .deepHint)
        XCTAssertEqual(settings.providers, [.deepHint, .liveHint])
        XCTAssertTrue(settings.isSupportedContract)
        XCTAssertFalse(settings.canActivateLiveHint, "validation failed → LiveHint must stay inactive")
        XCTAssertEqual(settings.unavailableReason, "LIVEHINT_VALIDATION_FAILED")

        var available = Self.devSettings
        available["liveHintAvailable"] = true
        available["provider"] = "liveHint"
        let ok = try HintProviderSettings.parse(JSONSerialization.data(withJSONObject: available))
        XCTAssertTrue(ok.canActivateLiveHint)
        XCTAssertEqual(ok.effectiveProvider, .liveHint)

        for (key, value) in [("environment", "production" as Any), ("contractVersion", 2 as Any)] {
            var other = available
            other[key] = value
            let parsed = try HintProviderSettings.parse(JSONSerialization.data(withJSONObject: other))
            XCTAssertFalse(parsed.canActivateLiveHint, "unsupported \(key) must fail closed")
            XCTAssertEqual(parsed.effectiveProvider, .deepHint)
        }
        let empty = try HintProviderSettings.parse(Data("{}".utf8))
        XCTAssertEqual(empty.effectiveProvider, .deepHint)
        XCTAssertFalse(empty.canActivateLiveHint)
    }

    func testClientUsesSameBearerAuthAndExactRoutes() async throws {
        let recorder = Recorder()
        let api = client(recorder) { request in
            switch (request.httpMethod ?? "", request.url?.path ?? "") {
            case ("GET", "/api/settings/hint-provider"): return (200, Self.devSettings)
            case ("POST", "/api/settings/hint-provider"): return (200, ["provider": "deepHint"])
            case ("POST", "/api/settings/hint-provider/start"):
                return (200, ["provider": "liveHint", "expiresInSeconds": 60,
                              "environment": "development", "contractVersion": 1])
            default: return (500, [:])
            }
        }
        _ = try await api.hintProviderSettings()
        let stored = try await api.setHintProvider(.deepHint)
        XCTAssertEqual(stored, .deepHint)
        let id = UUID()
        let start = try await api.startHintProvider(.liveHint, clientRequestId: id)
        XCTAssertEqual(start, HintProviderStart(provider: .liveHint, expiresInSeconds: 60, environment: "development"))

        let requests = recorder.requests
        XCTAssertEqual(requests.map { $0.httpMethod ?? "" }, ["GET", "POST", "POST"])
        XCTAssertEqual(requests.map { $0.url?.host }, Array(repeating: AppConfig.baseURL.host, count: 3),
                       "same base URL as every other client request; never redirected to Dev")
        for request in requests {
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-session")
        }
        // 019: the read asks for contract v2; an 018 server still answers v1.
        XCTAssertEqual(requests[0].url?.query, "contractVersion=2")
        XCTAssertNil(requests[1].url?.query)
        XCTAssertNil(requests[2].url?.query)
        XCTAssertEqual(body(requests[1]) as NSDictionary, ["provider": "deepHint"] as NSDictionary)
        XCTAssertEqual(body(requests[2]) as NSDictionary,
                       ["provider": "liveHint", "clientRequestId": id.uuidString.lowercased()] as NSDictionary)
    }

    func testRefusalCodesMapWithoutLeakingServerText() async {
        let cases: [(Int, [String: Any], HintProviderError)] = [
            (401, ["error": "Unauthorized"], .signInRequired),
            (403, ["code": "OWNER_ONLY"], .ownerOnly),
            (404, ["code": "LIVEHINT_DEV_ONLY"], .devOnly),
            (404, ["error": "Not found"], .devOnly),
            (400, ["code": "INVALID_HINT_PROVIDER"], .invalidProvider),
            (503, ["code": "HINT_PROVIDER_STORAGE_UNAVAILABLE"], .storageUnavailable),
            (503, ["code": "LIVEHINT_VALIDATION_FAILED"], .validationFailed),
            (409, ["code": "HINT_PROVIDER_START_PENDING"], .startPending),
        ]
        for (status, payload, expected) in cases {
            let api = client(Recorder()) { _ in (status, payload) }
            do {
                _ = try await api.setHintProvider(.liveHint)
                XCTFail("\(status) must throw")
            } catch {
                XCTAssertEqual(error as? HintProviderError, expected, "\(status) \(payload)")
            }
        }
        let wrongVersion = client(Recorder()) { _ in
            (200, ["provider": "liveHint", "environment": "development", "contractVersion": 2])
        }
        do { _ = try await wrongVersion.startHintProvider(.liveHint, clientRequestId: UUID()); XCTFail() }
        catch { XCTAssertEqual(error as? HintProviderError, .unsupportedContract) }
    }

    // MARK: - Start before the ordinary Hint call

    func testDeepHintProceedsOnOldPathWithoutAnyRequest() async {
        var calls = 0
        let decision = await HintCallLaunch.decide(selected: .deepHint) { _, _ in
            calls += 1
            return HintProviderStart(provider: .liveHint, expiresInSeconds: 60, environment: "development")
        }
        XCTAssertEqual(decision, .proceed(.deepHint))
        XCTAssertEqual(calls, 0)
    }

    func testLiveHintStartSendsFreshUUIDAndRefusalsNeverFallBackOrRetry() async {
        var seen: [UUID] = []
        let ok = await HintCallLaunch.decide(selected: .liveHint) { provider, id in
            XCTAssertEqual(provider, .liveHint)
            seen.append(id)
            return HintProviderStart(provider: .liveHint, expiresInSeconds: 60, environment: "development")
        }
        XCTAssertEqual(ok, .proceed(.liveHint))
        _ = await HintCallLaunch.decide(selected: .liveHint) { _, id in
            seen.append(id)
            return HintProviderStart(provider: .liveHint, expiresInSeconds: 60, environment: "development")
        }
        XCTAssertEqual(seen.count, 2)
        XCTAssertNotEqual(seen[0], seen[1], "each tap gets a new clientRequestId")

        let refusals: [Error] = [HintProviderError.devOnly, HintProviderError.startPending,
                                 HintProviderError.validationFailed, URLError(.timedOut)]
        for refusal in refusals {
            var attempts = 0
            let decision = await HintCallLaunch.decide(selected: .liveHint) { _, _ in
                attempts += 1
                throw refusal
            }
            XCTAssertEqual(attempts, 1, "no automatic retry of the paid start")
            guard case .fallback = decision else { return XCTFail("\(refusal) must fall back, not block the call") }
        }
        // A server answering with a different provider/environment is not a LiveHint start.
        let deep = await HintCallLaunch.decide(selected: .liveHint) { _, _ in
            HintProviderStart(provider: .deepHint, expiresInSeconds: 60, environment: "development")
        }
        XCTAssertEqual(deep, .fallback(.unsupportedContract))
        let prod = await HintCallLaunch.decide(selected: .liveHint) { _, _ in
            HintProviderStart(provider: .liveHint, expiresInSeconds: 60, environment: "production")
        }
        XCTAssertEqual(prod, .fallback(.unsupportedContract))
    }

    // MARK: - /ui formats

    func testLegacyDeepHintAndBothLiveHintFormsDecodeIntoTheSameCard() throws {
        let legacy = #"{"type":"suggestion","en":"Sure, go ahead","translation":"Конечно","utteranceId":7,"callSid":"CA1"}"#
        XCTAssertEqual(CallHintStream.decode(legacy), .suggestion(en: "Sure, go ahead", translation: "Конечно", options: nil))
        let legacyOrigin = try XCTUnwrap(HintFrameOrigin.parse(frame: legacy))
        XCTAssertNil(legacyOrigin.provider)
        XCTAssertNil(legacyOrigin.epoch)

        let direct = #"{"type":"suggestion","en":"What is the total price?","translation":"Какова полная цена?","hint_type":"DIRECT","source":"liveHint","provider":"liveHint","model":"gpt-live-1.1","callSid":"CA1","utteranceId":1000001,"epoch":1}"#
        XCTAssertEqual(CallHintStream.decode(direct),
                       .suggestion(en: "What is the total price?", translation: "Какова полная цена?", options: nil))
        XCTAssertEqual(HintFrameOrigin.parse(frame: direct),
                       HintFrameOrigin(provider: "liveHint", callSid: "CA1", utteranceId: 1_000_001, epoch: 1))

        let choice = #"{"type":"suggestion","hint_type":"CHOICE","provider":"liveHint","callSid":"CA1","utteranceId":1000002,"epoch":2,"options":[{"en":"Yes, please","translation":"Да, пожалуйста"},{"en":"No, thanks","translation":"Нет, спасибо"}]}"#
        guard case .suggestion(let en, _, let options)? = CallHintStream.decode(choice) else { return XCTFail() }
        XCTAssertEqual(en, "Yes, please / No, thanks")
        XCTAssertEqual(options?.map(\.en), ["Yes, please", "No, thanks"])
        XCTAssertEqual(options?.map(\.translation), ["Да, пожалуйста", "Нет, спасибо"])

        let threeWay = choice.replacingOccurrences(of: #"{"en":"No, thanks","translation":"Нет, спасибо"}"#,
            with: #"{"en":"No, thanks","translation":"Нет"},{"en":"Maybe","translation":"Может"}"#)
        XCTAssertNil(CallHintStream.decode(threeWay), "LiveHint fork must have exactly two options")
        // The same three-option CHOICE from DeepHint keeps the legacy behavior.
        let deepThree = threeWay.replacingOccurrences(of: #""provider":"liveHint","#, with: "")
            .replacingOccurrences(of: #""type":"suggestion","#, with: #""type":"suggestion","en":"A / B / C","#)
        guard case .suggestion(_, _, let legacyOptions)? = CallHintStream.decode(deepThree) else { return XCTFail() }
        XCTAssertEqual(legacyOptions?.count, 3)

        let invalidated = #"{"type":"hint_invalidated","provider":"liveHint","callSid":"CA1","utteranceId":1000002,"epoch":2}"#
        XCTAssertEqual(CallHintStream.decode(invalidated),
                       .hintInvalidated(HintFrameOrigin(provider: "liveHint", callSid: "CA1", utteranceId: 1_000_002, epoch: 2)))
        XCTAssertNil(CallHintStream.decode(#"{"type":"hint_invalidated","provider":"liveHint","callSid":"CA1"}"#))
        XCTAssertNil(CallHintStream.decode(#"{"type":"hint_invalidated","callSid":"CA1","epoch":2}"#))
        XCTAssertNil(CallHintStream.decode(#"{"type":"hint_invalidated","provider":"liveHint","callSid":"CA1","epoch":true}"#))

        for code in ["LIVEHINT_UNAVAILABLE", "LIVEHINT_PROTOCOL_ERROR", "LIVEHINT_TRANSPORT_ERROR",
                     "STARTUP_AUDIO_OVERFLOW", "turn_duration_limit", "HINT_PROVIDER_SELECTION_UNAVAILABLE"] {
            let frame = #"{"type":"hint_provider_error","provider":"liveHint","callSid":"CA1","code":"\#(code)"}"#
            XCTAssertEqual(CallHintStream.decode(frame),
                           .hintProviderError(provider: "liveHint", callSid: "CA1", code: code))
        }
        XCTAssertNil(CallHintStream.decode(#"{"type":"hint_provider_error","provider":"liveHint"}"#))
        // Existing ACK / visibility contracts are unchanged for LiveHint frames.
        XCTAssertEqual(CallHintStream.suggestionAckPayload(forFrame: direct)?["type"] as? String, "suggestion_ack")
        XCTAssertEqual(CallHintStream.suggestionAckPayload(forFrame: direct)?["utteranceId"] as? NSNumber, 1_000_001)
    }

    func testEpochGateNeverReturnsAStaleCard() {
        var gate = HintEpochGate()
        func live(_ epoch: Int, sid: String = "CA1") -> HintFrameOrigin {
            HintFrameOrigin(provider: "liveHint", callSid: sid, utteranceId: 1, epoch: epoch)
        }
        let card = CallHintEvent.suggestion(en: "x", translation: nil, options: nil)
        XCTAssertTrue(gate.admit(card, origin: live(1)))
        XCTAssertTrue(gate.admit(.hintInvalidated(live(2)), origin: live(2)))
        XCTAssertFalse(gate.admit(card, origin: live(1)), "late tail of epoch 1 must not reappear")
        XCTAssertFalse(gate.admit(.hintInvalidated(live(2)), origin: live(2)), "duplicate invalidation is inert")
        XCTAssertTrue(gate.admit(card, origin: live(2)))
        XCTAssertFalse(gate.admit(.hintInvalidated(live(1)), origin: live(1)), "older invalidation never hides newer card")
        XCTAssertTrue(gate.admit(card, origin: live(1, sid: "CA2")), "epochs are per call")
        // DeepHint / legacy frames are never filtered.
        XCTAssertTrue(gate.admit(card, origin: nil))
        XCTAssertTrue(gate.admit(card, origin: HintFrameOrigin(provider: "deepHint", callSid: "CA1", utteranceId: 9, epoch: 0)))
    }

    func testStreamDropsStaleEpochBeforeDelegateAckOrVisibility() {
        let socket = PushSocket()
        let stream = CallHintStream(tokenProvider: { "t" }, socketFactory: { _ in socket })
        let sink = EventSink()
        stream.delegate = sink
        stream.connect()
        socket.deliver(suggestion("Card one", epoch: 1, provider: "liveHint"))
        socket.deliver(["type": "hint_invalidated", "provider": "liveHint", "callSid": "CA-fixture",
                        "utteranceId": 1_000_002, "epoch": 2])
        socket.deliver(suggestion("Late tail", epoch: 1, provider: "liveHint"))
        socket.deliver(suggestion("Card two", epoch: 2, provider: "liveHint", utterance: 1_000_002))
        socket.deliver(suggestion("Deep card"))
        pumpMainQueue()
        let shown = sink.events.compactMap { event -> String? in
            if case .suggestion(let en, _, _) = event { return en }
            return nil
        }
        XCTAssertEqual(shown, ["Card one", "Card two", "Deep card"])
        let acks = socket.sent.filter { $0.contains("suggestion_ack") }
        XCTAssertEqual(acks.count, 3, "a dropped stale card is never acked")
        XCTAssertFalse(socket.sent.contains { $0.contains("hint_device_timing") },
                       "no numeric timing without a real guest speech-end hook")
        stream.disconnect()
    }

    // MARK: - Same bottom card

    func testInvalidationHidesOnlyStaleLiveHintCardAndErrorKeepsCallOpen() {
        let socket = PushSocket()
        let stream = CallHintStream(tokenProvider: { "t" }, socketFactory: { _ in socket })
        let vc = InCallViewController(callerName: "Tester", hintStream: stream)
        vc.loadViewIfNeeded()
        vc.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        vc.view.layoutIfNeeded()
        let banner = view(vc.view, id: "card-suggestion")!
        let primary = view(vc.view, id: "text-suggestion") as! UILabel
        let bannerFrameBefore: CGRect

        socket.deliver(suggestion("What is the total price?", epoch: 1, provider: "liveHint"))
        pumpMainQueue()
        vc.view.layoutIfNeeded()
        XCTAssertFalse(banner.isHidden)
        XCTAssertEqual(primary.text, "What is the total price?")
        bannerFrameBefore = banner.frame

        socket.deliver(["type": "hint_invalidated", "provider": "liveHint", "callSid": "CA-fixture",
                        "utteranceId": 1_000_002, "epoch": 2])
        pumpMainQueue()
        XCTAssertTrue(banner.isHidden, "stale LiveHint card leaves the existing slot")

        socket.deliver(suggestion("Late tail", epoch: 1, provider: "liveHint"))
        pumpMainQueue()
        XCTAssertTrue(banner.isHidden, "late lower-epoch card never returns")

        socket.deliver(["type": "suggestion", "hint_type": "CHOICE", "provider": "liveHint", "callSid": "CA-fixture",
                        "utteranceId": 1_000_002, "epoch": 2,
                        "options": [["en": "Yes, please", "translation": "Да"], ["en": "No, thanks", "translation": "Нет"]]])
        pumpMainQueue()
        vc.view.layoutIfNeeded()
        XCTAssertFalse(banner.isHidden)
        let stack = view(vc.view, id: "stack-choice-buttons") as! UIStackView
        XCTAssertEqual(stack.arrangedSubviews.compactMap { ($0 as? UIButton)?.accessibilityValue },
                       ["Yes, please", "No, thanks"])
        XCTAssertEqual(banner.frame.minX, bannerFrameBefore.minX, accuracy: 0.5, "same card position")
        XCTAssertEqual(banner.frame.width, bannerFrameBefore.width, accuracy: 0.5, "same card width")

        // A DeepHint card is never hidden by a LiveHint lifecycle frame.
        socket.deliver(suggestion("Deep card"))
        socket.deliver(["type": "hint_invalidated", "provider": "liveHint", "callSid": "CA-fixture",
                        "utteranceId": 1_000_003, "epoch": 3])
        pumpMainQueue()
        XCTAssertFalse(banner.isHidden)
        XCTAssertEqual(primary.text, "Deep card")

        // Branch error: shown once in the existing error card; no teardown.
        for _ in 0..<2 {
            socket.deliver(["type": "hint_provider_error", "provider": "liveHint", "callSid": "CA-fixture",
                            "code": "LIVEHINT_TRANSPORT_ERROR"])
        }
        socket.deliver(["type": "guest_transcript", "text": "Still talking with you here", "isFinal": true])
        pumpMainQueue()
        XCTAssertEqual(views(vc.view, id: "card-hint-provider-error").count, 1)
        XCTAssertEqual(views(vc.view, id: "card-guest").count, 1, "captions continue after the branch error")
        XCTAssertTrue(stream.isActive, "the /ui stream (and call) stay open")
        XCTAssertFalse(banner.isHidden, "DeepHint is not switched on and the card is not touched by the error")
        stream.disconnect()
    }

    // MARK: - Settings row

    @MainActor
    func testSettingsRowShowsServerConfirmedChoiceAndFailedSaveNeverShowsLiveHint() async throws {
        let previousToken = SessionStore.shared.token
        let previousUserId = SessionStore.shared.userId
        let previousEmail = SessionStore.shared.email
        SessionStore.shared.save(token: "native-fixture", userId: "owner-018-fixture", email: "owner@example.invalid")
        defer {
            SessionStore.shared.confirmedHintProvider = .deepHint
            if let previousToken, let previousUserId, let previousEmail {
                SessionStore.shared.save(token: previousToken, userId: previousUserId, email: previousEmail)
            }
        }
        SessionStore.shared.confirmedHintProvider = .deepHint
        var available = Self.devSettings
        available["liveHintAvailable"] = true
        available["unavailableReason"] = NSNull()
        var postStatus = 503
        let recorder = Recorder()
        let api = client(recorder) { request in
            if request.httpMethod == "GET" { return (200, available) }
            return postStatus == 200 ? (200, ["provider": "liveHint"]) : (503, ["code": "LIVEHINT_VALIDATION_FAILED"])
        }
        let settings = SettingsViewController(api: api)
        settings.loadViewIfNeeded()
        await settings.loadHintProvider()

        func control() -> UISegmentedControl {
            let cell = settings.tableView(settings.tableView, cellForRowAt: IndexPath(row: 1, section: 1))
            XCTAssertEqual(cell.accessibilityIdentifier, "cell-hint-provider")
            return views(cell.contentView, id: "segmented-hint-provider").first as! UISegmentedControl
        }
        XCTAssertEqual(control().titleForSegment(at: 0), "DeepHint")
        XCTAssertEqual(control().titleForSegment(at: 1), "RealHint", "019 display name; wire id stays liveHint")
        XCTAssertEqual(control().selectedSegmentIndex, 0, "DeepHint by default")
        XCTAssertTrue(control().isEnabledForSegment(at: 1))

        await settings.applyHintProvider(.liveHint)
        XCTAssertEqual(SessionStore.shared.confirmedHintProvider, .deepHint)
        XCTAssertEqual(control().selectedSegmentIndex, 0, "a refused save never shows LiveHint")

        postStatus = 200
        await settings.applyHintProvider(.liveHint)
        XCTAssertEqual(SessionStore.shared.confirmedHintProvider, .liveHint)
        XCTAssertEqual(control().selectedSegmentIndex, 1)
        XCTAssertEqual(recorder.requests.filter { $0.httpMethod == "POST" }.count, 2)

        // Another user / another backend never inherits the selection.
        SessionStore.shared.save(token: "native-fixture", userId: "other-018-fixture", email: "o@example.invalid")
        XCTAssertEqual(SessionStore.shared.confirmedHintProvider, .deepHint)
        SessionStore.shared.save(token: "native-fixture", userId: "owner-018-fixture", email: "owner@example.invalid")

        // Production/old server: 404 → LiveHint disabled and the cache is cleared.
        let prod = SettingsViewController(api: client(Recorder()) { _ in (404, ["code": "LIVEHINT_DEV_ONLY"]) })
        prod.loadViewIfNeeded()
        await prod.loadHintProvider()
        XCTAssertEqual(SessionStore.shared.confirmedHintProvider, .deepHint)
        let prodCell = prod.tableView(prod.tableView, cellForRowAt: IndexPath(row: 1, section: 1))
        let prodControl = views(prodCell.contentView, id: "segmented-hint-provider").first as! UISegmentedControl
        XCTAssertEqual(prodControl.selectedSegmentIndex, 0)
        XCTAssertFalse(prodControl.isEnabledForSegment(at: 1))
        XCTAssertEqual(prod.hintProviderNote, NSLocalizedString("settings.hint_provider.dev_only", comment: ""))

        // Current Dev state: validation failed → row visible, LiveHint not selectable.
        let dev = SettingsViewController(api: client(Recorder()) { _ in (200, Self.devSettings) })
        dev.loadViewIfNeeded()
        await dev.loadHintProvider()
        let devCell = dev.tableView(dev.tableView, cellForRowAt: IndexPath(row: 1, section: 1))
        let devControl = views(devCell.contentView, id: "segmented-hint-provider").first as! UISegmentedControl
        XCTAssertFalse(devControl.isEnabledForSegment(at: 1))
        XCTAssertEqual(dev.hintProviderNote, NSLocalizedString("settings.hint_provider.unavailable", comment: ""))
    }

    func testFiveLocalizationsContainTheNewKeys() throws {
        let keys = ["settings.hint_provider.title", "settings.hint_provider.unavailable",
                    "settings.hint_provider.dev_only", "settings.hint_provider.save_failed",
                    "home.livehint.start_failed.title", "home.livehint.pending", "incall.livehint.error"]
        for language in ["en", "ru", "uk", "es", "kk"] {
            let path = try XCTUnwrap(Bundle.main.path(forResource: "Localizable", ofType: "strings",
                                                      inDirectory: nil, forLocalization: language))
            let table = try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String])
            for key in keys { XCTAssertNotNil(table[key], "\(language) misses \(key)") }
            XCTAssertTrue(table["incall.livehint.error"]?.contains("%@") == true)
        }
    }

    // MARK: - Monotonic phone timing

    func testMonotonicTimingPayloadNeedsARealGuestSpeechEnd() {
        var now: UInt64 = 100_000_000_000
        let clock = HintMonotonicClock(clockId: "clock-fixture", nowNanos: { now })
        XCTAssertEqual(clock.nowMs(), 100_000)
        now += 900_000_000
        XCTAssertEqual(clock.nowMs(), 100_900)

        // Production source: guest speech end is unknown → never any numeric payload.
        var production = HintDeviceTimingRecorder(clock: clock)
        XCTAssertNil(production.cardDisplayed(callSid: "CA1", provider: .deepHint, utteranceId: 7,
                                              cardVisibleMonoMs: 100_900))

        struct Fixed: GuestSpeechEndSource {
            let value: Int64?
            func speechEndMonoMs(callSid: String, provider: HintProvider, utteranceId: Int) -> Int64? { value }
        }
        var recorder = HintDeviceTimingRecorder(clock: clock, source: Fixed(value: 100_000))
        let payload = recorder.cardDisplayed(callSid: "CA1", provider: .liveHint, utteranceId: 1_000_001,
                                             cardVisibleMonoMs: 100_900)
        XCTAssertEqual(payload as NSDictionary?, [
            "type": "hint_device_timing", "callSid": "CA1", "provider": "liveHint", "utteranceId": 1_000_001,
            "speechEndMonoMs": 100_000, "cardVisibleMonoMs": 100_900, "clockId": "clock-fixture",
        ] as NSDictionary)
        XCTAssertNil(recorder.cardDisplayed(callSid: "CA1", provider: .liveHint, utteranceId: 1_000_001,
                                            cardVisibleMonoMs: 100_950), "first display only")
        XCTAssertNil(recorder.cardDisplayed(callSid: "CA1", provider: .liveHint, utteranceId: 2,
                                            cardVisibleMonoMs: 99_999), "negative latency is unknown")
        XCTAssertNil(recorder.cardDisplayed(callSid: "CA1", provider: .liveHint, utteranceId: 3,
                                            cardVisibleMonoMs: 160_001), "over 60 s is unknown")
        for id in 10..<(10 + HintDeviceTimingRecorder.maxCardsPerCall - 1) {
            XCTAssertNotNil(recorder.cardDisplayed(callSid: "CA1", provider: .deepHint, utteranceId: id,
                                                   cardVisibleMonoMs: 100_100))
        }
        XCTAssertNil(recorder.cardDisplayed(callSid: "CA1", provider: .deepHint, utteranceId: 999,
                                            cardVisibleMonoMs: 100_100), "at most 200 cards per call")
        XCTAssertNotNil(recorder.cardDisplayed(callSid: "CA2", provider: .deepHint, utteranceId: 999,
                                               cardVisibleMonoMs: 100_100))
    }
}
