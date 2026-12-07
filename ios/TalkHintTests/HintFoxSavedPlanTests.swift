import XCTest
import UIKit
@testable import TalkHint

/// 025: HintFox plan store. A HintFox case result with an ALREADY SAVED Hint plan opens the
/// saved plan (navigation, never a dial/confirm/second save); the questionnaire's
/// `prepare_confirm_goal` carries the owner's E.164 targetPhone and its `prepare_opening`
/// may return `hintPlan`, held until the ordinary call tap and passed through the existing
/// Hint call intent. Fixtures only: no network, Live, Twilio, microphone or speaker.
@MainActor
final class HintFoxSavedPlanTests: XCTestCase {
    private var windows: [UIWindow] = []
    private var previousWindow: UIWindow?
    private var savedPersona: ChatVoicePersona = .agata
    private var savedGoal = ""

    override func setUp() async throws {
        try await super.setUp()
        savedPersona = SessionStore.shared.chatVoicePersona
        savedGoal = SessionStore.shared.callGoal
        SessionStore.shared.chooseHintPlan(nil)
    }
    override func tearDown() async throws {
        SessionStore.shared.chooseHintPlan(nil)
        SessionStore.shared.callGoal = savedGoal
        SessionStore.shared.chatVoicePersona = savedPersona
        windows.forEach { $0.isHidden = true; $0.rootViewController = nil }
        windows = []
        previousWindow?.makeKey()
        previousWindow = nil
        await HintFoxHarness.settle(3)
        XCTAssertNil(ChatAudioOwnership.shared.owner, "a fixture leaked an audio lease")
        try await super.tearDown()
    }

    private static let planId = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d"
    private static let planHash = String(repeating: "ab", count: 32)
    private static let phone = "+12025550147"
    private static let messageId = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f"
    private static let goal = "Восстановить интернет Mint"
    private var messagesKey: String { "GET /api/chat-v1/conversations/\(HintFoxFixture.conversation)/messages" }

    // MARK: 1. HintFox result card

    func testHintFoxEventRefreshesHintCardAndOpensSavedPlanWithoutDial() async throws {
        let (harness, chat, socket) = try await running()
        let postsBefore = harness.server.keys.filter { $0.hasPrefix("POST") }
        harness.server.messages = [message(Self.messageId, "План готов. Проверь его в чате.", action: savedHint())]
        socket.server(caseFrame())
        let open = "chat-plan-open-saved-\(Self.messageId)"
        try await waitUntil("saved Hint card") { self.view(chat, open) != nil }
        // The ordinary Hint card: goal, number, known facts, unknowns (details may be folded).
        let text = labels(chat.view).joined(separator: "\n")
        for value in [Self.goal, Self.phone, "Адрес: 1200 Main St, Apt 4", "Трак 52", "Время визита техника"] {
            XCTAssertTrue(text.contains(value), value)
        }
        XCTAssertNil(view(chat, "chat-plan-action-\(Self.messageId)"), "no Save-for-Hint: the plan is already stored")
        var opened: [PrepareViewController] = []
        chat.openSavedHintPlanFixture = { opened.append($0) }
        let button = try XCTUnwrap(view(chat, open) as? UIButton)
        XCTAssertTrue(button.isEnabled)
        XCTAssertEqual(button.title(for: .normal), NSLocalizedString("chat.plan.openSavedHint", comment: ""))
        button.sendActions(for: .touchUpInside)
        XCTAssertEqual(opened.count, 1)
        let prepare = try XCTUnwrap(opened.first)
        XCTAssertEqual(prepare.focusPlan, PrepareHintPlanRef(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone))
        XCTAssertEqual(prepare.targetPhone, Self.phone, "the card's own targetPhone, not text/profile")
        XCTAssertFalse(prepare.isViewLoaded, "fixture: no prepare socket was opened")
        await HintFoxHarness.settle()
        XCTAssertEqual(harness.server.keys.filter { $0.hasPrefix("POST") }, postsBefore,
                       "no confirm-plan, no second save, no start: \(harness.server.keys)")
        XCTAssertNil(chat.presentedViewController, "no alert, no review")
        XCTAssertNil(SessionStore.shared.peekChosenHintPlan(), "navigation alone never picks or dials")
        XCTAssertTrue(chat.isHintFoxVoiceRunning, "voice untouched")
        chat.hintFoxVoiceForTests.stop(reason: "user")
    }

