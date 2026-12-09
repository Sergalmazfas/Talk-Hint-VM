import XCTest
import UIKit
@testable import TalkHint

/// 019 — DeepHint / RealHint through one shared server pipeline (contract v2):
/// settings, the per-call `/start`, the updatable card (hintId + revisions),
/// retained invalidation and the honest phone-clock render timing.
/// Fixtures only: no network, no microphone, no CallKit/Twilio call.
final class SharedHintPipelineTests: XCTestCase {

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

    static let devV2: [String: Any] = [
        "contractVersion": 2, "environment": "development", "ownerPilot": false, "provider": "deepHint",
        "providers": ["deepHint", "liveHint"], "sharedHintAvailable": true, "liveHintAvailable": true,
        "requiresHintRevisions": true, "labels": ["deepHint": "DeepHint", "liveHint": "RealHint"],
        "budgetScope": "hint-eager-dev-15",
    ]

    private func settings(_ overrides: [String: Any] = [:]) throws -> HintProviderSettings {
        var raw = Self.devV2
        for (key, value) in overrides { raw[key] = value }
        return try HintProviderSettings.parse(JSONSerialization.data(withJSONObject: raw))
    }

    private static func startOK(_ provider: HintProvider, env: String = "development",
                                pilot: Bool = false) -> HintProviderStart {
        var start = HintProviderStart(provider: provider, expiresInSeconds: 60, environment: env)
        start.contractVersion = 2
        start.ownerPilot = pilot
        return start
    }

