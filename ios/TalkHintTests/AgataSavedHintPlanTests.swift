import XCTest
import UIKit
@testable import TalkHint

/// 027: the owner-confirmed Agata / text-chat Hint card (executor hint, status confirmed,
/// result {UUID, pending}) opens the SAME saved plan (navigation only); the explicit
/// "Use for the next call" holds that exact plan, sets its goal and puts ITS structured
/// targetPhone into the dialer; the ordinary Call tap re-checks it with a fresh GET and
/// sends To/HintGoal/HintPlanId/HintPlanHash together. Fixtures only: no network, Live,
/// Twilio, CallKit, microphone or speaker; no paid calls.
@MainActor
final class AgataSavedHintPlanTests: XCTestCase {
    private var windows: [UIWindow] = []
    private var previousWindow: UIWindow?
    private var savedPersona: ChatVoicePersona = .agata
    private var savedGoal = ""

    override func setUp() async throws {
        try await super.setUp()
        savedPersona = SessionStore.shared.chatVoicePersona
        savedGoal = SessionStore.shared.callGoal
        SessionStore.shared.chooseHintPlan(nil)
        SessionStore.shared.callGoal = ""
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
        try await super.tearDown()
    }

    private static let planId = "7d1e2f3a-4b5c-4d6e-8f7a-9b0c1d2e3f4a"
    private static let planHash = String(repeating: "ef", count: 32)
    private static let phone = "+12025550173"
    private static let otherPhone = "+12025550188"
    private static let messageId = "8a9b0c1d-2e3f-4a5b-8c6d-7e8f9a0b1c2d"
    private static let goal = "Записать Mint на ремонт интернета"
    private static let newerId = "99999999-8888-4777-8666-555555555555"
    private var messagesKey: String { "GET /api/chat-v1/conversations/\(HintFoxFixture.conversation)/messages" }

    // MARK: 1. Confirmed Agata card → the same stored plan (navigation only)