    func testKatyaCardStaysOrdinaryWithoutAutoStart() async throws {
        let (harness, chat, socket) = try await running()
        let postsBefore = harness.server.keys.filter { $0.hasPrefix("POST") }
        harness.server.messages = [message(Self.messageId, "Карточка Кате готова.", action: katya())]
        socket.server(caseFrame())
        try await waitUntil("Katya card") { self.view(chat, "chat-plan-action-\(Self.messageId)") != nil }
        XCTAssertNil(view(chat, "chat-plan-open-saved-\(Self.messageId)"))
        XCTAssertEqual((view(chat, "chat-plan-action-\(Self.messageId)") as? UIButton)?.title(for: .normal),
                       NSLocalizedString("chat.plan.reviewSecretary", comment: ""))
        await HintFoxHarness.settle()
        XCTAssertEqual(harness.server.keys.filter { $0.hasPrefix("POST") }, postsBefore, "no automatic Start")
        XCTAssertNil(chat.presentedViewController)
        chat.hintFoxVoiceForTests.stop(reason: "user")

        // Only exactly "server stored it, no call" is treated as stored.
        let plan = try decodeAction(savedHint())
        XCTAssertTrue(plan.isSavedHintFoxPlan)
        XCTAssertFalse(try decodeAction(katya()).isSavedHintFoxPlan)
        var confirmed = savedHint(); confirmed["status"] = "confirmed"
        XCTAssertFalse(try decodeAction(confirmed).isSavedHintFoxPlan)
        var noResult = savedHint(); noResult["result"] = NSNull()
        XCTAssertFalse(try decodeAction(noResult).isSavedHintFoxPlan)
        var badId = savedHint(); badId["result"] = ["id": "plan-1", "status": "pending"]
        XCTAssertFalse(try decodeAction(badId).isSavedHintFoxPlan)
        var used = savedHint(); used["result"] = ["id": Self.planId, "status": "consumed"]
        XCTAssertFalse(try decodeAction(used).isSavedHintFoxPlan)
    }

    // MARK: 2. Questionnaire answers are visible in the saved plan

    func testQuestionnaireAnswersVisibleInSavedPlanAndFocusedPick() throws {
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let view = PreparedHintPlansView()
        view.loadPlans = { throw APIError.http(503, "offline fixture") }
        view.focus = PrepareHintPlanRef(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone)
        var picked: [PreparedHintPlan] = []
        view.onUse = { picked.append($0) }
        view.render(try plans([other(), stored()]), at: now)
        let text = labels(view).joined(separator: "\n")
        for value in [Self.goal, Self.phone, "Адрес: 1200 Main St, Apt 4", "Трак 52",
                      "$89 за выезд", "Завтра 9–12", "Картой при визите"] {
            XCTAssertTrue(text.contains(value), value)
        }
        let cards = identifiers(view).filter { $0.hasPrefix("prepare-saved-plan-") }
        XCTAssertEqual(cards.first, "prepare-saved-plan-\(Self.planId)", "the plan from the chat comes first")
        XCTAssertTrue(identifiers(view).contains("text-prepare-saved-focused"))
        XCTAssertFalse(identifiers(view).contains("text-prepare-saved-focus-missing"))
        XCTAssertTrue(picked.isEmpty, "showing is not picking")
        let use = try XCTUnwrap(buttons(view).first { $0.accessibilityIdentifier == "button-prepare-saved-use-\(Self.planId)" })
        XCTAssertFalse(identifiers(view).contains { $0.contains("confirm") || $0.contains("dial") || $0.contains("start-call") })
        use.sendActions(for: .touchUpInside)
        XCTAssertEqual(picked.map(\.id), [Self.planId])

        // Expired / cancelled (absent) / changed hash / other number: notice, list refreshed, nothing picked.
        for (name, response) in [("expired", try plans([stored(expires: "2020-01-01T00:00:00Z")])),
                                  ("absent", try plans([other()])),
                                  ("changed", try plans([stored(hash: String(repeating: "cd", count: 32))])),
                                  ("number", try plans([stored(phone: "+12025550199")]))] {
            picked = []
            view.render(response, at: now)
            XCTAssertTrue(identifiers(view).contains("text-prepare-saved-focus-missing"), name)
            XCTAssertFalse(identifiers(view).contains("text-prepare-saved-focused"), name)
            XCTAssertTrue(picked.isEmpty, name)
        }
        // A read-only list (no onUse) still has no pick/call controls.
        let readOnly = PreparedHintPlansView()
        readOnly.render(try plans([stored()]), at: now)
        XCTAssertFalse(identifiers(readOnly).contains { $0.hasPrefix("button-prepare-saved-use-") })
        view.stopLoading(); readOnly.stopLoading()
    }

