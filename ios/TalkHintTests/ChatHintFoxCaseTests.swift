import XCTest
import UIKit
@testable import TalkHint

/// 024: `assistant.case.updated` re-reads the open chat through the normal authenticated
/// history API and shows the existing card renderer — no auto-Start, no second TTS, no voice
/// caption. Fixtures only: no network, Live, microphone or speaker.
@MainActor
final class ChatHintFoxCaseTests: XCTestCase {
    private var windows: [UIWindow] = []
    private var previousWindow: UIWindow?
    private var savedPersona: ChatVoicePersona = .agata

    override func setUp() async throws {
        try await super.setUp()
        savedPersona = SessionStore.shared.chatVoicePersona
    }
    override func tearDown() async throws {
        SessionStore.shared.chatVoicePersona = savedPersona
        windows.forEach { $0.isHidden = true; $0.rootViewController = nil }
        windows = []
        previousWindow?.makeKey()
        previousWindow = nil
        await HintFoxHarness.settle(3)
        XCTAssertNil(ChatAudioOwnership.shared.owner, "a fixture leaked an audio lease")
        try await super.tearDown()
    }

    private static let caseId = "3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f"
    private var messagesKey: String { "GET /api/chat-v1/conversations/\(HintFoxFixture.conversation)/messages" }

    private func frame(caseId: String = caseId, messageId: String = caseId, state: String = "ready",
                       generation: Any = 1) -> [String: Any] {
        ["type": "assistant.case.updated", "caseId": caseId, "messageId": messageId, "state": state,
         "generation": generation]
    }

    // MARK: Pure checks

    func testCaseFrameValidationNamesRuleAndNeverReadsPayloadOwner() {
        for state in ["ready", "needs_input", "failed", "cancelled"] {
            XCTAssertNil(ChatHintFoxFrameCheck.caseUpdated(frame(state: state)), state)
        }
        let broken: [([String: Any], String)] = [
            (frame(caseId: "not-a-uuid"), "case.caseId"),
            (frame(messageId: "x"), "case.messageId"),
            (frame(state: "done"), "case.state"),
            (frame(generation: 0), "case.generation"),
            (frame(generation: -1), "case.generation"),
            (frame(generation: "1"), "case.generation"),
            (frame(generation: true), "case.generation"),
            (frame(generation: 1.5), "case.generation"),
        ]
        for (object, rule) in broken {
            XCTAssertEqual(ChatHintFoxFrameCheck.caseUpdated(object), rule, "\(object)")
            XCTAssertNil(ChatHintFoxFrameCheck.caseUpdate(object, conversationId: HintFoxFixture.conversation))
        }
        // userId / conversationId in the payload are never read: the socket context names the chat.
        var foreign = frame()
        foreign["userId"] = "someone-else"
        foreign["conversationId"] = "11111111-2222-4333-8444-555555555555"
        let update = try? XCTUnwrap(ChatHintFoxFrameCheck.caseUpdate(foreign, conversationId: HintFoxFixture.conversation))
        XCTAssertEqual(update?.conversationId, HintFoxFixture.conversation)
        XCTAssertEqual(update?.messageId, Self.caseId)
        XCTAssertNil(ChatHintFoxFrameCheck.caseUpdate(frame(), conversationId: "not-a-conversation"))
    }

