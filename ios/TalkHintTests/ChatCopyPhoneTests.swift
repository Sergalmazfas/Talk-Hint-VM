import XCTest
import UIKit
@testable import TalkHint

/// 029: the real UIKit path for a phone copyItem in Agata's/assistant answer:
/// HTTP history JSON → APIClient.chatMessages (MessagePage/ChatMessage decoding) →
/// ChatViewController.load/refresh → renderMessages → addMessageControls.
/// Synthetic fixture only; clipboard is an in-memory writer (system pasteboard untouched).
#if DEBUG
@MainActor
final class ChatCopyPhoneTests: XCTestCase {
    private static let conversationId = "copy-phone-fixture"
    private static let phone = "+1 555 010 2345"
    private static let suite = "app.talkhint.chat-copy-phone-tests"
    private var window: UIWindow?
    private var previousKeyWindow: UIWindow?

    /// History the fake server currently returns; tests change it between reads.
    private final class History { var messages: [String] = []; var reads = 0 }

    override func tearDown() async throws {
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
        previousKeyWindow?.makeKey()
        previousKeyWindow = nil
        UserDefaults(suiteName: Self.suite)?.removePersistentDomain(forName: Self.suite)
        try await super.tearDown()
    }

    // MARK: - Server DTO (shape of a production history row, synthetic values)