    // MARK: 2. prepare_confirm_goal / prepare_opening

    func testPrepareOpeningNewLegacyBrokenDuplicateStaleAndNumberChange() async throws {
        let socket = PushSocket()
        let prepare = PrepareViewController(targetPhone: "+1 (202) 555-0147", stream: stream(socket),
                                            loadPlans: { throw APIError.http(503, "offline fixture") })
        prepare.loadViewIfNeeded()
        await HintFoxHarness.settle(3)

        // New: E.164 targetPhone + new clientMessageId; hintPlan held for the next call tap.
        let first = try await confirm(prepare, socket, goal: Self.goal)
        XCTAssertEqual(first["targetPhone"] as? String, Self.phone)
        XCTAssertNil(first["mode"])
        let firstId = try XCTUnwrap(first["clientMessageId"] as? String)
        XCTAssertNotNil(UUID(uuidString: firstId))
        socket.deliver(opening(firstId, hintPlan: ["id": Self.planId.uppercased(), "planHash": Self.planHash, "targetPhone": Self.phone]))
        await HintFoxHarness.settle(3)
        XCTAssertEqual(openingCards(prepare), 1)
        XCTAssertEqual(SessionStore.shared.peekChosenHintPlan(),
                       SelectedHintPlan(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone, goal: Self.goal))
        XCTAssertEqual(SessionStore.shared.callGoal, Self.goal)
        // Lost ack: the reconnect resend repeats the same id and number (server replays the same hintPlan).
        // Duplicate replay of the applied opening: no second card, the plan stays.
        socket.deliver(opening(firstId, hintPlan: ["id": Self.planId, "planHash": Self.planHash, "targetPhone": Self.phone]))
        await HintFoxHarness.settle(3)
        XCTAssertEqual(openingCards(prepare), 1)
        XCTAssertEqual(SessionStore.shared.peekChosenHintPlan()?.id, Self.planId)

        // Lost ack before the opening: resend with the SAME id and number.
        let second = try await confirm(prepare, socket, goal: "Узнать статус ремонта")
        let secondId = try XCTUnwrap(second["clientMessageId"] as? String)
        XCTAssertNotEqual(secondId, firstId, "a new goal gets a new clientMessageId")
        prepare.callHintStreamDidConnect(prepare.streamForTests)
        let resent = try XCTUnwrap(socket.sentObjects.last)
        XCTAssertEqual(resent["type"] as? String, "prepare_confirm_goal")
        XCTAssertEqual(resent["clientMessageId"] as? String, secondId)
        XCTAssertEqual(resent["targetPhone"] as? String, Self.phone)
        // Stale: an opening for an older confirmation is not applied.
        socket.deliver(opening(UUID().uuidString, hintPlan: ["id": Self.planId, "planHash": Self.planHash, "targetPhone": Self.phone]))
        await HintFoxHarness.settle(3)
        XCTAssertEqual(openingCards(prepare), 1)
        // Legacy (no hintPlan): the opening works, the previous plan is not reused, no alert.
        socket.deliver(opening(secondId, hintPlan: nil))
        await HintFoxHarness.settle(3)
        XCTAssertEqual(openingCards(prepare), 2)
        XCTAssertNil(SessionStore.shared.peekChosenHintPlan())
        XCTAssertNil(prepare.presentedViewController)

        // Broken hintPlan and a plan for another number: ignored (legacy path), no alert.
        for (goal, plan) in [("Сломанный план", ["id": "not-a-uuid", "planHash": Self.planHash] as [String: Any]),
                             ("Чужой номер", ["id": Self.planId, "planHash": Self.planHash, "targetPhone": "+12025550199"])] {
            let sent = try await confirm(prepare, socket, goal: goal)
            let id = try XCTUnwrap(sent["clientMessageId"] as? String)
            let cards = openingCards(prepare)
            socket.deliver(opening(id, hintPlan: plan))
            await HintFoxHarness.settle(3)
            XCTAssertEqual(openingCards(prepare), cards + 1, goal)
            XCTAssertNil(SessionStore.shared.peekChosenHintPlan(), goal)
            XCTAssertNil(prepare.presentedViewController, goal)
        }

        // Number changed on the call screen: a new screen, a new id, the new number.
        let otherSocket = PushSocket()
        let changed = PrepareViewController(targetPhone: "+12025550199", stream: stream(otherSocket),
                                            loadPlans: { throw APIError.http(503, "offline fixture") })
        changed.loadViewIfNeeded()
        await HintFoxHarness.settle(3)
        let moved = try await confirm(changed, otherSocket, goal: Self.goal)
        XCTAssertEqual(moved["targetPhone"] as? String, "+12025550199")
        XCTAssertNotEqual(moved["clientMessageId"] as? String, firstId)
        // No number chosen (or not E.164): no targetPhone at all — never the locale or a user id.
        let noneSocket = PushSocket()
        let none = PrepareViewController(targetPhone: "12345", stream: stream(noneSocket),
                                         loadPlans: { throw APIError.http(503, "offline fixture") })
        none.loadViewIfNeeded()
        await HintFoxHarness.settle(3)
        let bare = try await confirm(none, noneSocket, goal: Self.goal)
        XCTAssertNil(bare["targetPhone"])
        XCTAssertEqual(Set(bare.keys), ["type", "goal", "clientMessageId"])
        // The other prepare_message turns stay as they were (history is the server's).
        XCTAssertTrue(socket.sentObjects.filter { $0["type"] as? String == "prepare_message" }.isEmpty)
        for screen in [prepare, changed, none] { screen.streamForTests.disconnect() }
    }