    func testTrackerSkipsDuplicateAndOlderGenerationAndRetriesAfterFailure() {
        func update(_ generation: Int, _ id: String = Self.caseId) -> ChatHintFoxCaseUpdate {
            ChatHintFoxCaseUpdate(caseId: id, messageId: id, state: "ready", generation: generation,
                                  conversationId: HintFoxFixture.conversation)
        }
        var tracker = ChatHintFoxCaseTracker()
        guard case .refresh(let first) = tracker.accept(update(1)) else { return XCTFail("gen 1 refreshes") }
        XCTAssertEqual(tracker.accept(update(1)), .duplicate, "in-flight repeat")
        // A newer generation while gen 1 is still loading: gen 1's late answer is superseded.
        guard case .refresh(let second) = tracker.accept(update(2)) else { return XCTFail("gen 2 refreshes") }
        XCTAssertFalse(tracker.isLatest(first))
        XCTAssertTrue(tracker.isLatest(second))
        tracker.finished(update(1), success: true)
        tracker.finished(update(2), success: true)
        XCTAssertEqual(tracker.accept(update(2)), .duplicate)
        XCTAssertEqual(tracker.accept(update(1)), .stale)
        // A failed load may be retried with the same generation.
        guard case .refresh = tracker.accept(update(3)) else { return XCTFail("gen 3 refreshes") }
        tracker.finished(update(3), success: false)
        guard case .refresh = tracker.accept(update(3)) else { return XCTFail("retry after failure") }
        tracker.finished(update(3), success: true)
        XCTAssertEqual(tracker.accept(update(3)), .duplicate)
        // Another case is independent; another conversation forgets everything.
        guard case .refresh = tracker.accept(update(1, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee")) else { return XCTFail() }
        tracker.reset()
        guard case .refresh = tracker.accept(update(1)) else { return XCTFail("reset clears generations") }
    }

    // MARK: Through the chat

    func testReadyCaseRefreshesExistingMessageAndShowsCardWithoutAutoStart() async throws {
        // The accepted message is already on screen from the ordinary history load.
        let (harness, chat, socket) = try await running(initial: [message(Self.caseId, 1, "Дело принято, результат пока не готов.")])
        try await waitUntil("accepted message") { self.texts(chat).contains("Дело принято, результат пока не готов.") }
        let before = harness.server.count(messagesKey)
        let sentBefore = socket.sent.count
        let postsBefore = harness.server.keys.filter { $0.hasPrefix("POST") }
        harness.server.messages = [message(Self.caseId, 1, "Карточка Кате готова. Проверь её в чате.", action: katya())]
        socket.server(frame())
        try await waitUntil("card after ready") { self.view(chat, "chat-plan-action-\(Self.caseId)") != nil }
        XCTAssertEqual(harness.server.count(messagesKey), before + 1, "exactly one history read")
        XCTAssertEqual(texts(chat), ["Карточка Кате готова. Проверь её в чате."], "same bubble, replaced in place")
        XCTAssertEqual(all(chat.view, UIButton.self).filter { $0.accessibilityIdentifier == "chat-plan-action-\(Self.caseId)" }.count, 1)
        XCTAssertEqual(harness.server.keys.filter { $0.hasPrefix("POST") }, postsBefore,
                       "no confirm-plan / no POST: \(harness.server.keys)")
        XCTAssertNil(chat.presentedViewController, "no alert, no auto-Start")
        XCTAssertNil(view(chat, "chat-hintfox-note-\(Self.caseId)"), "not a voice line")
        XCTAssertNil(view(chat, "chat-hintfox-voice-icon-\(Self.caseId)"))
        XCTAssertEqual(socket.sent.count, sentBefore, "nothing is sent to the socket (no client speech)")
        XCTAssertTrue(chat.isHintFoxVoiceRunning, "ready / epoch / socket untouched")
        XCTAssertFalse(socket.closed)
        // Duplicate: no second read, no second card.
        socket.server(frame())
        await HintFoxHarness.settle()
        XCTAssertEqual(harness.server.count(messagesKey), before + 1)
        XCTAssertTrue(harness.stageLog.entries.contains { $0.stage == "case.skipped" && $0.detail.contains("case.duplicate") })
        // needs_input (gen 2) shows the question; an older gen 1 afterwards is skipped.
        harness.server.messages = [message(Self.caseId, 1, "Какой номер у адресата?")]
        socket.server(frame(state: "needs_input", generation: 2))
        try await waitUntil("question") { self.texts(chat) == ["Какой номер у адресата?"] }
        socket.server(frame(generation: 1))
        await HintFoxHarness.settle()
        XCTAssertTrue(harness.stageLog.entries.contains { $0.detail.contains("case.staleGeneration") })
        XCTAssertEqual(texts(chat), ["Какой номер у адресата?"])
        for (generation, state, text) in [(3, "failed", "Подготовка не завершена. Звонок не запускался."),
                                          (4, "cancelled", "Дело отменено.")] {
            harness.server.messages = [message(Self.caseId, 1, text)]
            socket.server(frame(state: state, generation: generation))
            try await waitUntil(state) { self.texts(chat) == [text] }
        }
        XCTAssertNil(chat.presentedViewController)
        chat.hintFoxVoiceForTests.stop(reason: "user")
    }

    func testBrokenFramesAreLoggedSkippedAndVoiceContinues() async throws {
        let (harness, chat, socket) = try await running()
        let before = harness.server.count(messagesKey)
        let broken: [[String: Any]] = [frame(caseId: "x"), frame(messageId: "y"), frame(state: "done"),
                                       frame(generation: 0), frame(generation: "2"), frame(generation: true)]
        for object in broken { socket.server(object) }
        await HintFoxHarness.settle()
        let violations = harness.stageLog.entries.filter {
            $0.stage == "protocol.violation" && $0.detail.contains("type=assistant.case.updated") && $0.detail.contains("skipped")
        }
        XCTAssertEqual(violations.count, broken.count)
        XCTAssertEqual(harness.server.count(messagesKey), before, "no read for a broken frame")
        XCTAssertNil(chat.presentedViewController, "no alert")
        XCTAssertTrue(chat.isHintFoxVoiceRunning, "no stop")
        XCTAssertFalse(socket.closed)
        // The next audio frame still plays.
        let audio = try XCTUnwrap(harness.audios.first)
        let enqueued = audio.enqueued
        socket.server(["type": "audio.delta", "seq": 1, "epoch": 0, "audio": HintFoxFixture.pcm(1200).base64EncodedString()])
        XCTAssertEqual(audio.enqueued, enqueued + 1)
        // And the next valid frame shows the card.
        harness.server.messages = [message(Self.caseId, 1, "Карточка готова.", action: katya())]
        socket.server(frame())
        try await waitUntil("card after valid frame") { self.view(chat, "chat-plan-action-\(Self.caseId)") != nil }
        chat.hintFoxVoiceForTests.stop(reason: "user")
    }

    func testForeignMessageAndRefreshErrorsAreSkippedAndRepeatRetries() async throws {
        let (harness, chat, socket) = try await running()
        let foreignId = "99999999-8888-4777-8666-555555555555"
        let singleKey = "GET /api/chat-v1/conversations/\(HintFoxFixture.conversation)/messages/\(foreignId)"
        var foreign = message(foreignId, 9, "Чужое сообщение", action: katya())
        foreign["conversationId"] = "11111111-2222-4333-8444-555555555555"
        harness.server.respond(singleKey, 200, ["message": foreign])
        socket.server(frame(caseId: foreignId, messageId: foreignId))
        try await waitUntil("foreign skipped") {
            harness.stageLog.entries.contains { $0.detail.contains("case.foreignMessage") }
        }
        XCTAssertFalse(texts(chat).contains("Чужое сообщение"))
        XCTAssertNil(view(chat, "chat-plan-action-\(foreignId)"))
        // A history error is logged only; the voice keeps going, no network error over its status.
        harness.server.respond(messagesKey, 500, ["error": "UNAVAILABLE"])
        socket.server(frame())
        try await waitUntil("refresh failure logged") {
            harness.stageLog.entries.contains { $0.stage == "case.refresh.failed" }
        }
        XCTAssertNil(chat.presentedViewController, "no alert")
        XCTAssertTrue(chat.isHintFoxVoiceRunning)
        XCTAssertFalse(socket.closed)
        XCTAssertFalse(chat.view.flatSubviews().compactMap { $0 as? UILabel }
            .contains { $0.text == NSLocalizedString("chat.error.network", comment: "") })
        // Repeat of the same generation retries and shows the card exactly once.
        harness.server.respond(messagesKey, 200, ["messages": [message(Self.caseId, 1, "Карточка готова.", action: katya())],
                                                  "hasMore": false])
        socket.server(frame())
        try await waitUntil("card after retry") { self.view(chat, "chat-plan-action-\(Self.caseId)") != nil }
        XCTAssertEqual(all(chat.view, UIButton.self).filter { $0.accessibilityIdentifier == "chat-plan-action-\(Self.caseId)" }.count, 1)
        chat.hintFoxVoiceForTests.stop(reason: "user")
    }

    func testLostEventStillFoundByOpeningChatAndVoiceEndRefresh() async throws {
        // Opening the chat: the saved result is read from history without any event.
        SessionStore.shared.chatVoicePersona = .hintFox
        let first = HintFoxHarness()
        first.server.messages = [message(Self.caseId, 1, "Карточка Кате готова.", action: katya())]
        let opened = try makeChat(first)
        try await waitUntil("card on open") { self.view(opened, "chat-plan-action-\(Self.caseId)") != nil }
        XCTAssertNil(opened.presentedViewController, "no auto-Start")
        XCTAssertFalse(first.server.keys.contains { $0.contains("confirm-plan") || $0.contains("hintfox") })
        windows.forEach { $0.isHidden = true; $0.rootViewController = nil }
        windows = []
        // Voice end: the ordinary refresh after the voice finds a result whose event was lost.
        let (harness, chat, _) = try await running()
        XCTAssertNil(view(chat, "chat-plan-action-\(Self.caseId)"))
        harness.server.messages = [message(Self.caseId, 1, "Карточка Кате готова.", action: katya())]
        chat.hintFoxVoiceForTests.stop(reason: "user")
        try await waitUntil("card after voice end") { self.view(chat, "chat-plan-action-\(Self.caseId)") != nil }
        XCTAssertNil(chat.presentedViewController)
        XCTAssertFalse(harness.server.keys.contains { $0.contains("confirm-plan") })
    }

    // MARK: Helpers

    func running(initial: [[String: Any]] = []) async throws -> (HintFoxHarness, ChatViewController, FakeHintFoxSocket) {
        SessionStore.shared.chatVoicePersona = .hintFox
        let harness = HintFoxHarness()
        harness.server.messages = initial
        let chat = try makeChat(harness)
        try await waitUntil("chat loaded") { harness.server.count(self.messagesKey) >= 1 }
        await HintFoxHarness.settle()
        // The ordinary owner tap on the header fox (not a direct client call).
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        try await waitUntil("HintFox available") { header.voiceAvailable }
        header.sendActions(for: .touchUpInside)
        try await waitUntil("HintFox socket") { !harness.sockets.isEmpty }
        let socket = try XCTUnwrap(harness.sockets.first)
        socket.open(); socket.server(HintFoxFixture.ready())
        XCTAssertTrue(chat.isHintFoxVoiceRunning)
        return (harness, chat, socket)
    }

    private func katya() -> [String: Any] {
        ["planHash": String(repeating: "c", count: 64), "status": "proposed",
         "plan": ["goal": "Узнать цену шин", "ownerFacts": ["Трак 52"], "sayAsk": ["Total price?"],
                  "expectedQuestions": [], "unknowns": ["Время"], "disclosurePolicy": ["allowed": [], "forbidden": []],
                  "language": "en", "executor": "secretary", "targetPhone": "+12025550147", "voicemail": "skip"]]
    }

    private func message(_ id: String, _ sequence: Int, _ text: String, action: [String: Any]? = nil) -> [String: Any] {
        var object: [String: Any] = ["id": id, "conversationId": HintFoxFixture.conversation, "sequence": sequence,
            "role": "assistant", "text": text, "status": "complete", "clientRequestId": "assistant-case:\(id)",
            "attachmentIds": [], "createdAt": "2026-12-01T10:0\(sequence % 10):00Z", "errorCode": NSNull()]
        if let action { object["action"] = action }
        return object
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

    private func makeChat(_ harness: HintFoxHarness) throws -> ChatViewController {
        let suite = "ChatHintFoxCaseTests.\(UUID().uuidString)"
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
    private func all<T: UIView>(_ root: UIView, _ type: T.Type) -> [T] {
        ((root as? T).map { [$0] } ?? []) + root.subviews.flatMap { all($0, type) }
    }
    private func texts(_ chat: ChatViewController) -> [String] {
        all(chat.view, UITextView.self).filter { $0.accessibilityIdentifier == "chat-message-text" }.map { $0.text ?? "" }
    }
    private func view(_ chat: ChatViewController, _ id: String) -> UIView? {
        all(chat.view, UIView.self).first { $0.accessibilityIdentifier == id }
    }
}

private extension UIView {
    func flatSubviews() -> [UIView] { [self] + subviews.flatMap { $0.flatSubviews() } }
}