    final class PushSocket: CallHintSocket {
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
        func sentTypes(_ type: String) -> [[String: Any]] {
            sent.compactMap { text in
                guard let obj = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
                      obj["type"] as? String == type else { return nil }
                return obj
            }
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

    private func pumpMainQueue(_ seconds: TimeInterval = 0.05) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    private func views(_ root: UIView, id: String) -> [UIView] {
        (root.accessibilityIdentifier == id ? [root] : []) + root.subviews.flatMap { views($0, id: id) }
    }

    private func view(_ root: UIView, id: String) -> UIView? { views(root, id: id).first }

    static let sid = "CA0123456789abcdef0123456789abcdef"
    static let hintA = "6f1c1d2e-0000-4000-8000-00000000000a"
    static let hintB = "6f1c1d2e-0000-4000-8000-00000000000b"

    private func frame(_ en: String, ru: String = "", hintId: String = hintA, revision: Int = 1,
                       epoch: Int = 2, phase: String = "streaming", englishComplete: Bool = false,
                       provider: String = "deepHint", callSid: String = sid,
                       utterance: Int = 2_000_001) -> [String: Any] {
        ["type": "suggestion", "provider": provider,
         "model": provider == "liveHint" ? "gpt-realtime-2.1" : "gpt-5.6-terra",
         "callSid": callSid, "utteranceId": utterance, "epoch": epoch, "hintId": hintId,
         "hintRevision": revision, "hintPhase": phase, "contractVersion": 2,
         "englishComplete": englishComplete, "sourceTurnIndex": 0,
         "en": en, "translation": ru, "hintType": "SAY"]
    }

    private func choice(_ a: (String, String), _ b: (String, String), revision: Int, phase: String,
                        hintId: String = hintA) -> [String: Any] {
        var f = frame("\(a.0) / \(b.0)", hintId: hintId, revision: revision, phase: phase,
                      englishComplete: phase == "final")
        f["hintType"] = "CHOICE"
        f["options"] = [["label": "A", "en": a.0, "translation": a.1],
                        ["label": "B", "en": b.0, "translation": b.1]]
        return f
    }

    private func invalidated(epoch: Int, provider: String = "deepHint") -> [String: Any] {
        ["type": "hint_invalidated", "provider": provider, "callSid": Self.sid, "epoch": epoch,
         "utteranceId": 2_000_002, "retainUntilReplacement": true, "contractVersion": 2]
    }

    private func origin(_ f: [String: Any]) -> HintFrameOrigin {
        HintFrameOrigin.parse(f)
    }

    // MARK: - Settings contract / production owner pilot

    func testV2SettingsContractDeepHintDefaultAndProductionOwnerPilot() throws {
        let dev = try settings()
        XCTAssertTrue(dev.isSharedContract)
        XCTAssertEqual(dev.provider, .deepHint, "DeepHint by default")
        XCTAssertEqual(dev.launchPlan, HintLaunchPlan(provider: .deepHint, contractVersion: 2),
                       "shared DeepHint also needs /start")
        XCTAssertTrue(dev.canActivateLiveHint)
        XCTAssertEqual(HintProvider.liveHint.displayName, "RealHint")
        XCTAssertEqual(HintProvider.liveHint.rawValue, "liveHint", "wire id kept for 018")
        XCTAssertEqual(HintProvider.deepHint.displayName, "DeepHint")

        let real = try settings(["provider": "liveHint"])
        XCTAssertEqual(real.launchPlan, HintLaunchPlan(provider: .liveHint, contractVersion: 2))

        // Production only with ownerPilot=true and v2.
        let pilot = try settings(["environment": "production", "ownerPilot": true, "budgetScope": "voiceMonthly"])
        XCTAssertTrue(pilot.isSharedContract)
        XCTAssertEqual(pilot.launchPlan.contractVersion, 2)
        let noPilot = try settings(["environment": "production", "ownerPilot": false, "budgetScope": "voiceMonthly",
                                    "provider": "liveHint"])
        XCTAssertFalse(noPilot.isSharedContract)
        XCTAssertFalse(noPilot.canActivateLiveHint)
        XCTAssertEqual(noPilot.launchPlan, .legacyDeepHint, "no automatic paid trial on an unsupported server")
        let stringPilot = try settings(["environment": "production", "ownerPilot": "true",
                                        "budgetScope": "voiceMonthly"])
        XCTAssertFalse(stringPilot.isSharedContract, "ownerPilot must be a real boolean")

        // Unknown provider / version / environment / missing revisions → legacy DeepHint.
        for override in [["provider": "hintFox"], ["contractVersion": 3], ["environment": "staging"],
                         ["requiresHintRevisions": false], ["budgetScope": "other"],
                         ["providers": ["deepHint"]]] as [[String: Any]] {
            let parsed = try settings(override)
            XCTAssertFalse(parsed.isSharedContract, "\(override)")
            XCTAssertEqual(parsed.launchPlan, .legacyDeepHint, "\(override)")
        }
        // Shared pipeline not offered for DeepHint → legacy DeepHint path.
        XCTAssertEqual(try settings(["sharedHintAvailable": false]).launchPlan, .legacyDeepHint)
        // A selected RealHint that is temporarily unavailable is NOT swapped silently:
        // the tap still goes to /start and the server refusal is shown.
        let blocked = try settings(["provider": "liveHint", "liveHintAvailable": false])
        XCTAssertEqual(blocked.launchPlan, HintLaunchPlan(provider: .liveHint, contractVersion: 2))
        XCTAssertFalse(blocked.canActivateLiveHint)
    }

    func testV2RoutesCarryContractAndExactBodies() async throws {
        let recorder = Recorder()
        let api = client(recorder) { request in
            switch (request.httpMethod ?? "", request.url?.path ?? "") {
            case ("GET", "/api/settings/hint-provider"): return (200, Self.devV2)
            case ("POST", "/api/settings/hint-provider"): return (200, ["provider": "liveHint"])
            case ("POST", "/api/settings/hint-provider/start"):
                return (200, ["provider": "deepHint", "contractVersion": 2, "environment": "development",
                              "ownerPilot": false, "expiresInSeconds": 60])
            default: return (500, [:])
            }
        }
        let parsed = try await api.hintProviderSettings()
        XCTAssertTrue(parsed.isSharedContract)
        _ = try await api.setHintProvider(.liveHint, contractVersion: 2)
        let id = UUID()
        let start = try await api.startHintProvider(.deepHint, clientRequestId: id, contractVersion: 2)
        XCTAssertEqual(start, Self.startOK(.deepHint))

        let requests = recorder.requests
        XCTAssertEqual(requests.count, 3)
        XCTAssertEqual(requests[0].url?.query, "contractVersion=2")
        XCTAssertEqual(requests.map { $0.url?.host }, Array(repeating: AppConfig.baseURL.host, count: 3))
        for request in requests {
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-session")
        }
        XCTAssertEqual(body(requests[1]) as NSDictionary,
                       ["provider": "liveHint", "contractVersion": 2] as NSDictionary)
        XCTAssertEqual(body(requests[2]) as NSDictionary,
                       ["provider": "deepHint", "clientRequestId": id.uuidString.lowercased(),
                        "contractVersion": 2, "supportsHintRevisions": true] as NSDictionary)

        // A v2 start answered without contractVersion 2 is not accepted.
        let old = client(Recorder()) { _ in (200, ["provider": "deepHint", "environment": "development"]) }
        do { _ = try await old.startHintProvider(.deepHint, clientRequestId: UUID(), contractVersion: 2); XCTFail() }
        catch { XCTAssertEqual(error as? HintProviderError, .unsupportedContract) }
    }

    // MARK: - One /start per call; a refusal falls back and never blocks the call (020/021)

    func testEveryHintCallStartsOnceAndFallsBackWithoutBlockingOnRefusal() async {
        // Legacy DeepHint: old path, no request.
        var legacyCalls = 0
        let legacy = await HintCallLaunch.decide(plan: .legacyDeepHint) { _, _, _ in
            legacyCalls += 1; return Self.startOK(.deepHint)
        }
        XCTAssertEqual(legacy, .proceed(.deepHint))
        XCTAssertEqual(legacyCalls, 0)

        // Shared DeepHint and RealHint: exactly one start each, fresh UUID, v2.
        var seen: [(HintProvider, UUID, Int?)] = []
        for provider in HintProvider.allCases {
            let plan = HintLaunchPlan(provider: provider, contractVersion: 2)
            let decision = await HintCallLaunch.decide(plan: plan) { p, id, v in
                seen.append((p, id, v)); return Self.startOK(p)
            }
            XCTAssertEqual(decision, .proceed(provider))
        }
        // 033: KatHint is the third engine of the same v2 start.
        XCTAssertEqual(seen.map(\.0), [.deepHint, .liveHint, .katHint])
        XCTAssertEqual(seen.map(\.2), [2, 2, 2])
        XCTAssertEqual(Set(seen.map(\.1)).count, seen.count, "fresh UUID per tap")

        let refusals: [Error] = [
            HintProviderError.from(status: 401, code: ""), HintProviderError.from(status: 403, code: "OWNER_ONLY"),
            HintProviderError.from(status: 404, code: "LIVEHINT_DEV_ONLY"),
            HintProviderError.from(status: 404, code: "HINT_CONTRACT_REQUIRED"),
            HintProviderError.from(status: 400, code: "INVALID_HINT_PROVIDER"),
            HintProviderError.from(status: 409, code: "HINT_PROVIDER_START_PENDING"),
            HintProviderError.from(status: 503, code: "HINT_EAGER_DISABLED"),
            HintProviderError.from(status: 503, code: "HINT_TEST_BUDGET_BLOCKED"),
            HintProviderError.from(status: 503, code: "HINT_PROVIDER_STORAGE_UNAVAILABLE"),
            HintProviderError.from(status: 429, code: "VOICE_MONTHLY_LIMIT_REACHED"),
            HintProviderError.from(status: 429, code: ""),
            HintProviderError.from(status: 503, code: ""),
            HintProviderError.from(status: 500, code: "SOMETHING_NEW"),
            URLError(.timedOut),
            URLError(.notConnectedToInternet),
            URLError(.networkConnectionLost),
        ]
        // 020/021: DeepHint and RealHint alike — a failed /start never blocks
        // the phone call; it falls back for this call only.
        for provider in HintProvider.allCases {
            for refusal in refusals {
                var attempts = 0
                let decision = await HintCallLaunch.decide(plan: HintLaunchPlan(provider: provider, contractVersion: 2)) { _, _, _ in
                    attempts += 1
                    throw refusal
                }
                XCTAssertEqual(attempts, 1, "no automatic retry of the start (\(refusal))")
                guard case .fallback = decision else {
                    return XCTFail("\(provider) \(refusal) must fall back, not block the call")
                }
            }
        }

        // The server answering another provider / production without pilot / v1 → fallback, call still placed.
        let plan = HintLaunchPlan(provider: .liveHint, contractVersion: 2)
        let swapped = await HintCallLaunch.decide(plan: plan) { _, _, _ in Self.startOK(.deepHint) }
        XCTAssertEqual(swapped, .fallback(.unsupportedContract), "never reported as a RealHint start")
        let prodNoPilot = await HintCallLaunch.decide(plan: plan) { _, _, _ in
            Self.startOK(.liveHint, env: "production", pilot: false)
        }
        XCTAssertEqual(prodNoPilot, .fallback(.unsupportedContract))
        let prodPilot = await HintCallLaunch.decide(plan: plan) { _, _, _ in
            Self.startOK(.liveHint, env: "production", pilot: true)
        }
        XCTAssertEqual(prodPilot, .proceed(.liveHint))
        let v1 = await HintCallLaunch.decide(plan: plan) { _, _, _ in
            HintProviderStart(provider: .liveHint, expiresInSeconds: 60, environment: "development")
        }
        XCTAssertEqual(v1, .fallback(.unsupportedContract))
    }

    func testOldServerKeepsLegacyPathsWithoutExperimentalFrames() throws {
        // Existing 018 Dev server answers v1 to the v2 query.
        let v1: [String: Any] = ["provider": "liveHint", "providers": ["deepHint", "liveHint"],
                                 "environment": "development", "contractVersion": 1, "liveHintAvailable": true]
        let parsed = try HintProviderSettings.parse(JSONSerialization.data(withJSONObject: v1))
        XCTAssertFalse(parsed.isSharedContract)
        XCTAssertEqual(parsed.launchPlan, HintLaunchPlan(provider: .liveHint, contractVersion: 1))
        var deep = v1
        deep["provider"] = "deepHint"
        XCTAssertEqual(try HintProviderSettings.parse(JSONSerialization.data(withJSONObject: deep)).launchPlan,
                       .legacyDeepHint, "legacy DeepHint never needs /start")
        XCTAssertFalse(HintLaunchPlan.legacyDeepHint.requiresStart)
        XCTAssertTrue(HintLaunchPlan(provider: .liveHint, contractVersion: 1).requiresStart)
        // Legacy (018) frames are still decoded the 018 way.
        let legacy = #"{"type":"suggestion","en":"Sure","translation":"Конечно","utteranceId":7,"callSid":"CA1"}"#
        XCTAssertEqual(CallHintStream.decode(legacy), .suggestion(en: "Sure", translation: "Конечно", options: nil))
        XCTAssertFalse(HintFrameOrigin.parse(frame: legacy)!.isShared)
    }

    @MainActor
    func testSettingsSavesV2ChoiceOnlyOn200AndShowsRealHintLabel() async throws {
        let previousToken = SessionStore.shared.token
        let previousUserId = SessionStore.shared.userId
        let previousEmail = SessionStore.shared.email
        SessionStore.shared.save(token: "native-fixture", userId: "owner-019-fixture", email: "owner@example.invalid")
        defer {
            SessionStore.shared.confirmedHintLaunchPlan = .legacyDeepHint
            if let previousToken, let previousUserId, let previousEmail {
                SessionStore.shared.save(token: previousToken, userId: previousUserId, email: previousEmail)
            }
        }
        SessionStore.shared.confirmedHintLaunchPlan = .legacyDeepHint
        var postStatus = 503
        let recorder = Recorder()
        let api = client(recorder) { request in
            if request.httpMethod == "GET" { return (200, Self.devV2) }
            return postStatus == 200 ? (200, ["provider": "liveHint"]) : (503, ["error": "HINT_EAGER_DISABLED"])
        }
        let screen = SettingsViewController(api: api)
        screen.loadViewIfNeeded()
        await screen.loadHintProvider()
        XCTAssertEqual(SessionStore.shared.confirmedHintLaunchPlan,
                       HintLaunchPlan(provider: .deepHint, contractVersion: 2))
        func control() -> UISegmentedControl {
            let cell = screen.tableView(screen.tableView, cellForRowAt: IndexPath(row: 1, section: 1))
            return views(cell.contentView, id: "segmented-hint-provider").first as! UISegmentedControl
        }
        XCTAssertEqual(control().titleForSegment(at: 0), "DeepHint")
        XCTAssertEqual(control().titleForSegment(at: 1), "RealHint")
        XCTAssertEqual(control().selectedSegmentIndex, 0)

        await screen.applyHintProvider(.liveHint)
        XCTAssertEqual(SessionStore.shared.confirmedHintProvider, .deepHint, "503 never shows RealHint")
        XCTAssertEqual(control().selectedSegmentIndex, 0)

        postStatus = 200
        await screen.applyHintProvider(.liveHint)
        XCTAssertEqual(SessionStore.shared.confirmedHintLaunchPlan,
                       HintLaunchPlan(provider: .liveHint, contractVersion: 2))
        XCTAssertEqual(control().selectedSegmentIndex, 1)
        let posts = recorder.requests.filter { $0.httpMethod == "POST" }
        XCTAssertEqual(posts.count, 2)
        XCTAssertEqual(body(posts[1]) as NSDictionary, ["provider": "liveHint", "contractVersion": 2] as NSDictionary)

        // Unsupported (production without owner pilot) → legacy DeepHint, cache reset.
        var prod = Self.devV2
        prod["environment"] = "production"; prod["budgetScope"] = "voiceMonthly"
        let prodScreen = SettingsViewController(api: client(Recorder()) { _ in (200, prod) })
        prodScreen.loadViewIfNeeded()
        await prodScreen.loadHintProvider()
        XCTAssertEqual(SessionStore.shared.confirmedHintLaunchPlan, .legacyDeepHint)
    }

    // MARK: - Error codes

    func testFinancialAndPilotErrorCodesAreDescribedWithCode() throws {
        let cases: [(Int, String, HintProviderError)] = [
            (401, "", .signInRequired), (403, "OWNER_ONLY", .ownerOnly),
            (404, "LIVEHINT_DEV_ONLY", .devOnly), (404, "HINT_CONTRACT_REQUIRED", .contractRequired),
            (400, "INVALID_HINT_PROVIDER", .invalidProvider), (409, "HINT_PROVIDER_START_PENDING", .startPending),
            (503, "HINT_EAGER_DISABLED", .eagerDisabled), (503, "HINT_TEST_BUDGET_BLOCKED", .testBudgetBlocked),
            (503, "HINT_PROVIDER_STORAGE_UNAVAILABLE", .storageUnavailable),
            (429, "VOICE_MONTHLY_LIMIT_REACHED", .voiceMonthlyLimit),
        ]
        for (status, code, expected) in cases {
            let error = HintProviderError.from(status: status, code: code)
            XCTAssertEqual(error, expected, "\(status) \(code)")
            if !code.isEmpty {
                XCTAssertEqual(error.code, code)
                XCTAssertTrue(error.localizedMessage.contains("(\(code))"), "description + code: \(code)")
            }
        }
        XCTAssertFalse(HintProviderError.testBudgetBlocked.resetsSelection, "a budget is not a consent window")
        XCTAssertFalse(HintProviderError.voiceMonthlyLimit.resetsSelection)
        XCTAssertTrue(HintProviderError.contractRequired.resetsSelection)
        XCTAssertEqual(HintProviderError.server(500, "<b>boom</b> secret").code, "bboombsecret")

        let ru = try XCTUnwrap(Bundle.main.path(forResource: "Localizable", ofType: "strings",
                                                inDirectory: nil, forLocalization: "ru"))
        let table = try XCTUnwrap(NSDictionary(contentsOfFile: ru) as? [String: String])
        XCTAssertEqual(table["hint_provider.error.voice_monthly"], "Месячный лимит голоса исчерпан")
        for language in ["en", "ru", "uk", "es", "kk"] {
            let path = try XCTUnwrap(Bundle.main.path(forResource: "Localizable", ofType: "strings",
                                                      inDirectory: nil, forLocalization: language))
            let strings = try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String])
            for key in ["hint_provider.error.voice_monthly", "hint_provider.error.test_budget",
                        "hint_provider.error.eager_disabled", "hint_provider.error.requires_flux",
                        "settings.hint_provider.realhint_unavailable"] {
                XCTAssertNotNil(strings[key], "\(language) misses \(key)")
            }
            XCTAssertEqual(strings["incall.livehint.error"]?.components(separatedBy: "%@").count, 3,
                           "\(language): engine name + code")
            XCTAssertFalse(strings.values.contains { $0.contains("LiveHint") },
                           "\(language): the user-facing name is RealHint")
        }
    }