    func testConfirmPayloadAndOpeningDecodeContract() {
        let hint = CallHintStream.prepareConfirmGoalPayload(goal: Self.goal, clientMessageId: "C-1", targetPhone: Self.phone)
        XCTAssertEqual(hint["targetPhone"] as? String, Self.phone)
        XCTAssertEqual(hint.count, 4)
        for bad in ["2025550147", "+0123", "+1 202 555 0147", "ru-RU", "user-1"] {
            XCTAssertNil(CallHintStream.prepareConfirmGoalPayload(goal: "g", targetPhone: bad)["targetPhone"], bad)
        }
        let secretary = CallHintStream.prepareConfirmGoalPayload(goal: "g", mode: .secretary, targetPhone: Self.phone)
        XCTAssertNil(secretary["targetPhone"], "Secretary never sends the Hint number")

        let valid = CallHintStream.decode(#"{"type":"prepare_opening","phraseEn":"Hi","translation":"Привет","clientMessageId":"C-1","hintPlan":{"id":"5A6B7C8D-9E0F-4A1B-8C2D-3E4F5A6B7C8D","planHash":"\#(Self.planHash)","targetPhone":"+12025550147"}}"#)
        XCTAssertEqual(valid, .prepareOpening(phraseEn: "Hi", translation: "Привет", clientMessageId: "C-1",
            hintPlan: .valid(PrepareHintPlanRef(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone))))
        let legacy = CallHintStream.decode(#"{"type":"prepare_opening","phraseEn":"Hi","translation":"Привет"}"#)
        XCTAssertEqual(legacy, .prepareOpening(phraseEn: "Hi", translation: "Привет"), "legacy fields unchanged")
        let cases: [(String, String)] = [
            (#""hintPlan":"x""#, "hintPlan.object"),
            (#""hintPlan":{"id":"x","planHash":"\#(Self.planHash)"}"#, "hintPlan.id"),
            (#""hintPlan":{"id":"\#(Self.planId)","planHash":"short"}"#, "hintPlan.planHash"),
            (#""hintPlan":{"id":"\#(Self.planId)","planHash":"\#(Self.planHash)","targetPhone":"555"}"#, "hintPlan.targetPhone"),
        ]
        for (fragment, rule) in cases {
            let event = CallHintStream.decode(#"{"type":"prepare_opening","phraseEn":"Hi","#+fragment+"}")
            XCTAssertEqual(event, .prepareOpening(phraseEn: "Hi", translation: nil, hintPlan: .invalid(rule)), rule)
        }
        // A plan without a number is only held when no number was sent.
        let unbound = PrepareHintPlanRef(id: Self.planId, planHash: Self.planHash, targetPhone: nil)
        XCTAssertNotNil(try? PrepareHintPlanRef.hold(.valid(unbound), goal: "g", sentPhone: nil).get())
        XCTAssertNil(try? PrepareHintPlanRef.hold(.valid(unbound), goal: "g", sentPhone: Self.phone).get())
        XCTAssertEqual(PrepareHintPlanRef.hold(.absent, goal: "g", sentPhone: nil), .failure(.init(check: nil)))
    }

    // MARK: Ordinary call only by tap, with the same id/hash/number

    func testOrdinaryCallUsesChosenPlanIdHashAndNumberOnlyOnTap() throws {
        let response = try plans([other(), stored()])
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let chosen = SelectedHintPlan(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone, goal: Self.goal)
        let ready = HintCallPreparation(number: Self.phone, goal: Self.goal, response: response, now: now, chosen: chosen)
        XCTAssertEqual(ready.parameters["HintPlanId"], Self.planId)
        XCTAssertEqual(ready.parameters["HintPlanHash"], Self.planHash)
        XCTAssertEqual(ready.goal, Self.goal)
        XCTAssertNil(ready.chosenPlanSkipped)
        XCTAssertEqual(ready.parameters["HintGoal"], Self.goal, "027: the chosen plan's own goal in the same request")
        // Another number at tap time: the chosen plan is never used for it.
        let elsewhere = HintCallPreparation(number: "+12025550199", goal: Self.goal, response: response, now: now, chosen: chosen)
        XCTAssertNotEqual(elsewhere.parameters["HintPlanId"], Self.planId)
        XCTAssertEqual(elsewhere.chosenPlanSkipped, "plan.targetMismatch")
        // Held in RAM only while it is the live goal; holding never dials.
        SessionStore.shared.chooseHintPlan(chosen)
        XCTAssertEqual(SessionStore.shared.peekChosenHintPlan(), chosen)
        XCTAssertEqual(SessionStore.shared.callGoal, Self.goal)
        SessionStore.shared.callGoal = "Другая цель"
        XCTAssertNil(SessionStore.shared.peekChosenHintPlan(), "a new goal drops the held plan")
        // The call path passes the held plan into the existing intent, only from the ordinary tap.
        let source = try String(contentsOfFile: sourcePath("TalkHint/Calls/CallManager.swift"), encoding: .utf8)
        XCTAssertTrue(source.contains("SessionStore.shared.peekChosenHintPlan()"))
        XCTAssertTrue(source.contains("chosen: chosen)"))
        let home = try String(contentsOfFile: sourcePath("TalkHint/UI/HomeViewController.swift"), encoding: .utf8)
        XCTAssertTrue(home.contains("PrepareViewController(targetPhone: PrepareHintPlanRef.e164(dialed))"))
        for file in ["TalkHint/UI/PrepareViewController.swift", "TalkHint/UI/PreparedHintPlansView.swift",
                     "TalkHint/Chat/ChatPlanPresentation.swift"] {
            let text = try String(contentsOfFile: sourcePath(file), encoding: .utf8)
            XCTAssertFalse(text.contains("startOutgoingCall"), "\(file) must never dial")
            XCTAssertFalse(text.contains("confirmChatPlan"), "\(file) must never confirm")
        }
    }

    func testWrongOrExpiredPlanAndListFailureNeverBlockTheCall() async throws {
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let chosen = SelectedHintPlan(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone, goal: Self.goal)
        for (name, response, rule) in [
            ("expired", try plans([stored(expires: "2020-01-01T00:00:00Z")]), "plan.expired"),
            ("absent", try plans([other()]), "plan.notFound"),
            ("changed", try plans([stored(hash: String(repeating: "cd", count: 32))]), "plan.hashMismatch"),
        ] {
            let fallback = HintCallPreparation(number: Self.phone, goal: Self.goal, response: response, now: now, chosen: chosen)
            XCTAssertEqual(fallback.chosenPlanSkipped, rule, name)
            // The held id/hash are never sent unchanged; 027: no other (changed/newer) plan is
            // substituted for the owner's choice either.
            XCTAssertNotEqual(fallback.parameters["HintPlanHash"], Self.planHash, name)
            XCTAssertNil(fallback.parameters["HintPlanId"], name)
            XCTAssertEqual(fallback.parameters["HintPrepared"], "1", "\(name): the ordinary call still goes ahead")
        }
        // The saved-plans list cannot be read: the call is prepared anyway (legacy goal path).
        let failing = APIClient(transport: { _ in throw URLError(.timedOut) }, tokenProvider: { "fixture-session" })
        let prepared = await failing.prepareHintCall(number: Self.phone, goal: Self.goal, chosen: chosen)
        XCTAssertEqual(prepared.parameters["HintPrepared"], "1")
        XCTAssertNil(prepared.parameters["HintPlanId"])
        XCTAssertEqual(prepared.parameters["HintGoal"], Self.goal)
        // 020/021 unchanged: a failed /start still places the call.
        let decision = await HintCallLaunch.decide(plan: HintLaunchPlan(provider: .liveHint, contractVersion: 1)) { _, _, _ in
            throw URLError(.notConnectedToInternet)
        }
        guard case .fallback = decision else { return XCTFail("a failed /start must fall back, not block") }
    }

    // MARK: Fixtures

    private final class PushSocket: CallHintSocket {
        var response: URLResponse?
        private var receiver: ((Result<URLSessionWebSocketTask.Message, Error>) -> Void)?
        private(set) var sent: [String] = []
        var sentObjects: [[String: Any]] {
            sent.compactMap { (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any] }
        }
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

    private func stream(_ socket: PushSocket) -> CallHintStream {
        CallHintStream(tokenProvider: { "fixture-session" }, socketFactory: { _ in socket })
    }

    /// Server proposes `goal`, the owner taps "✓ Всё верно"; returns the sent confirmation.
    private func confirm(_ prepare: PrepareViewController, _ socket: PushSocket, goal: String) async throws -> [String: Any] {
        socket.deliver(["type": "prepare_reply", "text": "Цель:", "proposedGoal": goal])
        try await waitUntil("goal proposal \(goal)") {
            self.all(prepare.view, PrepareGoalProposalView.self).contains { $0.buttons.superview != nil }
        }
        let card = try XCTUnwrap(all(prepare.view, PrepareGoalProposalView.self).last { $0.buttons.superview != nil })
        let before = socket.sent.count
        card.confirmButton.sendActions(for: .touchUpInside)
        XCTAssertEqual(socket.sent.count, before + 1)
        let sent = try XCTUnwrap(socket.sentObjects.last)
        XCTAssertEqual(sent["type"] as? String, "prepare_confirm_goal")
        XCTAssertEqual(sent["goal"] as? String, goal)
        return sent
    }

    private func opening(_ id: String, hintPlan: [String: Any]?) -> [String: Any] {
        var object: [String: Any] = ["type": "prepare_opening", "phraseEn": "Hi, my internet is down.",
                                     "translation": "Здравствуйте, у меня не работает интернет.", "clientMessageId": id]
        if let hintPlan { object["hintPlan"] = hintPlan }
        return object
    }

    private func openingCards(_ prepare: PrepareViewController) -> Int {
        all(prepare.view, UIView.self).filter { $0.accessibilityIdentifier == "card-opening-phrase" }.count
    }

    private func planDetails(phone: String?) -> [String: Any] {
        ["goal": Self.goal,
         "ownerFacts": ["Адрес: 1200 Main St, Apt 4", "Трак 52", "Договорились: $89 за выезд"],
         "sayAsk": ["When can the technician come?"],
         "expectedQuestions": [["q": "Цена?", "answer": "$89 за выезд"], ["q": "Время?", "answer": "Завтра 9–12"],
                               ["q": "Оплата?", "answer": "Картой при визите"]],
         "unknowns": ["Время визита техника"], "disclosurePolicy": ["allowed": ["Адрес"], "forbidden": ["SSN"]],
         "language": "en", "executor": "hint", "targetPhone": phone ?? NSNull(), "voicemail": "skip"]
    }

    private func savedHint() -> [String: Any] {
        ["planHash": Self.planHash, "status": "proposed", "plan": planDetails(phone: Self.phone),
         "result": ["id": Self.planId, "status": "pending", "expiresAt": "2036-11-03T00:00:00.000Z"]]
    }

    private func katya() -> [String: Any] {
        var plan = planDetails(phone: Self.phone); plan["executor"] = "secretary"
        return ["planHash": String(repeating: "c", count: 64), "status": "proposed", "plan": plan]
    }

    private func decodeAction(_ object: [String: Any]) throws -> ChatMessageAction {
        try JSONDecoder().decode(ChatMessageAction.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func stored(hash: String = planHash, phone: String = phone,
                        expires: String = "2036-11-03T00:00:00.000Z") -> [String: Any] {
        var plan = planDetails(phone: phone); plan["voicemail"] = nil
        return ["id": Self.planId, "planHash": hash, "createdAt": "2026-11-02T00:00:00.000Z", "expiresAt": expires,
                "plan": plan]
    }

    private func other() -> [String: Any] {
        var plan = planDetails(phone: "+12025550100"); plan["goal"] = "Другой план"; plan["voicemail"] = nil
        return ["id": "11111111-2222-4333-8444-555555555555", "planHash": String(repeating: "0", count: 64),
                "createdAt": "2026-11-02T00:00:00.000Z", "expiresAt": "2036-11-03T00:00:00.000Z", "plan": plan]
    }

    private func plans(_ items: [[String: Any]]) throws -> PreparedHintPlansResponse {
        try JSONDecoder().decode(PreparedHintPlansResponse.self, from: JSONSerialization.data(withJSONObject:
            ["serverTime": "2026-11-02T00:00:00.000Z", "plans": items]))
    }

    private func caseFrame() -> [String: Any] {
        ["type": "assistant.case.updated", "caseId": Self.messageId, "messageId": Self.messageId,
         "state": "ready", "generation": 1]
    }

    private func message(_ id: String, _ text: String, action: [String: Any]) -> [String: Any] {
        ["id": id, "conversationId": HintFoxFixture.conversation, "sequence": 1, "role": "assistant", "text": text,
         "status": "complete", "clientRequestId": "assistant-case:\(id)", "attachmentIds": [],
         "createdAt": "2026-12-01T10:01:00Z", "errorCode": NSNull(), "action": action]
    }

    private func running() async throws -> (HintFoxHarness, ChatViewController, FakeHintFoxSocket) {
        SessionStore.shared.chatVoicePersona = .hintFox
        let harness = HintFoxHarness()
        let chat = try makeChat(harness)
        try await waitUntil("chat loaded") { harness.server.count(self.messagesKey) >= 1 }
        await HintFoxHarness.settle()
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        try await waitUntil("HintFox available") { header.voiceAvailable }
        header.sendActions(for: .touchUpInside)
        try await waitUntil("HintFox socket") { !harness.sockets.isEmpty }
        let socket = try XCTUnwrap(harness.sockets.first)
        socket.open(); socket.server(HintFoxFixture.ready())
        XCTAssertTrue(chat.isHintFoxVoiceRunning)
        return (harness, chat, socket)
    }

    private func makeChat(_ harness: HintFoxHarness) throws -> ChatViewController {
        let suite = "HintFoxSavedPlanTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { defaults.removePersistentDomain(forName: suite) }
        let chat = ChatViewController(api: harness.apiClient, ownerId: "fixture", currentOwnerId: { "fixture" },
            draftStore: ChatOutbox(owner: "fixture", origin: "https://fixture.invalid", defaults: defaults))
        chat.hintFoxFixtureDependencies = harness.deps
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        previousWindow = previousWindow ?? scene.windows.first { $0.isKeyWindow }
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        windows.append(window)
        window.rootViewController = chat
        window.makeKeyAndVisible()
        return chat
    }

    private func waitUntil(_ what: String, timeout: TimeInterval = 5,
                           file: StaticString = #filePath, line: UInt = #line,
                           _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            guard Date() < deadline else {
                XCTFail("Timed out waiting for \(what)", file: file, line: line)
                throw URLError(.timedOut)
            }
            try await Task.sleep(nanoseconds: 2_000_000)
        }
    }
    private func all<T: UIView>(_ root: UIView, _ type: T.Type) -> [T] {
        ((root as? T).map { [$0] } ?? []) + root.subviews.flatMap { all($0, type) }
    }
    private func labels(_ root: UIView) -> [String] { all(root, UILabel.self).compactMap(\.text) }
    private func buttons(_ root: UIView) -> [UIButton] { all(root, UIButton.self) }
    private func identifiers(_ root: UIView) -> [String] { all(root, UIView.self).compactMap(\.accessibilityIdentifier) }
    private func view(_ chat: ChatViewController, _ id: String) -> UIView? {
        all(chat.view, UIView.self).first { $0.accessibilityIdentifier == id }
    }
    private func sourcePath(_ relative: String) -> String {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent(relative).path
    }
}
