import XCTest
import UIKit
@testable import TalkHint

/// 033 — third "Hint engine" choice KatHint (`katHint`) on the contract v2
/// shared pipeline: parsing, saving the choice, `/start` with
/// `provider: "katHint"`, and the long phrase + fallback option on the card.
/// Fixtures only: no network, no microphone, no CallKit/Twilio call.
final class KatHintProviderTests: XCTestCase {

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
        "providers": ["deepHint", "liveHint", "katHint"], "sharedHintAvailable": true,
        "liveHintAvailable": true, "katHintAvailable": true, "requiresHintRevisions": true,
        "labels": ["deepHint": "DeepHint", "liveHint": "RealHint", "katHint": "KatHint"],
        "budgetScope": "hint-eager-dev-15",
    ]

    private func settings(_ overrides: [String: Any] = [:]) throws -> HintProviderSettings {
        var raw = Self.devV2
        for (key, value) in overrides { raw[key] = value }
        return try HintProviderSettings.parse(JSONSerialization.data(withJSONObject: raw))
    }

    final class PushSocket: CallHintSocket {
        var response: URLResponse?
        private var receiver: ((Result<URLSessionWebSocketTask.Message, Error>) -> Void)?
        func resume() {}
        func cancel() {}
        func receive(completionHandler: @escaping (Result<URLSessionWebSocketTask.Message, Error>) -> Void) {
            receiver = completionHandler
        }
        func send(_ message: URLSessionWebSocketTask.Message, completionHandler: @escaping (Error?) -> Void) {
            completionHandler(nil)
        }
        func deliver(_ object: [String: Any]) {
            let data = try! JSONSerialization.data(withJSONObject: object)
            let callback = receiver
            receiver = nil
            callback?(.success(.string(String(data: data, encoding: .utf8)!)))
        }
    }

    private func pumpMainQueue(_ seconds: TimeInterval = 0.05) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    private func views(_ root: UIView, id: String) -> [UIView] {
        (root.accessibilityIdentifier == id ? [root] : []) + root.subviews.flatMap { views($0, id: id) }
    }

    private func view(_ root: UIView, id: String) -> UIView? { views(root, id: id).first }

    static let sid = "CA0123456789abcdef0123456789abcdef"
    static let hintId = "6f1c1d2e-0000-4000-8000-0000000000c1"

    /// ~16 / 18 English words, the KatHint target (hard ceiling 20).
    static let longEn = "Could you please check whether my mobile data plan is still active on this Samsung phone today?"
    static let longRu = "Не могли бы вы проверить, активен ли ещё мой тарифный план мобильного интернета на этом телефоне Samsung сегодня?"
    static let altEn = "If that is not possible right now, could you send me a text message with the next steps instead?"
    static let altRu = "Если сейчас это невозможно, не могли бы вы прислать мне сообщение с дальнейшими шагами?"

    /// Frame exactly as the server `SharedHintSession` emits it for `katHint`.
    private func katFrame(_ options: [(String, String)], revision: Int = 1, phase: String = "final",
                          hintType: String? = nil) -> [String: Any] {
        var f: [String: Any] = [
            "type": "suggestion", "provider": "katHint", "model": "gpt-6-sol", "callSid": Self.sid,
            "utteranceId": 2_000_001, "epoch": 2, "hintId": Self.hintId, "hintRevision": revision,
            "hintPhase": phase, "contractVersion": 2, "englishComplete": phase == "final",
            "sourceTurnIndex": 0,
        ]
        if options.count == 2 {
            f["hintType"] = hintType ?? "choice"
            f["options"] = options.enumerated().map { i, o in
                ["label": i == 0 ? "A" : "B", "en": o.0, "translation": o.1]
            }
            f["en"] = options.map(\.0).joined(separator: " / ")
            f["translation"] = options.map(\.1).joined(separator: " / ")
        } else {
            f["hintType"] = hintType ?? "SAY"
            f["en"] = options[0].0
            f["translation"] = options[0].1
        }
        return f
    }

    private func decode(_ f: [String: Any]) -> CallHintEvent? {
        CallHintStream.decode(String(data: try! JSONSerialization.data(withJSONObject: f), encoding: .utf8)!)
    }

    // MARK: - Parsing

    func testSettingsParseKatHintAndFallBackToDeepHintWithoutIt() throws {
        XCTAssertEqual(HintProvider.katHint.rawValue, "katHint")
        XCTAssertEqual(HintProvider.katHint.displayName, "KatHint")
        XCTAssertEqual(HintProvider.allCases.map(\.displayName), ["DeepHint", "RealHint", "KatHint"])

        let dev = try settings()
        XCTAssertTrue(dev.isSharedContract)
        XCTAssertEqual(dev.providers, [.deepHint, .liveHint, .katHint])
        XCTAssertTrue(dev.katHintAvailable)
        XCTAssertTrue(dev.canActivateKatHint)
        XCTAssertEqual(dev.launchPlan, HintLaunchPlan(provider: .deepHint, contractVersion: 2),
                       "DeepHint stays the default")

        let kat = try settings(["provider": "katHint"])
        XCTAssertFalse(kat.unknownProvider)
        XCTAssertEqual(kat.provider, .katHint)
        XCTAssertEqual(kat.launchPlan, HintLaunchPlan(provider: .katHint, contractVersion: 2))
        XCTAssertTrue(kat.launchPlan.requiresStart)

        // Server has not (yet) returned "katHint" → DeepHint.
        let old = try settings(["providers": ["deepHint", "liveHint"], "katHintAvailable": false,
                                "provider": "katHint"])
        XCTAssertTrue(old.isSharedContract, "RealHint/DeepHint contract itself is unchanged")
        XCTAssertFalse(old.canActivateKatHint)
        XCTAssertEqual(old.launchPlan, HintLaunchPlan(provider: .deepHint, contractVersion: 2))
        var missing = Self.devV2
        missing.removeValue(forKey: "katHintAvailable")
        let noFlag = try HintProviderSettings.parse(JSONSerialization.data(withJSONObject: missing))
        XCTAssertFalse(noFlag.katHintAvailable)
        XCTAssertFalse(noFlag.canActivateKatHint)
        XCTAssertFalse(try settings(["katHintAvailable": "true"]).canActivateKatHint, "real boolean only")

        // v1 (018) server never starts KatHint; RealHint/DeepHint plans are unchanged.
        let v1: [String: Any] = ["provider": "katHint", "providers": ["deepHint", "liveHint", "katHint"],
                                 "environment": "development", "contractVersion": 1,
                                 "liveHintAvailable": true, "katHintAvailable": true]
        let parsedV1 = try HintProviderSettings.parse(JSONSerialization.data(withJSONObject: v1))
        XCTAssertFalse(parsedV1.canActivateKatHint)
        XCTAssertEqual(parsedV1.launchPlan, .legacyDeepHint)
        XCTAssertEqual(try settings(["provider": "liveHint"]).launchPlan,
                       HintLaunchPlan(provider: .liveHint, contractVersion: 2))
        XCTAssertEqual(try settings(["sharedHintAvailable": false]).launchPlan, .legacyDeepHint)
    }

    // MARK: - Routes

    func testKatHintSaveAndStartSendProviderWithContractV2() async throws {
        let recorder = Recorder()
        let api = client(recorder) { request in
            switch (request.httpMethod ?? "", request.url?.path ?? "") {
            case ("GET", "/api/settings/hint-provider"): return (200, Self.devV2)
            case ("POST", "/api/settings/hint-provider"): return (200, ["provider": "katHint"])
            case ("POST", "/api/settings/hint-provider/start"):
                return (200, ["provider": "katHint", "contractVersion": 2, "environment": "development",
                              "ownerPilot": false, "expiresInSeconds": 60])
            default: return (500, [:])
            }
        }
        let parsed = try await api.hintProviderSettings()
        XCTAssertTrue(parsed.canActivateKatHint)
        let stored = try await api.setHintProvider(.katHint, contractVersion: 2)
        XCTAssertEqual(stored, .katHint)

        let id = UUID()
        let decision = await HintCallLaunch.decide(plan: HintLaunchPlan(provider: .katHint, contractVersion: 2),
                                                   start: { p, rid, v in
            try await api.startHintProvider(p, clientRequestId: rid, contractVersion: v)
        }, newRequestId: { id })
        XCTAssertEqual(decision, .proceed(.katHint))

        let requests = recorder.requests
        XCTAssertEqual(requests.count, 3)
        XCTAssertEqual(requests[0].url?.query, "contractVersion=2")
        for request in requests {
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-session")
        }
        XCTAssertEqual(body(requests[1]) as NSDictionary,
                       ["provider": "katHint", "contractVersion": 2] as NSDictionary)
        XCTAssertEqual(requests[2].url?.path, "/api/settings/hint-provider/start")
        XCTAssertEqual(body(requests[2]) as NSDictionary,
                       ["provider": "katHint", "clientRequestId": id.uuidString.lowercased(),
                        "contractVersion": 2, "supportsHintRevisions": true] as NSDictionary)

        // The server answering another provider is never reported as a KatHint start.
        let swapped = await HintCallLaunch.decide(plan: HintLaunchPlan(provider: .katHint, contractVersion: 2)) { _, _, _ in
            var start = HintProviderStart(provider: .deepHint, expiresInSeconds: 60, environment: "development")
            start.contractVersion = 2
            return start
        }
        XCTAssertEqual(swapped, .fallback(.unsupportedContract))
    }

    // MARK: - Settings screen

    @MainActor
    func testSettingsShowsThirdKatHintSegmentAndSavesOnlyOn200() async throws {
        let previousToken = SessionStore.shared.token
        let previousUserId = SessionStore.shared.userId
        let previousEmail = SessionStore.shared.email
        SessionStore.shared.save(token: "native-fixture", userId: "owner-033-fixture", email: "owner@example.invalid")
        defer {
            SessionStore.shared.confirmedHintLaunchPlan = .legacyDeepHint
            if let previousToken, let previousUserId, let previousEmail {
                SessionStore.shared.save(token: previousToken, userId: previousUserId, email: previousEmail)
            }
        }
        SessionStore.shared.confirmedHintLaunchPlan = .legacyDeepHint
        var postStatus = 503
        var getBody = Self.devV2
        let recorder = Recorder()
        let api = client(recorder) { request in
            if request.httpMethod == "GET" { return (200, getBody) }
            return postStatus == 200 ? (200, ["provider": "katHint"]) : (503, ["error": "HINT_EAGER_DISABLED"])
        }
        let screen = SettingsViewController(api: api)
        screen.loadViewIfNeeded()
        await screen.loadHintProvider()
        func control() -> UISegmentedControl {
            let cell = screen.tableView(screen.tableView, cellForRowAt: IndexPath(row: 1, section: 1))
            return views(cell.contentView, id: "segmented-hint-provider").first as! UISegmentedControl
        }
        XCTAssertEqual(control().numberOfSegments, 3)
        XCTAssertEqual((0..<3).map { control().titleForSegment(at: $0) }, ["DeepHint", "RealHint", "KatHint"])
        XCTAssertEqual(control().selectedSegmentIndex, 0)
        XCTAssertTrue(control().isEnabledForSegment(at: 2))

        await screen.applyHintProvider(.katHint)
        XCTAssertEqual(SessionStore.shared.confirmedHintProvider, .deepHint, "503 never shows KatHint")
        XCTAssertEqual(control().selectedSegmentIndex, 0)

        postStatus = 200
        await screen.applyHintProvider(.katHint)
        XCTAssertEqual(SessionStore.shared.confirmedHintLaunchPlan,
                       HintLaunchPlan(provider: .katHint, contractVersion: 2),
                       "the next call tap starts /start with provider katHint")
        XCTAssertEqual(control().selectedSegmentIndex, 2)
        let posts = recorder.requests.filter { $0.httpMethod == "POST" }
        XCTAssertEqual(posts.count, 2)
        XCTAssertEqual(body(posts[1]) as NSDictionary, ["provider": "katHint", "contractVersion": 2] as NSDictionary)

        // A server without KatHint: the segment is disabled and a tap sends nothing.
        SessionStore.shared.confirmedHintLaunchPlan = .legacyDeepHint
        getBody["providers"] = ["deepHint", "liveHint"]
        getBody["katHintAvailable"] = false
        await screen.loadHintProvider()
        XCTAssertFalse(control().isEnabledForSegment(at: 2))
        XCTAssertTrue(control().isEnabledForSegment(at: 1), "RealHint unchanged")
        await screen.applyHintProvider(.katHint)
        XCTAssertEqual(recorder.requests.filter { $0.httpMethod == "POST" }.count, 2)
        XCTAssertEqual(SessionStore.shared.confirmedHintProvider, .deepHint)
    }

    // MARK: - Card decoding

    func testDecodeLongKatHintPhraseAndFallbackOptionIntoTheCard() throws {
        XCTAssertGreaterThanOrEqual(Self.longEn.split(separator: " ").count, 15)

        // SAY: the long phrase and its RU arrive whole, never shortened.
        XCTAssertEqual(decode(katFrame([(Self.longEn, Self.longRu)])),
                       .suggestion(en: Self.longEn, translation: Self.longRu, options: nil))

        // CHOICE (`choice` as the server writes it): main phrase + fallback options[1].
        guard case .suggestion(_, _, let options)? = decode(katFrame([(Self.longEn, Self.longRu),
                                                                      (Self.altEn, Self.altRu)])) else {
            return XCTFail("KatHint choice must decode")
        }
        XCTAssertEqual(options?.map(\.en), [Self.longEn, Self.altEn])
        XCTAssertEqual(options?.map(\.translation), [Self.longRu, Self.altRu])
        XCTAssertNotNil(decode(katFrame([(Self.longEn, Self.longRu), (Self.altEn, Self.altRu)],
                                        hintType: "CHOICE")))

        // Streaming: English options first, RU empty.
        guard case .suggestion(_, _, let streaming)? = decode(katFrame([(Self.longEn, ""), (Self.altEn, "")],
                                                                       phase: "streaming")) else {
            return XCTFail()
        }
        XCTAssertEqual(streaming?.map(\.translation), ["", ""])

        // A CHOICE with a single option is the plain card.
        var single = katFrame([(Self.longEn, Self.longRu), (Self.altEn, Self.altRu)])
        single["options"] = [["label": "A", "en": Self.longEn, "translation": Self.longRu]]
        single["en"] = ""
        single["translation"] = ""
        XCTAssertEqual(decode(single), .suggestion(en: Self.longEn, translation: Self.longRu, options: nil))

        // Malformed KatHint card is not shown.
        var three = katFrame([(Self.longEn, Self.longRu), (Self.altEn, Self.altRu)])
        three["options"] = [["en": "a"], ["en": "b"], ["en": "c"]]
        XCTAssertNil(decode(three))
        var emptyOption = katFrame([(Self.longEn, Self.longRu), (Self.altEn, Self.altRu)])
        emptyOption["options"] = [["en": Self.longEn], ["en": ""]]
        XCTAssertNil(decode(emptyOption))
        var noIdentity = katFrame([(Self.longEn, Self.longRu)])
        noIdentity.removeValue(forKey: "hintId")
        XCTAssertNil(decode(noIdentity))

        let origin = HintFrameOrigin.parse(katFrame([(Self.longEn, Self.longRu)]))
        XCTAssertEqual(origin.knownProvider, .katHint)
        XCTAssertTrue(origin.isValidSharedSuggestion)
        XCTAssertFalse(origin.isLiveHint)

        // DeepHint/RealHint v2 rules unchanged: lowercase `choice` is not their CHOICE.
        var deep = katFrame([(Self.longEn, Self.longRu), (Self.altEn, Self.altRu)])
        deep["provider"] = "deepHint"
        guard case .suggestion(_, _, let deepOptions)? = decode(deep) else { return XCTFail() }
        XCTAssertNil(deepOptions)
    }

    // MARK: - Card layout

    func testLongKatHintCardAndFallbackWrapWithoutTruncation() {
        let socket = PushSocket()
        let stream = CallHintStream(tokenProvider: { "t" }, socketFactory: { _ in socket })
        let vc = InCallViewController(callerName: "Tester", hintStream: stream)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 568))
        window.rootViewController = vc
        window.makeKeyAndVisible()
        vc.view.layoutIfNeeded()
        defer { stream.disconnect(); window.isHidden = true }

        func assertFullyWrapped(_ label: UILabel, _ text: String, file: StaticString = #filePath, line: UInt = #line) {
            XCTAssertEqual(label.text, text, file: file, line: line)
            XCTAssertEqual(label.numberOfLines, 0, file: file, line: line)
            XCTAssertFalse(label.isHidden, file: file, line: line)
            let width = label.bounds.width
            XCTAssertGreaterThan(width, 0, file: file, line: line)
            let needed = label.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
            XCTAssertGreaterThan(needed, label.font.lineHeight * 1.5, "long text wraps to several lines",
                                 file: file, line: line)
            XCTAssertGreaterThanOrEqual(label.bounds.height + 1, needed, "no vertical truncation",
                                        file: file, line: line)
        }

        // SAY: long EN + RU on the plain card.
        socket.deliver(katFrame([(Self.longEn, Self.longRu)]))
        pumpMainQueue()
        vc.view.layoutIfNeeded()
        let banner = view(vc.view, id: "card-suggestion") as! UIScrollView
        XCTAssertFalse(banner.isHidden)
        let primary = view(vc.view, id: "text-suggestion") as! UILabel
        let secondary = view(vc.view, id: "text-suggestion-translation") as! UILabel
        assertFullyWrapped(primary, Self.longEn)
        assertFullyWrapped(secondary, Self.longRu)
        XCTAssertGreaterThanOrEqual(banner.contentSize.height + 1,
                                    primary.frame.maxY, "card height follows the text (scrolls if needed)")

        // CHOICE: main phrase + fallback, both pills fully wrapped.
        socket.deliver(katFrame([(Self.longEn, Self.longRu), (Self.altEn, Self.altRu)], revision: 2))
        pumpMainQueue()
        vc.view.layoutIfNeeded()
        let stack = view(vc.view, id: "stack-choice-buttons") as! UIStackView
        XCTAssertFalse(stack.isHidden)
        let pills = stack.arrangedSubviews.compactMap { $0 as? HintChoiceButton }
        XCTAssertEqual(pills.map(\.accessibilityValue), [Self.longEn, Self.altEn])
        for (pill, (en, ru)) in zip(pills, [(Self.longEn, Self.longRu), (Self.altEn, Self.altRu)]) {
            assertFullyWrapped(pill.englishLabel, en)
            assertFullyWrapped(pill.translationLabel, ru)
        }
        let contentBottom = stack.convert(stack.bounds, to: banner).maxY
        XCTAssertGreaterThanOrEqual(banner.contentSize.height + 12, contentBottom,
                                    "the fallback option is reachable inside the card")
    }
}