    // MARK: - /ui decoding

    func testDecodeSharedPartialFinalChoiceEmptyRussianAndUnknownVersion() throws {
        let partial = frame("What is", ru: "")
        let data = try JSONSerialization.data(withJSONObject: partial)
        let text = String(data: data, encoding: .utf8)!
        XCTAssertEqual(CallHintStream.decode(text), .suggestion(en: "What is", translation: nil, options: nil),
                       "empty RU while streaming is normal and shows no placeholder")
        let o = try XCTUnwrap(HintFrameOrigin.parse(frame: text))
        XCTAssertTrue(o.isShared)
        XCTAssertEqual(o.hintId, Self.hintA)
        XCTAssertEqual(o.hintRevision, 1)
        XCTAssertEqual(o.englishComplete, false)
        XCTAssertFalse(o.hasCompleteEnglish)
        XCTAssertEqual(HintVisiblePhase.proven(by: o), [.firstWords])

        func decode(_ f: [String: Any]) -> CallHintEvent? {
            CallHintStream.decode(String(data: try! JSONSerialization.data(withJSONObject: f), encoding: .utf8)!)
        }
        let final = frame("What is the total?", ru: "Какова сумма?", revision: 3, phase: "final", englishComplete: true)
        XCTAssertEqual(decode(final), .suggestion(en: "What is the total?", translation: "Какова сумма?", options: nil))
        XCTAssertEqual(HintVisiblePhase.proven(by: origin(final)), [.firstWords, .englishComplete, .final])
        var noFlag = frame("What is the total?", revision: 2)
        noFlag.removeValue(forKey: "englishComplete")
        XCTAssertEqual(HintVisiblePhase.proven(by: origin(noFlag)), [.firstWords],
                       "without the flag a complete EN is never assumed before final")

        let realHint = frame("Sure", provider: "liveHint")
        XCTAssertNotNil(decode(realHint))
        XCTAssertEqual(origin(realHint).knownProvider, .liveHint)

        let c = choice(("Yes, please", ""), ("No, thanks", ""), revision: 1, phase: "streaming")
        guard case .suggestion(let en, _, let options)? = decode(c) else { return XCTFail() }
        XCTAssertEqual(en, "Yes, please / No, thanks")
        XCTAssertEqual(options?.map(\.label), ["A", "B"])
        XCTAssertEqual(options?.map(\.translation), ["", ""])
        var three = c
        three["options"] = [["label": "A", "en": "a"], ["label": "B", "en": "b"], ["label": "C", "en": "c"]]
        XCTAssertNil(decode(three), "CHOICE is exactly two options")
        var one = c
        one["options"] = [["label": "A", "en": "a"]]
        XCTAssertNil(decode(one))

        // Unknown provider / contract version / incomplete identity → not shown.
        for (key, value) in [("provider", "hintFox" as Any), ("contractVersion", 3 as Any),
                             ("contractVersion", "2" as Any), ("hintPhase", "draft" as Any),
                             ("hintRevision", 0 as Any), ("epoch", true as Any)] {
            var bad = partial
            bad[key] = value
            XCTAssertNil(decode(bad), "\(key)=\(value)")
        }
        for key in ["hintId", "callSid", "utteranceId", "epoch", "hintRevision"] {
            var bad = partial
            bad.removeValue(forKey: key)
            XCTAssertNil(decode(bad), "missing \(key)")
        }

        let inv = invalidated(epoch: 3)
        guard case .hintInvalidated(let marker)? = decode(inv) else { return XCTFail() }
        XCTAssertTrue(marker.isShared)
        XCTAssertTrue(marker.retainUntilReplacement)
        XCTAssertEqual(marker.knownProvider, .deepHint, "DeepHint invalidations exist in v2")
        var badInv = inv
        badInv["provider"] = "other"
        XCTAssertNil(decode(badInv))

        // Provider errors without provider stay neutral (screen names the selection).
        XCTAssertEqual(CallHintStream.decode(#"{"type":"hint_provider_error","callSid":"CA1","code":"HINT_EAGER_REQUIRES_FLUX"}"#),
                       .hintProviderError(provider: "", callSid: "CA1", code: "HINT_EAGER_REQUIRES_FLUX"))
    }

    // MARK: - Revision gate

    func testRevisionGateOrdersEpochsRevisionsAndCalls() {
        var gate = HintRevisionGate()
        XCTAssertEqual(gate.admit(origin(frame("What", revision: 1)), invalidation: false), .newHint)
        XCTAssertEqual(gate.admit(origin(frame("What is", revision: 2)), invalidation: false), .revision)
        XCTAssertEqual(gate.admit(origin(frame("What is", revision: 2)), invalidation: false), .drop,
                       "a repeated revision is dropped")
        XCTAssertEqual(gate.admit(origin(frame("What", revision: 1)), invalidation: false), .drop,
                       "an older revision is dropped")
        // A new ID with the same epoch replaces; the replaced ID never returns.
        XCTAssertEqual(gate.admit(origin(frame("Sure", hintId: Self.hintB, revision: 1)), invalidation: false), .newHint)
        XCTAssertEqual(gate.admit(origin(frame("What is it", revision: 3)), invalidation: false), .drop)
        // Invalidation moves the epoch; stale FIRST delta of a cancelled request is dropped.
        XCTAssertEqual(gate.admit(origin(invalidated(epoch: 3)), invalidation: true), .invalidate)
        XCTAssertEqual(gate.admit(origin(invalidated(epoch: 3)), invalidation: true), .drop, "duplicate inert")
        XCTAssertEqual(gate.admit(origin(frame("Sure thing", hintId: Self.hintB, revision: 2, epoch: 2)),
                                  invalidation: false), .drop, "late revision of the old epoch")
        let cancelled = "6f1c1d2e-0000-4000-8000-0000000000cc"
        XCTAssertEqual(gate.admit(origin(frame("Late", hintId: cancelled, revision: 1, epoch: 2)),
                                  invalidation: false), .drop, "first delta after cancellation")
        XCTAssertEqual(gate.admit(origin(frame("New", hintId: cancelled, revision: 1, epoch: 3)),
                                  invalidation: false), .newHint)
        XCTAssertEqual(gate.admit(origin(invalidated(epoch: 2)), invalidation: true), .drop,
                       "an older invalidation never touches a newer card")

        // Second call: no inherited ID/revision/epoch; the finished call is dropped.
        let second = "CA" + String(repeating: "f", count: 32)
        XCTAssertEqual(gate.admit(origin(frame("Hello", hintId: Self.hintA, revision: 1, epoch: 1, callSid: second)),
                                  invalidation: false), .newHint)
        XCTAssertEqual(gate.admit(origin(frame("Old", hintId: cancelled, revision: 9, epoch: 3)),
                                  invalidation: false), .drop, "late frame of the finished call")
        XCTAssertTrue(gate.shouldAck(callSid: second, utteranceId: 2_000_001))
        XCTAssertFalse(gate.shouldAck(callSid: second, utteranceId: 2_000_001))

        var pinned = HintRevisionGate()
        pinned.activeCallSid = Self.sid
        XCTAssertEqual(pinned.admit(origin(frame("x", callSid: second)), invalidation: false), .drop)
        XCTAssertEqual(pinned.admit(origin(frame("x")), invalidation: false), .newHint)
    }

    // MARK: - Same card on screen

    private func makeScreen() -> (InCallViewController, PushSocket, CallHintStream, UIWindow) {
        let socket = PushSocket()
        let stream = CallHintStream(tokenProvider: { "t" }, socketFactory: { _ in socket })
        let vc = InCallViewController(callerName: "Tester", hintStream: stream)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = vc
        window.makeKeyAndVisible()
        vc.view.layoutIfNeeded()
        return (vc, socket, stream, window)
    }

    func testPartialToFinalUpdatesSameCardWithoutNewCardAckOrRelayout() {
        let (vc, socket, stream, window) = makeScreen()
        defer { stream.disconnect(); window.isHidden = true }
        let banner = view(vc.view, id: "card-suggestion")!
        let primary = view(vc.view, id: "text-suggestion") as! UILabel
        let secondary = view(vc.view, id: "text-suggestion-translation") as! UILabel
        let feedCountBefore = views(vc.view, id: "card-suggestion").count
        XCTAssertTrue(banner.isHidden)

        socket.deliver(frame("What is"))
        pumpMainQueue()
        XCTAssertFalse(banner.isHidden, "first appearance")
        XCTAssertEqual(primary.text, "What is")
        XCTAssertTrue(secondary.isHidden, "no RU placeholder while RU is empty")
        let bannerIdentity = ObjectIdentifier(banner)

        socket.deliver(frame("What is the total", revision: 2, englishComplete: true))
        socket.deliver(frame("What is the total", revision: 2, englishComplete: true)) // repeated revision
        socket.deliver(frame("What is the total?", ru: "Какова сумма?", revision: 3, phase: "final",
                             englishComplete: true))
        pumpMainQueue()
        XCTAssertEqual(primary.text, "What is the total?")
        XCTAssertEqual(secondary.text, "Какова сумма?")
        XCTAssertFalse(secondary.isHidden)
        XCTAssertEqual(views(vc.view, id: "card-suggestion").count, feedCountBefore, "no extra card per revision")
        XCTAssertEqual(ObjectIdentifier(view(vc.view, id: "card-suggestion")!), bannerIdentity)
        XCTAssertEqual(vc.sharedHintOrigin?.hintRevision, 3)
        XCTAssertEqual(socket.sentTypes("suggestion_ack").count, 1, "one ACK per utterance, not per revision")
        XCTAssertEqual(socket.sentTypes("hint_device_timing").filter { $0["speechEndMonoMs"] != nil }.count, 0,
                       "no monotonic delay without a real remote speech-end source")

        // A new hintId replaces the text of the SAME card.
        socket.deliver(frame("Sure, go ahead", ru: "Конечно", hintId: Self.hintB, revision: 1, phase: "final",
                             englishComplete: true))
        pumpMainQueue()
        XCTAssertEqual(primary.text, "Sure, go ahead")
        XCTAssertEqual(ObjectIdentifier(view(vc.view, id: "card-suggestion")!), bannerIdentity)
        XCTAssertEqual(socket.sentTypes("suggestion_ack").count, 1, "replacement is not a new suggestion ACK")
    }

    func testChoiceRevisionReusesTheSamePillsAndLayout() {
        let (vc, socket, stream, window) = makeScreen()
        defer { stream.disconnect(); window.isHidden = true }
        socket.deliver(choice(("Yes, please", ""), ("No, thanks", ""), revision: 1, phase: "streaming"))
        pumpMainQueue()
        let stack = view(vc.view, id: "stack-choice-buttons") as! UIStackView
        let before = stack.arrangedSubviews.map(ObjectIdentifier.init)
        XCTAssertEqual(before.count, 2)
        let pills = stack.arrangedSubviews.compactMap { $0 as? HintChoiceButton }
        XCTAssertTrue(pills.allSatisfy { $0.translationLabel.isHidden }, "empty RU stays hidden")

        socket.deliver(choice(("Yes, please", "Да, пожалуйста"), ("No, thanks", "Нет, спасибо"),
                              revision: 2, phase: "final"))
        pumpMainQueue()
        XCTAssertEqual(stack.arrangedSubviews.map(ObjectIdentifier.init), before, "updated in place")
        XCTAssertEqual(stack.arrangedSubviews.compactMap { ($0 as? UIButton)?.accessibilityValue },
                       ["Yes, please", "No, thanks"])
        XCTAssertEqual(pills.map { $0.translationLabel.text }, ["Да, пожалуйста", "Нет, спасибо"])
        XCTAssertTrue(pills.allSatisfy { !$0.translationLabel.isHidden })
    }

    func testRetainedInvalidationNeverFlickersAndStaleTailIsDroppedBeforeAck() {
        let (vc, socket, stream, window) = makeScreen()
        defer { stream.disconnect(); window.isHidden = true }
        let banner = view(vc.view, id: "card-suggestion")!
        let primary = view(vc.view, id: "text-suggestion") as! UILabel
        socket.deliver(frame("What is the total?", revision: 1, phase: "final", englishComplete: true))
        pumpMainQueue()
        let frameBefore = banner.frame

        socket.deliver(invalidated(epoch: 3))
        pumpMainQueue()
        XCTAssertFalse(banner.isHidden, "retainUntilReplacement: no hide/flash")
        XCTAssertEqual(primary.text, "What is the total?", "no label/marker added")
        XCTAssertTrue(vc.sharedHintSuperseded, "marked stale only as service state")

        socket.deliver(frame("What is the total? Late", revision: 2, epoch: 2, phase: "final"))
        pumpMainQueue()
        XCTAssertEqual(primary.text, "What is the total?", "late old-epoch revision dropped")
        XCTAssertEqual(socket.sentTypes("suggestion_ack").count, 1)

        socket.deliver(frame("Which day works?", hintId: Self.hintB, revision: 1, epoch: 3,
                             utterance: 2_000_002))
        pumpMainQueue()
        XCTAssertFalse(banner.isHidden)
        XCTAssertEqual(primary.text, "Which day works?", "next card replaces the text in place")
        XCTAssertFalse(vc.sharedHintSuperseded)
        XCTAssertEqual(banner.frame.minX, frameBefore.minX, accuracy: 0.5)
        XCTAssertEqual(banner.frame.width, frameBefore.width, accuracy: 0.5)
        XCTAssertEqual(socket.sentTypes("suggestion_ack").count, 2, "new utterance → one new ACK")

        // Legacy 018 LiveHint invalidation (no contractVersion) keeps the 018 rule.
        socket.deliver(["type": "suggestion", "en": "Legacy live", "hint_type": "DIRECT", "provider": "liveHint",
                        "callSid": "CA-legacy", "utteranceId": 5, "epoch": 1])
        socket.deliver(["type": "hint_invalidated", "provider": "liveHint", "callSid": "CA-legacy",
                        "utteranceId": 6, "epoch": 2])
        pumpMainQueue()
        XCTAssertTrue(banner.isHidden, "018 behavior unchanged")
    }

    func testProviderErrorShowsCodeKeepsCallAndTranslation() {
        let (vc, socket, stream, window) = makeScreen()
        defer { stream.disconnect(); window.isHidden = true }
        socket.deliver(frame("What is the total?", revision: 1, phase: "final", englishComplete: true))
        for code in ["VOICE_MONTHLY_LIMIT_REACHED", "HINT_EAGER_REQUIRES_FLUX", "VOICE_MONTHLY_LIMIT_REACHED"] {
            socket.deliver(["type": "hint_provider_error", "provider": "deepHint", "callSid": Self.sid, "code": code])
        }
        socket.deliver(["type": "guest_transcript", "text": "Still talking with you here",
                        "translation": "Всё ещё говорю", "isFinal": true])
        pumpMainQueue()
        let cards = views(vc.view, id: "card-hint-provider-error")
        XCTAssertEqual(cards.count, 2, "one notice per code")
        let allText = allLabels(cards).joined(separator: "\n")
        XCTAssertTrue(allText.contains("VOICE_MONTHLY_LIMIT_REACHED"))
        XCTAssertTrue(allText.contains("DeepHint"))
        XCTAssertTrue(allText.contains(NSLocalizedString("hint_provider.error.voice_monthly", comment: "")))
        XCTAssertTrue(allText.contains(NSLocalizedString("hint_provider.error.requires_flux", comment: "")))
        XCTAssertEqual(views(vc.view, id: "card-guest").count, 1, "captions/translation continue")
        XCTAssertTrue(stream.isActive, "the call stream stays open")
        XCTAssertFalse(view(vc.view, id: "card-suggestion")!.isHidden, "the card is not removed by the error")
    }

    private func allLabels(_ roots: [UIView]) -> [String] {
        roots.flatMap { root -> [String] in
            ((root as? UILabel)?.text.map { [$0] } ?? []) + allLabels(root.subviews)
        }
    }

    // MARK: - Honest phone timing

    private struct FixedSpeechEnd: GuestSpeechEndSource {
        let box: Box
        final class Box { var value: Int64? }
        func speechEndMonoMs(callSid: String, provider: HintProvider, utteranceId: Int) -> Int64? { box.value }
    }

    func testRenderHookMarksRealCommittedRevisionAndSendsNothingWithoutSpeechEnd() {
        let (vc, socket, stream, window) = makeScreen()
        defer { stream.disconnect(); window.isHidden = true }
        var marks: [(HintFrameOrigin, Int64)] = []
        vc.onHintRendered = { marks.append(($0, $1)) }
        socket.deliver(frame("What is"))
        pumpMainQueue(0.2)
        socket.deliver(frame("What is the total?", ru: "Какова сумма?", revision: 2, phase: "final",
                             englishComplete: true))
        pumpMainQueue(0.2)
        XCTAssertEqual(marks.map { $0.0.hintRevision }, [1, 2], "render hook fires for each actual revision")
        XCTAssertTrue(zip(marks, marks.dropFirst()).allSatisfy { $0.1 <= $1.1 }, "one monotonic clock")
        XCTAssertTrue(vc.hintTimingRecorder.source is UnavailableGuestSpeechEnd, "production source is unavailable")
        XCTAssertEqual(vc.hintTimingRecorder.pending.map(\.phase), [.firstWords, .englishComplete, .final],
                       "phases wait for a real audio end instead of counting from zero")
        XCTAssertEqual(socket.sentTypes("hint_device_timing").filter { $0["speechEndMonoMs"] != nil }.count, 0,
                       "never a monotonic delay without a real remote speech-end source")
        vc.guestSpeechEndDidUpdate()
        XCTAssertEqual(socket.sentTypes("hint_device_timing").filter { $0["speechEndMonoMs"] != nil }.count, 0)

        // A superseded revision is never marked.
        marks.removeAll()
        socket.deliver(frame("Which day?", hintId: Self.hintB, revision: 1, epoch: 3, utterance: 2_000_002))
        socket.deliver(invalidated(epoch: 4))
        pumpMainQueue(0.2)
        XCTAssertTrue(marks.isEmpty, "invalidated before commit → not an actual revision")
    }

    // MARK: - 035: receiveToRenderMs (monotonic WebSocket receive → iPhone render)

    func testRenderTimingRecorderBuildsKatHintFrameAndDedupsPerHintIdPhase() throws {
        var recorder = HintRenderTimingRecorder(monoNowMs: { 5_024 })
        let partial = origin(frame("What is", provider: "katHint"))
        let first = recorder.cardRendered(origin: partial, phases: HintVisiblePhase.proven(by: partial),
                                          receivedMonoMs: 5_000, renderedMonoMs: recorder.nowMs())
        XCTAssertEqual(first.count, 1)
        XCTAssertEqual(first[0] as NSDictionary, [
            "type": "hint_device_timing", "contractVersion": 2, "callSid": Self.sid, "provider": "katHint",
            "utteranceId": 2_000_001, "hintId": Self.hintA, "epoch": 2, "hintRevision": 1,
            "visiblePhase": "first_words", "receiveToRenderMs": 24,
        ] as NSDictionary)
        XCTAssertNil(first[0]["renderedAtMs"], "035: renderedAtMs is never sent")
        XCTAssertTrue(HintRenderTimingRecorder.isValidPayload(first[0]))

        // Repeated / later partial revisions of the same hintId: nothing new.
        let rev2 = origin(frame("What is the", revision: 2, provider: "katHint"))
        XCTAssertTrue(recorder.cardRendered(origin: rev2, phases: HintVisiblePhase.proven(by: rev2),
                                            receivedMonoMs: 6_000, renderedMonoMs: 6_010).isEmpty)
        // Final revision → exactly one `final` (english_complete is not sent).
        let final = origin(frame("What is the total?", revision: 3, phase: "final", englishComplete: true,
                                 provider: "katHint"))
        let finals = recorder.cardRendered(origin: final, phases: HintVisiblePhase.proven(by: final),
                                           receivedMonoMs: 7_000, renderedMonoMs: 7_016)
        XCTAssertEqual(finals.map { $0["visiblePhase"] as? String }, ["final"])
        XCTAssertEqual(finals.first?["hintRevision"] as? Int, 3)
        XCTAssertEqual((finals.first?["receiveToRenderMs"] as? NSNumber)?.int64Value, 16)
        XCTAssertTrue(recorder.cardRendered(origin: final, phases: HintVisiblePhase.proven(by: final),
                                            receivedMonoMs: 8_000, renderedMonoMs: 8_001).isEmpty,
                      "final once per hintId")

        // A new hintId is timed again; render "before" receive is clamped to 0.
        let other = origin(frame("Sure", hintId: Self.hintB, epoch: 3, provider: "katHint", utterance: 2_000_002))
        let clamped = recorder.cardRendered(origin: other, phases: [.firstWords],
                                            receivedMonoMs: 9_000, renderedMonoMs: 8_990)
        XCTAssertEqual((clamped.first?["receiveToRenderMs"] as? NSNumber)?.int64Value, 0)

        // Unknown receive moment / over 30 s → nothing sent.
        let third = origin(frame("Ok", hintId: "6f1c1d2e-0000-4000-8000-00000000000c", epoch: 4,
                                 provider: "katHint", utterance: 2_000_003))
        XCTAssertTrue(recorder.cardRendered(origin: third, phases: [.firstWords],
                                            receivedMonoMs: nil, renderedMonoMs: 10_000).isEmpty)
        XCTAssertTrue(recorder.cardRendered(origin: third, phases: [.firstWords],
                                            receivedMonoMs: 10_000, renderedMonoMs: 40_001).isEmpty)

        // Strict shape: extra keys / unsupported phase / renderedAtMs / out of range are refused.
        var extra = first[0]
        extra["speechEndMonoMs"] = 1
        XCTAssertFalse(HintRenderTimingRecorder.isValidPayload(extra))
        var phase = first[0]
        phase["visiblePhase"] = "english_complete"
        XCTAssertFalse(HintRenderTimingRecorder.isValidPayload(phase))
        var legacy = first[0]
        legacy["renderedAtMs"] = 1_796_782_075_950
        XCTAssertFalse(HintRenderTimingRecorder.isValidPayload(legacy))
        var negative = first[0]
        negative["receiveToRenderMs"] = -1
        XCTAssertFalse(HintRenderTimingRecorder.isValidPayload(negative))
        var tooLong = first[0]
        tooLong["receiveToRenderMs"] = 30_001
        XCTAssertFalse(HintRenderTimingRecorder.isValidPayload(tooLong))
        var zero = first[0]
        zero["receiveToRenderMs"] = 0
        XCTAssertTrue(HintRenderTimingRecorder.isValidPayload(zero))
    }

    func testRenderTimingRecorderCapsSendsPerCall() {
        var recorder = HintRenderTimingRecorder(monoNowMs: { 1 })
        var sent = 0
        for i in 0..<(HintRenderTimingRecorder.maxSendsPerCall + 20) {
            let id = String(format: "6f1c1d2e-0000-4000-8000-%012d", i)
            let o = origin(frame("x", hintId: id, provider: "katHint"))
            sent += recorder.cardRendered(origin: o, phases: [.firstWords], receivedMonoMs: 1_000,
                                          renderedMonoMs: 1_000 + Int64(i % 50)).count
        }
        XCTAssertEqual(sent, HintRenderTimingRecorder.maxSendsPerCall)
    }

    func testCallScreenSendsReceiveToRenderMsAfterRealRenderForKatHint() throws {
        let (vc, socket, stream, window) = makeScreen()
        defer { stream.disconnect(); window.isHidden = true }
        stream.monoNowMs = { 1_000 }
        vc.hintRenderTimingRecorder = HintRenderTimingRecorder(monoNowMs: { 1_024 })
        socket.deliver(frame("What is", provider: "katHint"))
        pumpMainQueue(0.2)
        socket.deliver(frame("What is the", revision: 2, provider: "katHint"))
        pumpMainQueue(0.2)
        socket.deliver(frame("What is the total?", revision: 3, phase: "final", englishComplete: true,
                             provider: "katHint"))
        pumpMainQueue(0.2)
        socket.deliver(frame("What is the total?", revision: 3, phase: "final", englishComplete: true,
                             provider: "katHint")) // repeated revision
        pumpMainQueue(0.2)
        XCTAssertTrue(socket.sentTypes("hint_device_timing").allSatisfy { $0["renderedAtMs"] == nil },
                      "035: renderedAtMs is never sent")
        let timings = socket.sentTypes("hint_device_timing").filter { $0["receiveToRenderMs"] != nil }
        XCTAssertEqual(timings.map { $0["visiblePhase"] as? String }, ["first_words", "final"],
                       "one first_words + one final per hintId, revisions deduplicated")
        XCTAssertTrue(timings.allSatisfy {
            $0["hintId"] as? String == Self.hintA && $0["provider"] as? String == "katHint" &&
            ($0["receiveToRenderMs"] as? NSNumber)?.int64Value == 24 &&
            $0["contractVersion"] as? Int == 2 && $0["callSid"] as? String == Self.sid
        })
        XCTAssertEqual(timings.last?["hintRevision"] as? Int, 3)
        XCTAssertEqual(socket.sentTypes("hint_device_timing").filter { $0["speechEndMonoMs"] != nil }.count, 0)
    }

    func testTimingRecorderWaitsForLateSpeechEndAllowsNegativeAndUsesOneClock() throws {
        var now: UInt64 = 500_000_000_000
        let clock = HintMonotonicClock(clockId: "8b0c3f6e-1111-4222-8333-944455556666", nowNanos: { now })
        let box = FixedSpeechEnd.Box()
        var recorder = HintPhaseTimingRecorder(clock: clock, source: FixedSpeechEnd(box: box))
        let partial = origin(frame("What is", provider: "liveHint"))
        XCTAssertTrue(recorder.cardRendered(origin: partial, phases: HintVisiblePhase.proven(by: partial),
                                            cardVisibleMonoMs: clock.nowMs()).isEmpty,
                      "audio end not known yet → nothing, not zero")
        now += 400_000_000
        let final = origin(frame("What is the total?", revision: 2, phase: "final", englishComplete: true,
                                 provider: "liveHint"))
        XCTAssertTrue(recorder.cardRendered(origin: final, phases: HintVisiblePhase.proven(by: final),
                                            cardVisibleMonoMs: clock.nowMs()).isEmpty)
        XCTAssertEqual(recorder.pending.count, 3, "first_words + english_complete + final")

        box.value = 500_200 // speech ended 200 ms AFTER the first words were on screen
        let payloads = recorder.flush()
        XCTAssertEqual(payloads.count, 3)
        XCTAssertTrue(recorder.pending.isEmpty)
        let first = try XCTUnwrap(payloads.first { $0["visiblePhase"] as? String == "first_words" })
        XCTAssertEqual(first as NSDictionary, [
            "type": "hint_device_timing", "contractVersion": 2, "callSid": Self.sid, "provider": "liveHint",
            "utteranceId": 2_000_001, "hintId": Self.hintA, "epoch": 2, "hintRevision": 1,
            "visiblePhase": "first_words", "speechEndMonoMs": 500_200, "cardVisibleMonoMs": 500_000,
            "clockId": "8b0c3f6e-1111-4222-8333-944455556666",
        ] as NSDictionary, "negative delay is allowed and reported as is")
        XCTAssertEqual(Set(payloads.compactMap { $0["clockId"] as? String }).count, 1, "one clockId")
        XCTAssertEqual(Set(payloads.compactMap { $0["visiblePhase"] as? String }),
                       ["first_words", "english_complete", "final"])
        XCTAssertTrue(payloads.allSatisfy(HintPhaseTimingRecorder.isValidPayload))

        // One record per hintId + phase.
        XCTAssertTrue(recorder.cardRendered(origin: final, phases: HintVisiblePhase.proven(by: final),
                                            cardVisibleMonoMs: clock.nowMs()).isEmpty)
        // Out of ±60 s → dropped, never clamped.
        box.value = 0
        let other = origin(frame("Sure", hintId: Self.hintB, revision: 1, epoch: 3, utterance: 2_000_002))
        XCTAssertTrue(recorder.cardRendered(origin: other, phases: [.firstWords],
                                            cardVisibleMonoMs: 500_400).isEmpty)

        // The stream refuses anything that is not an exact v2 timing frame.
        var bad = first
        bad["visiblePhase"] = "ack"
        XCTAssertFalse(HintPhaseTimingRecorder.isValidPayload(bad))
        var extra = first
        extra["serverTime"] = 1
        XCTAssertFalse(HintPhaseTimingRecorder.isValidPayload(extra))
        let socket = PushSocket()
        let stream = CallHintStream(tokenProvider: { "t" }, socketFactory: { _ in socket })
        stream.connect()
        XCTAssertFalse(stream.sendHintDeviceTiming(bad))
        XCTAssertTrue(stream.sendHintDeviceTiming(first))
        XCTAssertEqual(socket.sentTypes("hint_device_timing").count, 1)
        stream.disconnect()
    }

    func testSecondCallStreamDoesNotInheritHintIdsAndSinkSeesOnlyActualFrames() {
        let socket = PushSocket()
        let stream = CallHintStream(tokenProvider: { "t" }, socketFactory: { _ in socket })
        let sink = EventSink()
        stream.delegate = sink
        stream.connect()
        socket.deliver(frame("One", revision: 1))
        socket.deliver(frame("One two", revision: 2))
        socket.deliver(frame("One", revision: 1)) // stale
        let second = "CA" + String(repeating: "e", count: 32)
        socket.deliver(frame("Hello", revision: 1, epoch: 1, callSid: second))
        socket.deliver(frame("One two three", revision: 3)) // finished call
        pumpMainQueue()
        let shown = sink.events.compactMap { event -> String? in
            if case .suggestion(let en, _, _) = event { return en }
            return nil
        }
        XCTAssertEqual(shown, ["One", "One two", "Hello"])
        XCTAssertEqual(socket.sentTypes("suggestion_ack").count, 2, "one ACK per call utterance")
        stream.disconnect()
    }
}