    private static func row(id: String, sequence: Int, role: String = "assistant", text: String,
                            status: String = "complete", presentation: String? = nil) -> String {
        let escaped = String(data: try! JSONSerialization.data(withJSONObject: [text], options: [.fragmentsAllowed]),
                             encoding: .utf8)!.dropFirst().dropLast()
        var json = #"{"id":"\#(id)","conversationId":"\#(conversationId)","sequence":\#(sequence),"#
            + #""role":"\#(role)","text":\#(escaped),"status":"\#(status)","clientRequestId":null,"#
            + #""attachmentIds":[],"createdAt":"2026-12-07T09:41:00.000Z","errorCode":null,"#
            // Extra server fields seen on the disputed row; the app ignores them.
            + #""documentHidden":false,"agataSuperseded":false,"visibility":"user""#
        if let presentation { json += #","presentation":\#(presentation)"# }
        return json + "}"
    }
    private static let question = row(id: "q", sequence: 1, role: "user", text: "Support number?")
    private static let phonePresentation =
        #"{"revision":1,"format":"markdown","copyItems":[{"kind":"phone","value":"+1 555 010 2345"}],"documentIds":[]}"#
    private static let answerText = "Call support:\n+1 555 010 2345"

    private func makeChat(_ history: History) throws -> ChatViewController {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: Self.suite))
        defaults.removePersistentDomain(forName: Self.suite)
        let owner = "copy-phone-owner"
        let store = ChatOutbox(owner: owner, origin: "https://copy-phone.invalid", defaults: defaults)
        store.selectedConversationId = Self.conversationId
        let api = APIClient(transport: { request in
            var body = #"{"error":"ROUTE_UNAVAILABLE"}"#
            var code = 404
            switch (request.httpMethod, request.url!.path) {
            case ("GET", "/api/chat-v1/capabilities"):
                body = #"{"ai":{"available":false},"voice":{"available":false},"#
                    + #""attachments":{"available":false,"mimeTypes":[],"maxBytes":2097152}}"#
                code = 200
            case ("GET", "/api/chat-v1/conversations"):
                body = #"{"conversations":[{"id":"\#(Self.conversationId)","title":"Copy","#
                    + #""createdAt":"2026-12-07T09:41:00.000Z","updatedAt":"2026-12-07T09:41:00.000Z"}]}"#
                code = 200
            case ("GET", "/api/chat-v1/conversations/\(Self.conversationId)/messages"):
                let page = await MainActor.run { () -> String in
                    history.reads += 1
                    return #"{"messages":[\#(history.messages.joined(separator: ","))],"hasMore":false}"#
                }
                body = page; code = 200
            default: break
            }
            return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: nil,
                                                     headerFields: ["Content-Type": "application/json"])!)
        }, tokenProvider: { "copy-phone-fixture-not-a-credential" })
        let chat = ChatViewController(api: api, ownerId: owner, currentOwnerId: { owner },
                                      draftStore: store, appearance: .approvedReference)
        chat.onOfflinePreviewLoaded = {}
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        previousKeyWindow = scene.windows.first { $0.isKeyWindow }
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = ChatNavigationController(chat: chat)
        self.window = window
        window.makeKeyAndVisible()
        return chat
    }

    private func all<T: UIView>(_ root: UIView, _ type: T.Type) -> [T] {
        ((root as? T).map { [$0] } ?? []) + root.subviews.flatMap { all($0, type) }
    }
    private func button(_ id: String, _ chat: ChatViewController) -> UIButton? {
        all(chat.view, UIButton.self).first { $0.accessibilityIdentifier == id }
    }
    private func row(_ id: String, _ chat: ChatViewController) -> UIView? {
        all(chat.view, UIStackView.self).first { $0.accessibilityIdentifier == "chat-message-row-\(id)" }
    }
    private func until(_ what: String, seconds: TimeInterval = 4, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(seconds)
        while true {
            window?.layoutIfNeeded()
            if condition() { return }
            guard Date() < deadline else { XCTFail("Timed out: \(what)"); throw NSError(domain: "ChatCopyPhone", code: 1) }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
    }
    /// Visible on screen: in the window, no hidden/transparent ancestor, non-empty frame inside the window.
    private func assertOnScreen(_ view: UIView, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertNotNil(view.window, file: file, line: line)
        var node: UIView? = view
        while let current = node {
            XCTAssertFalse(current.isHidden, "hidden: \(type(of: current))", file: file, line: line)
            XCTAssertGreaterThan(current.alpha, 0.01, "transparent: \(type(of: current))", file: file, line: line)
            node = current.superview
        }
        guard let window = view.window else { return }
        let frame = view.convert(view.bounds, to: window)
        XCTAssertGreaterThan(frame.width, 0, file: file, line: line)
        XCTAssertGreaterThanOrEqual(frame.height, 44, file: file, line: line)
        XCTAssertTrue(window.bounds.contains(frame.insetBy(dx: 0.5, dy: 0.5)), "\(frame)", file: file, line: line)
    }
    private func snapshot(_ view: UIView, _ name: String) {
        view.layoutIfNeeded()
        XCTAssertGreaterThan(view.bounds.width * view.bounds.height, 0, name)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        let image = UIGraphicsImageRenderer(size: view.bounds.size, format: format).image { _ in
            view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // MARK: - Tests

    func testHistoryDTOPhoneItemRendersVisibleButtonThatCopiesOnlyTheNumber() async throws {
        let history = History()
        history.messages = [Self.question, Self.row(id: "a", sequence: 2, text: Self.answerText,
                                                   presentation: Self.phonePresentation)]
        let chat = try makeChat(history)
        var clipboard: [String] = []
        chat.copyToPasteboard = { clipboard.append($0) }
        try await until("history rendered") { chat.offlinePreviewReady && button("chat-copy-phone", chat) != nil }
        XCTAssertGreaterThanOrEqual(history.reads, 1) // Rendered from the HTTP history read, not a local fixture.
        try await Task.sleep(nanoseconds: 300_000_000) // Let bottom-follow scrolling settle.
        window?.layoutIfNeeded()

        let phone = try XCTUnwrap(button("chat-copy-phone", chat))
        let bubbleRow = try XCTUnwrap(row("a", chat))
        XCTAssertTrue(phone.isDescendant(of: bubbleRow)) // Inside the answer's own bubble.
        XCTAssertEqual(phone.title(for: .normal), Self.phone)
        XCTAssertTrue(phone.isEnabled)
        XCTAssertTrue(phone.isUserInteractionEnabled)
        XCTAssertEqual(all(chat.view, UIButton.self).filter { $0.accessibilityIdentifier == "chat-copy-phone" }.count, 1)
        XCTAssertNil(button("chat-copy-more", chat))
        assertOnScreen(phone)
        // Hit-testing at the button centre reaches the button: nothing covers it.
        let center = phone.convert(CGPoint(x: phone.bounds.midX, y: phone.bounds.midY), to: window!)
        XCTAssertTrue(window!.hitTest(center, with: nil)?.isDescendant(of: phone) == true)
        print("029 chat-copy-phone frame=\(phone.convert(phone.bounds, to: window!)) hidden=\(phone.isHidden) alpha=\(phone.alpha)")

        // No text selection is needed: the message text has no selection before the tap.
        let text = try XCTUnwrap(all(bubbleRow, UITextView.self).first { $0.accessibilityIdentifier == "chat-message-text" })
        XCTAssertEqual(text.selectedRange.length, 0)
        XCTAssertEqual(text.text, Self.answerText)

        snapshot(bubbleRow, "029-bubble-phone-copy")
        snapshot(window!, "029-chat-phone-copy-screen")

        phone.sendActions(for: .touchUpInside)
        XCTAssertEqual(clipboard, [Self.phone]) // Only the number, not the "Call support:" line.

        // Copy all keeps working and copies the whole plain answer.
        let copyAll = try XCTUnwrap(all(bubbleRow, UIButton.self).first { $0.accessibilityIdentifier == "chat-copy-message" })
        assertOnScreen(copyAll)
        copyAll.sendActions(for: .touchUpInside)
        XCTAssertEqual(clipboard, [Self.phone, Self.answerText])
    }

    func testGeneratingThenCompleteHistoryAddsPhoneButton() async throws {
        let history = History()
        history.messages = [Self.question, Self.row(id: "a", sequence: 2, text: "Call support:", status: "generating")]
        let chat = try makeChat(history)
        var clipboard: [String] = []
        chat.copyToPasteboard = { clipboard.append($0) }
        try await until("generating rendered") { chat.offlinePreviewReady && row("a", chat) != nil }
        XCTAssertNil(button("chat-copy-phone", chat)) // No presentation yet → no item button.
        XCTAssertNotNil(all(chat.view, UILabel.self).first { $0.accessibilityIdentifier == "chat-reply-progress-a" })
        // The ordinary 1 s polling re-reads history and replaces the row in place.
        history.messages = [Self.question, Self.row(id: "a", sequence: 2, text: Self.answerText,
                                                   presentation: Self.phonePresentation)]
        try await until("complete rendered", seconds: 5) { button("chat-copy-phone", chat) != nil }
        let phone = try XCTUnwrap(button("chat-copy-phone", chat))
        XCTAssertNil(all(chat.view, UILabel.self).first { $0.accessibilityIdentifier == "chat-reply-progress-a" })
        try await Task.sleep(nanoseconds: 300_000_000)
        window?.layoutIfNeeded()
        assertOnScreen(phone)
        snapshot(try XCTUnwrap(row("a", chat)), "029-bubble-after-generating")
        phone.sendActions(for: .touchUpInside)
        XCTAssertEqual(clipboard, [Self.phone])
    }

    func testRefreshAfterAgataReplacesRowAndShowsPhoneButton() async throws {
        let history = History()
        // Before: a complete answer without presentation (older row / server not yet enriched).
        history.messages = [Self.question, Self.row(id: "a", sequence: 2, text: Self.answerText)]
        let chat = try makeChat(history)
        var clipboard: [String] = []
        chat.copyToPasteboard = { clipboard.append($0) }
        try await until("history rendered") { chat.offlinePreviewReady && row("a", chat) != nil }
        XCTAssertNil(button("chat-copy-phone", chat)) // Missing presentation: no item button, no client regex.
        let copyAll = try XCTUnwrap(button("chat-copy-message", chat))
        copyAll.sendActions(for: .touchUpInside)
        XCTAssertEqual(clipboard, [Self.answerText]) // Copy all still works without presentation.

        // After Agata: the same refreshVisibleConversation() path (here entered through viewWillAppear).
        history.messages = [Self.question, Self.row(id: "a", sequence: 2, text: Self.answerText,
                                                   presentation: Self.phonePresentation),
                            Self.row(id: "v", sequence: 3, text: "Okay.")]
        let reads = history.reads
        chat.viewWillAppear(false)
        try await until("refreshed") { history.reads > reads && button("chat-copy-phone", chat) != nil }
        let phone = try XCTUnwrap(button("chat-copy-phone", chat))
        XCTAssertTrue(phone.isDescendant(of: try XCTUnwrap(row("a", chat))))
        try await Task.sleep(nanoseconds: 300_000_000)
        window?.layoutIfNeeded()
        assertOnScreen(phone)
        phone.sendActions(for: .touchUpInside)
        XCTAssertEqual(clipboard, [Self.answerText, Self.phone])
    }

    func testSeveralCopyItemsShowTwoButtonsAndMenu() async throws {
        let history = History()
        let presentation = #"{"revision":1,"format":"markdown","copyItems":["#
            + #"{"kind":"phone","value":"+1 555 010 2345"},{"kind":"address","value":"1 Example St"},"#
            + #"{"kind":"email","value":"help@example.invalid"},{"kind":"reference","value":"00017"}],"documentIds":[]}"#
        history.messages = [Self.question, Self.row(id: "a", sequence: 2,
            text: "Call support:\n+1 555 010 2345\n1 Example St\nhelp@example.invalid\nRef 00017",
            presentation: presentation)]
        let chat = try makeChat(history)
        var clipboard: [String] = []
        chat.copyToPasteboard = { clipboard.append($0) }
        try await until("history rendered") { chat.offlinePreviewReady && button("chat-copy-more", chat) != nil }
        try await Task.sleep(nanoseconds: 300_000_000)
        window?.layoutIfNeeded()
        let phone = try XCTUnwrap(button("chat-copy-phone", chat))
        XCTAssertNotNil(button("chat-copy-address", chat))
        XCTAssertNil(button("chat-copy-email", chat))
        let more = try XCTUnwrap(button("chat-copy-more", chat))
        XCTAssertTrue(more.showsMenuAsPrimaryAction)
        XCTAssertEqual(more.menu?.children.map(\.title), ["help@example.invalid", "00017"])
        assertOnScreen(phone)
        snapshot(try XCTUnwrap(row("a", chat)), "029-bubble-several-items")
        phone.sendActions(for: .touchUpInside)
        XCTAssertEqual(clipboard, [Self.phone])
    }

    /// Fact, not a change: live/partial HintFox voice frames get no copy controls at all.
    func testLiveVoiceFrameHasNoCopyControls() async throws {
        let history = History()
        history.messages = [Self.question]
        let chat = try makeChat(history)
        try await until("history rendered") { chat.offlinePreviewReady && row("q", chat) != nil }
        var voice = ChatMessage(id: "live", conversationId: Self.conversationId, sequence: 2, role: "assistant",
                                text: Self.answerText, status: "voice_partial", clientRequestId: nil,
                                attachmentIds: [], createdAt: "", errorCode: nil)
        voice.presentation = try JSONDecoder().decode(ChatMessagePresentation.self, from: Data(Self.phonePresentation.utf8))
        chat.applyOfflineMemoryFixture(conversation: .init(id: Self.conversationId, title: "Copy", createdAt: "", updatedAt: ""),
                                       messages: [voice])
        window?.layoutIfNeeded()
        XCTAssertNotNil(row("live", chat))
        XCTAssertNil(button("chat-copy-phone", chat))
        XCTAssertNil(button("chat-copy-message", chat))
    }
}
#endif