    func testConfirmedAgataCardOpensSameSavedPlanAlsoAfterHistoryReload() async throws {
        SessionStore.shared.chatVoicePersona = .agata
        let harness = HintFoxHarness()
        // The owner's later voice/text "да" is not an approval of anything by itself.
        harness.server.messages = [message(Self.messageId, 1, "assistant", "План сохранён.", action: confirmedHint()),
                                   message(UUID().uuidString.lowercased(), 2, "user", "да", action: nil)]
        for round in ["first open", "history reload"] {
            let chat = try makeChat(harness)
            let open = "chat-plan-open-saved-\(Self.messageId)"
            try await waitUntil("\(round): saved Hint card") { self.view(chat, open) != nil }
            await HintFoxHarness.settle()
            let postsBefore = harness.server.keys.filter { $0.hasPrefix("POST") }
            XCTAssertNil(view(chat, "chat-plan-action-\(Self.messageId)"), "\(round): no second save button")
            let text = labels(chat.view).joined(separator: "\n")
            XCTAssertTrue(text.contains(Self.goal), round)
            XCTAssertTrue(text.contains(Self.phone), round)
            let button = try XCTUnwrap(view(chat, open) as? UIButton)
            XCTAssertTrue(button.isEnabled, round)
            XCTAssertEqual(button.title(for: .normal), NSLocalizedString("chat.plan.openSavedHint", comment: ""))
            XCTAssertNil(SessionStore.shared.peekChosenHintPlan(), "\(round): rendering never picks a plan")
            var opened: [PrepareViewController] = []
            chat.openSavedHintPlanFixture = { opened.append($0) }
            button.sendActions(for: .touchUpInside)
            let prepare = try XCTUnwrap(opened.first, round)
            XCTAssertEqual(opened.count, 1, round)
            XCTAssertEqual(prepare.focusPlan,
                           PrepareHintPlanRef(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone), round)
            XCTAssertEqual(prepare.targetPhone, Self.phone, "\(round): the card's structured targetPhone")
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.server.keys.filter { $0.hasPrefix("POST") }, postsBefore,
                           "\(round): no confirm-plan, no second save, no start")
            XCTAssertNil(chat.presentedViewController, "\(round): no alert, no review")
            XCTAssertNil(SessionStore.shared.peekChosenHintPlan(), "\(round): navigation alone never picks or dials")
            XCTAssertTrue(SessionStore.shared.callGoal.isEmpty, "\(round): no goal set by opening")
        }
    }

    func testUnconfirmedCardKeepsConfirmButtonAndHintFoxPathUnchanged() async throws {
        SessionStore.shared.chatVoicePersona = .agata
        let harness = HintFoxHarness()
        let proposedId = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e"
        harness.server.messages = [message(proposedId, 1, "assistant", "Проверь план.", action: proposedHint())]
        let chat = try makeChat(harness)
        try await waitUntil("proposed card") { self.view(chat, "chat-plan-action-\(proposedId)") != nil }
        await HintFoxHarness.settle()
        XCTAssertNil(view(chat, "chat-plan-open-saved-\(proposedId)"), "not stored yet: the ordinary confirm button")
        let action = try XCTUnwrap(view(chat, "chat-plan-action-\(proposedId)") as? UIButton)
        XCTAssertEqual(action.title(for: .normal), NSLocalizedString("chat.plan.saveHint", comment: ""))
        XCTAssertFalse(harness.server.keys.contains { $0.hasPrefix("POST") }, "rendering never confirms")
        XCTAssertNil(SessionStore.shared.peekChosenHintPlan())

        // Classification: only an owner-confirmed card with a stored pending UUID plan.
        XCTAssertTrue(try decodeAction(confirmedHint()).isConfirmedSavedHintPlan)
        XCTAssertTrue(try decodeAction(confirmedHint()).isSavedHintPlan)
        XCTAssertFalse(try decodeAction(confirmedHint()).isSavedHintFoxPlan, "025 HintFox rule unchanged")
        XCTAssertFalse(try decodeAction(proposedHint()).isSavedHintPlan)
        var hintFox = confirmedHint(); hintFox["status"] = "proposed"
        XCTAssertTrue(try decodeAction(hintFox).isSavedHintFoxPlan, "025 proposed+pending still opens the plan")
        XCTAssertTrue(try decodeAction(hintFox).isSavedHintPlan)
        var noResult = confirmedHint(); noResult["result"] = NSNull()
        var consumed = confirmedHint(); consumed["result"] = ["id": Self.planId, "status": "consumed"]
        var badId = confirmedHint(); badId["result"] = ["id": "plan-1", "status": "pending"]
        var secretary = confirmedHint()
        var plan = planDetails(phone: Self.phone); plan["executor"] = "secretary"; secretary["plan"] = plan
        for (name, object) in [("no result", noResult), ("consumed", consumed), ("bad id", badId), ("secretary", secretary)] {
            XCTAssertFalse(try decodeAction(object).isSavedHintPlan, name)
            XCTAssertNil(try decodeAction(object).savedHintPlanFocus, name)
        }
        // Confirmed but nothing stored (old server): the previous disabled "saved" state.
        let oldId = "2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f"
        harness.server.messages = [message(oldId, 1, "assistant", "Сохранено.", action: noResult)]
        let reloaded = try makeChat(harness)
        try await waitUntil("confirmed card without stored plan") { self.view(reloaded, "chat-plan-action-\(oldId)") != nil }
        let saved = try XCTUnwrap(view(reloaded, "chat-plan-action-\(oldId)") as? UIButton)
        XCTAssertEqual(saved.title(for: .normal), NSLocalizedString("chat.plan.saved", comment: ""))
        XCTAssertFalse(saved.isEnabled)
        XCTAssertNil(view(reloaded, "chat-plan-open-saved-\(oldId)"))
    }

    // MARK: 2/3. Highlight the same plan; explicit pick fills the dialer with ITS number

    func testExplicitUseHoldsExactPlanGoalAndPutsItsTargetPhoneInDialer() async throws {
        var loads = 0
        let response = try plans([newer(), stored(), stored(id: "44444444-3333-4222-8111-000000000000",
                                                         hash: String(repeating: "12", count: 32), phone: nil,
                                                         goal: "План без номера")])
        let prepare = PrepareViewController(mode: .hint, targetPhone: Self.phone,
            focusPlan: PrepareHintPlanRef(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone),
            stream: CallHintStream(tokenProvider: { "fixture-session" }, socketFactory: { _ in IdleSocket() }),
            loadPlans: { loads += 1; return response })
        let home = HomeViewController(mode: .hint)
        let translator = HomeViewController(mode: .translator)
        home.loadViewIfNeeded(); translator.loadViewIfNeeded()
        prepare.loadViewIfNeeded()
        prepare.savedPlansView.refresh() // what viewWillAppear does on screen
        let use = "button-prepare-saved-use-\(Self.planId)"
        try await waitUntil("saved list") { self.identifiers(prepare.view).contains(use) }
        // The chat's plan is highlighted and first, even though a newer pending plan for the
        // same number exists; showing is not picking.
        let cards = identifiers(prepare.view).filter { $0.hasPrefix("prepare-saved-plan-") }
        XCTAssertEqual(cards.first, "prepare-saved-plan-\(Self.planId)")
        XCTAssertTrue(identifiers(prepare.view).contains("text-prepare-saved-focused"))
        XCTAssertNil(SessionStore.shared.peekChosenHintPlan())
        XCTAssertEqual(home.dialedForTests, "")

        try XCTUnwrap(buttons(prepare.view).first { $0.accessibilityIdentifier == use }).sendActions(for: .touchUpInside)
        XCTAssertEqual(SessionStore.shared.peekChosenHintPlan(),
                       SelectedHintPlan(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone, goal: Self.goal))
        XCTAssertEqual(SessionStore.shared.callGoal, Self.goal)
        XCTAssertEqual(home.dialedForTests, Self.phone, "ITS structured targetPhone in the dialer")
        XCTAssertEqual(translator.dialedForTests, "", "other call screens untouched")
        XCTAssertEqual(loads, 1, "a pick is not a new request")
        XCTAssertNil(prepare.presentedViewController)
        // A Home created later (tab not loaded yet) shows the same pick once it appears.
        let late = HomeViewController(mode: .hint)
        late.loadViewIfNeeded(); late.applyChosenHintPlanNumber()
        XCTAssertEqual(late.dialedForTests, Self.phone)

        // A plan without targetPhone is held, but nothing is put into the dialer.
        let unbound = "button-prepare-saved-use-44444444-3333-4222-8111-000000000000"
        try XCTUnwrap(buttons(prepare.view).first { $0.accessibilityIdentifier == unbound }).sendActions(for: .touchUpInside)
        XCTAssertNil(SessionStore.shared.peekChosenHintPlan()?.targetPhone)
        XCTAssertNil(SessionStore.shared.pendingHintDial(after: 0))
        XCTAssertEqual(home.dialedForTests, Self.phone, "unchanged: no number from text/facts/profile")
        prepare.savedPlansView.stopLoading()
        prepare.streamForTests.disconnect()
    }

    // MARK: 4. Ordinary Call → prepareHintCall → one request with To/HintGoal/HintPlanId/HintPlanHash

    func testOrdinaryCallSendsSameToGoalIdHashInOneRequest() async throws {
        let body = try JSONSerialization.data(withJSONObject: ["serverTime": "2026-11-02T00:00:00.000Z",
                                                               "plans": [newer(), stored()]])
        var requests: [URLRequest] = []
        let api = APIClient(transport: { request in
            requests.append(request)
            return (body, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "fixture-session" })
        let chosen = SelectedHintPlan(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone, goal: Self.goal)
        let prepared = await api.prepareHintCall(number: Self.phone, goal: Self.goal, chosen: chosen)
        var params = CallManager.connectParameters(to: Self.phone, mode: .hint)
        params.merge(prepared.parameters) { _, selected in selected }
        XCTAssertEqual(params["To"], Self.phone)
        XCTAssertEqual(params["HintPrepared"], "1")
        XCTAssertEqual(params["HintPlanId"], Self.planId, "the chosen plan beats a newer pending plan of the same number")
        XCTAssertEqual(params["HintPlanHash"], Self.planHash)
        XCTAssertEqual(params["HintGoal"], Self.goal, "goal of the SAME plan")
        XCTAssertNil(params["HintOpening"])
        XCTAssertNil(prepared.chosenPlanSkipped)
        XCTAssertEqual(prepared.goal, Self.goal)
        XCTAssertEqual(requests.map { "\($0.httpMethod ?? "") \($0.url?.path ?? "")" }, ["GET /api/prepare/hint-plans"],
                       "one fresh GET; nothing else, no retry")
        XCTAssertEqual(requests.first?.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-session")

        // A goal the server could not match exactly (would be truncated) is omitted, never cut.
        let long = String(repeating: "Очень длинная цель ", count: 12)
        let longPlan = try plans([stored(goal: long)])
        let chosenLong = SelectedHintPlan(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone, goal: long)
        let bounded = HintCallPreparation(number: Self.phone, goal: long, response: longPlan, chosen: chosenLong)
        XCTAssertEqual(bounded.parameters["HintPlanId"], Self.planId)
        XCTAssertEqual(bounded.parameters["HintPlanHash"], Self.planHash)
        XCTAssertNil(bounded.parameters["HintGoal"])

        // The call path: the binding is released for a foreign To before the goal is snapshot.
        let source = try String(contentsOfFile: sourcePath("TalkHint/Calls/CallManager.swift"), encoding: .utf8)
        let release = try XCTUnwrap(source.range(of: "SessionStore.shared.releaseChosenHintPlan(unlessBoundTo: number)"))
        let snapshot = try XCTUnwrap(source.range(of: "sessions[uuid]?.hintGoal = mode == .hint ? SessionStore.shared.callGoal"))
        XCTAssertLessThan(release.lowerBound, snapshot.lowerBound)
    }

    // MARK: 5. Mismatches are never substituted

    func testChosenPlanIsNeverReplacedAndMismatchesFallBackToAPlainCall() throws {
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let chosen = SelectedHintPlan(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone, goal: Self.goal)
        // Two plans, different numbers: exactly the chosen one.
        let two = HintCallPreparation(number: Self.phone, goal: Self.goal,
                                      response: try plans([stored(id: Self.newerId, hash: String(repeating: "34", count: 32),
                                                                  phone: Self.otherPhone), stored()]), now: now, chosen: chosen)
        XCTAssertEqual(two.parameters["HintPlanId"], Self.planId)
        // Same number, other hash / expired / consumed (absent): no other plan is substituted,
        // even a newer one with the same goal and number; the call still goes ahead.
        let sameGoalNewer = stored(id: Self.newerId, hash: String(repeating: "56", count: 32))
        for (name, items, rule) in [
            ("hash", [sameGoalNewer, stored(hash: String(repeating: "cd", count: 32))], "plan.hashMismatch"),
            ("expired", [sameGoalNewer, stored(expires: "2020-01-01T00:00:00Z")], "plan.expired"),
            ("consumed", [sameGoalNewer], "plan.notFound"),
        ] {
            let call = HintCallPreparation(number: Self.phone, goal: Self.goal, response: try plans(items), now: now, chosen: chosen)
            XCTAssertEqual(call.chosenPlanSkipped, rule, name)
            XCTAssertNil(call.parameters["HintPlanId"], name)
            XCTAssertNil(call.parameters["HintPlanHash"], name)
            XCTAssertEqual(call.parameters["HintPrepared"], "1", "\(name): not blocked")
            XCTAssertEqual(call.parameters["HintGoal"], Self.goal, "\(name): the owner's goal for this same number")
        }
        // Server now lists another targetPhone for the same id/hash, or the owner dials another
        // number: neither the plan nor the goal that came only from it goes to that number.
        for (name, number, items) in [
            ("server target changed", Self.phone, [stored(phone: Self.otherPhone)]),
            ("other To", Self.otherPhone, [stored(), stored(id: Self.newerId, hash: String(repeating: "78", count: 32),
                                                            phone: Self.otherPhone)]),
        ] {
            let call = HintCallPreparation(number: number, goal: Self.goal, response: try plans(items), now: now, chosen: chosen)
            XCTAssertEqual(call.chosenPlanSkipped, "plan.targetMismatch", name)
            XCTAssertNil(call.parameters["HintPlanId"], name)
            XCTAssertNil(call.parameters["HintGoal"], name)
            XCTAssertNil(call.parameters["HintOpening"], name)
            XCTAssertEqual(call.goal, "", name)
            XCTAssertEqual(call.parameters["HintPrepared"], "1", name)
        }
        // Without an owner choice the existing 012 selection is unchanged.
        let ordinary = HintCallPreparation(number: Self.phone, goal: "", response: try plans([stored()]), now: now)
        XCTAssertEqual(ordinary.parameters["HintPlanId"], Self.planId)
    }

    // MARK: 4. Changing To after the pick

    func testNumberChangeReleasesPlanAndPlanOnlyGoalButKeepsIndependentGoal() {
        let plan = SelectedHintPlan(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone, goal: Self.goal)
        let home = HomeViewController(mode: .hint)
        home.loadViewIfNeeded()
        SessionStore.shared.useHintPlanForNextCall(plan)
        XCTAssertEqual(home.dialedForTests, Self.phone)
        home.setDialedForTests(Self.phone) // same number: kept
        XCTAssertEqual(SessionStore.shared.peekChosenHintPlan(), plan)
        home.setDialedForTests(Self.otherPhone)
        XCTAssertNil(SessionStore.shared.peekChosenHintPlan(), "the binding never moves to a foreign number")
        XCTAssertEqual(SessionStore.shared.callGoal, "", "the goal came only from the plan")
        home.setDialedForTests(Self.phone)
        XCTAssertNil(SessionStore.shared.peekChosenHintPlan(), "no silent re-pick")

        // An independent goal (set before the pick, or by hand after it) is never erased.
        SessionStore.shared.callGoal = Self.goal
        SessionStore.shared.useHintPlanForNextCall(plan)
        SessionStore.shared.releaseChosenHintPlan(unlessBoundTo: Self.otherPhone)
        XCTAssertNil(SessionStore.shared.peekChosenHintPlan())
        XCTAssertEqual(SessionStore.shared.callGoal, Self.goal)
        SessionStore.shared.callGoal = ""
        SessionStore.shared.useHintPlanForNextCall(plan)
        SessionStore.shared.callGoal = "Ручная цель"
        SessionStore.shared.releaseChosenHintPlan(unlessBoundTo: Self.otherPhone)
        XCTAssertEqual(SessionStore.shared.callGoal, "Ручная цель")
        // An incomplete number also releases a bound plan; an unbound (025) plan stays.
        SessionStore.shared.callGoal = ""
        SessionStore.shared.useHintPlanForNextCall(plan)
        SessionStore.shared.releaseChosenHintPlan(unlessBoundTo: nil)
        XCTAssertNil(SessionStore.shared.peekChosenHintPlan())
        let unbound = SelectedHintPlan(id: Self.planId, planHash: Self.planHash, targetPhone: nil, goal: Self.goal)
        SessionStore.shared.chooseHintPlan(unbound)
        SessionStore.shared.releaseChosenHintPlan(unlessBoundTo: Self.otherPhone)
        XCTAssertEqual(SessionStore.shared.peekChosenHintPlan(), unbound)
    }

    // MARK: 5. Errors never block, never retry, log rule names only

    func testListOrStartFailureNeverBlocksOrRetriesAndLogsRuleNamesOnly() async throws {
        var attempts = 0
        let failing = APIClient(transport: { _ in attempts += 1; throw URLError(.timedOut) },
                                tokenProvider: { "fixture-session" })
        let chosen = SelectedHintPlan(id: Self.planId, planHash: Self.planHash, targetPhone: Self.phone, goal: Self.goal)
        let prepared = await failing.prepareHintCall(number: Self.phone, goal: Self.goal, chosen: chosen)
        XCTAssertEqual(attempts, 1, "no automatic retry")
        XCTAssertEqual(prepared.parameters["HintPrepared"], "1")
        XCTAssertNil(prepared.parameters["HintPlanId"])
        XCTAssertEqual(prepared.parameters["HintGoal"], Self.goal)
        let decision = await HintCallLaunch.decide(plan: HintLaunchPlan(provider: .liveHint, contractVersion: 1)) { _, _, _ in
            throw URLError(.notConnectedToInternet)
        }
        guard case .fallback = decision else { return XCTFail("a failed /start must fall back, not block") }

        // Diagnostics: only the rule names, through the private os.Logger.
        let preparation = try String(contentsOfFile: sourcePath("TalkHint/Networking/PreparedHintPlan.swift"), encoding: .utf8)
        for rule in ["plan.targetMismatch", "plan.hashMismatch", "plan.expired"] {
            XCTAssertTrue(preparation.contains("\"\(rule)\""), rule)
        }
        let client = try String(contentsOfFile: sourcePath("TalkHint/Networking/APIClient.swift"), encoding: .utf8)
        XCTAssertTrue(client.contains("HintCallLaunch.logPlan(\"plan.listUnavailable\")"))
        let store = try String(contentsOfFile: sourcePath("TalkHint/Auth/SessionStore.swift"), encoding: .utf8)
        XCTAssertTrue(store.contains("HintCallLaunch.logPlan(\"plan.targetMismatch\")"))
        for file in ["TalkHint/Auth/SessionStore.swift", "TalkHint/Networking/APIClient.swift",
                     "TalkHint/UI/HomeViewController.swift", "TalkHint/UI/PrepareViewController.swift"] {
            let text = try String(contentsOfFile: sourcePath(file), encoding: .utf8)
            XCTAssertNil(text.range(of: #"logPlan\([^)]*\\\("#, options: .regularExpression), "\(file): no interpolated values")
        }
        // Prepare / list / chat card never dial, confirm or start.
        for file in ["TalkHint/UI/PrepareViewController.swift", "TalkHint/UI/PreparedHintPlansView.swift",
                     "TalkHint/Chat/ChatPlanPresentation.swift"] {
            let text = try String(contentsOfFile: sourcePath(file), encoding: .utf8)
            XCTAssertFalse(text.contains("startOutgoingCall"), file)
            XCTAssertFalse(text.contains("confirmChatPlan"), file)
            XCTAssertFalse(text.contains("startHintProvider"), file)
        }
        let home = try String(contentsOfFile: sourcePath("TalkHint/UI/HomeViewController.swift"), encoding: .utf8)
        let apply = try XCTUnwrap(home.range(of: "func applyChosenHintPlanNumber()"))
        let body = String(home[apply.upperBound...].prefix(600))
        XCTAssertFalse(body.contains("startCall") || body.contains("startOutgoingCall"), "picking never dials")
    }

    // MARK: Fixtures

    private final class IdleSocket: CallHintSocket {
        var response: URLResponse?
        func resume() {}
        func cancel() {}
        func receive(completionHandler: @escaping (Result<URLSessionWebSocketTask.Message, Error>) -> Void) {}
        func send(_ message: URLSessionWebSocketTask.Message, completionHandler: @escaping (Error?) -> Void) {
            completionHandler(nil)
        }
    }

    private func planDetails(phone: String?, goal: String = goal) -> [String: Any] {
        ["goal": goal,
         "ownerFacts": ["Адрес: 1200 Main St, Apt 4", "Мой номер: +12025550111"],
         "sayAsk": ["When can the technician come?"],
         "expectedQuestions": [["q": "Цена?", "answer": "$89 за выезд"]],
         "unknowns": ["Время визита"], "disclosurePolicy": ["allowed": ["Адрес"], "forbidden": ["SSN"]],
         "language": "en", "executor": "hint", "targetPhone": phone ?? NSNull(), "voicemail": "skip"]
    }

    private func confirmedHint() -> [String: Any] {
        ["planHash": Self.planHash, "status": "confirmed", "plan": planDetails(phone: Self.phone),
         "result": ["id": Self.planId, "status": "pending", "expiresAt": "2036-11-03T00:00:00.000Z"]]
    }

    private func proposedHint() -> [String: Any] {
        ["planHash": Self.planHash, "status": "proposed", "plan": planDetails(phone: Self.phone)]
    }

    private func decodeAction(_ object: [String: Any]) throws -> ChatMessageAction {
        try JSONDecoder().decode(ChatMessageAction.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func stored(id: String = planId, hash: String = planHash, phone: String? = phone,
                        goal: String = goal, expires: String = "2036-11-03T00:00:00.000Z") -> [String: Any] {
        var plan = planDetails(phone: phone, goal: goal); plan["voicemail"] = nil
        return ["id": id, "planHash": hash, "createdAt": "2026-11-02T00:00:00.000Z", "expiresAt": expires, "plan": plan]
    }

    /// A newer pending plan for the SAME number (another questionnaire).
    private func newer() -> [String: Any] {
        var item = stored(id: Self.newerId, hash: String(repeating: "90", count: 32), goal: "Другой опросник")
        item["createdAt"] = "2026-11-02T01:00:00.000Z"
        return item
    }

    private func plans(_ items: [[String: Any]]) throws -> PreparedHintPlansResponse {
        try JSONDecoder().decode(PreparedHintPlansResponse.self, from: JSONSerialization.data(withJSONObject:
            ["serverTime": "2026-11-02T00:00:00.000Z", "plans": items]))
    }

    private func message(_ id: String, _ sequence: Int, _ role: String, _ text: String,
                         action: [String: Any]?) -> [String: Any] {
        ["id": id, "conversationId": HintFoxFixture.conversation, "sequence": sequence, "role": role, "text": text,
         "status": "complete", "clientRequestId": "fixture:\(id)", "attachmentIds": [],
         "createdAt": "2026-12-07T10:0\(sequence):00Z", "errorCode": NSNull(), "action": action ?? NSNull()]
    }

    private func makeChat(_ harness: HintFoxHarness) throws -> ChatViewController {
        let suite = "AgataSavedHintPlanTests.\(UUID().uuidString)"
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
