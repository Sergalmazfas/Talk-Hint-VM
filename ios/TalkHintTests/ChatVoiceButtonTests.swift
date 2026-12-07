import XCTest
import UIKit
@testable import TalkHint

/// 010: one voice button. The right-hand waveform button (and the header persona) starts the
/// voice selected in Settings: Agata → Retell, HintFox → the HintFox client (009).
/// Without a supported hintFoxVoice the tap only shows the server's reason.
/// Fixtures only: no Retell, no OpenAI, no real socket, microphone or speaker.
@MainActor
final class ChatVoiceButtonTests: XCTestCase {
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

    /// Upper bound only: returns as soon as the condition holds; a timeout is a real failure.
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

    private var agataKey: String { "POST /api/chat-v1/conversations/\(HintFoxFixture.conversation)/agata" }

    private func capabilities(voiceMode: Bool, hintFox: [String: Any]?) -> [String: Any] {
        var object: [String: Any] = ["ai": ["available": false], "voice": ["available": false],
            "attachments": ["available": false, "mimeTypes": [], "maxBytes": 2097152]]
        if voiceMode { object["voiceMode"] = ["available": true, "speech": ["available": false]] }
        if let hintFox { object["hintFoxVoice"] = hintFox }
        return object
    }

    func testRightButtonWithAgataStartsRetellOnly() async throws {
        SessionStore.shared.chatVoicePersona = .agata
        let harness = HintFoxHarness()
        harness.server.respond("GET /api/chat-v1/capabilities", 200,
                               capabilities(voiceMode: true, hintFox: HintFoxFixture.capability()))
        // Retell admission refused by the fixture: no peer, no microphone, no real call.
        harness.server.respond(agataKey, 503, ["error": "AGATA_DISABLED"])
        let chat = try makeChat(harness)
        var routes: [ChatVoicePersona] = []
        chat.voiceTapRouteFixture = { routes.append($0) }
        await HintFoxHarness.settle()
        let button = try rightButton(chat)
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        for control in [button, header] as [UIControl] {
            control.sendActions(for: .touchUpInside)
            await HintFoxHarness.settle()
        }
        // Both controls route to Agata's existing Retell path (toggleAgataVoice → agataVoice.start).
        XCTAssertEqual(routes, [.agata, .agata])
        let source = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatViewController.swift"), encoding: .utf8)
        let tapped = try XCTUnwrap(source.components(separatedBy: "@objc private func headerVoiceTapped()").last)
            .components(separatedBy: "private func hintFoxClientEnabled").first ?? ""
        XCTAssertTrue(tapped.contains("guard agataHeader.persona == .agata else { return }\n        toggleAgataVoice()"))
        XCTAssertTrue(source.contains("action: #selector(headerVoiceTapped)"))
        XCTAssertFalse(source.contains("action: #selector(toggleAgataVoice)"), "one entry point for both controls")
        XCTAssertTrue(source.contains("agataVoice.start(conversationId: conversation.id"))
        // The isolated validation build never opens Retell (origin policy), so at most one admission.
        XCTAssertLessThanOrEqual(harness.server.count(agataKey), 1, "\(harness.server.keys)")
        XCTAssertEqual(harness.server.hintFoxKeys, [], "Agata selected: never HintFox")
        XCTAssertEqual(harness.permissionCalls, 0)
        XCTAssertTrue(harness.sockets.isEmpty)
        XCTAssertTrue(harness.audios.isEmpty)
        XCTAssertFalse(chat.isHintFoxVoiceRunning)
    }

    func testRightButtonWithHintFoxStartsTheHintFoxClientAndStopsIt() async throws {
        SessionStore.shared.chatVoicePersona = .hintFox
        let harness = HintFoxHarness()
        harness.server.respond("GET /api/chat-v1/capabilities", 200,
                               capabilities(voiceMode: true, hintFox: HintFoxFixture.capability()))
        let chat = try makeChat(harness)
        var routes: [ChatVoicePersona] = []
        chat.voiceTapRouteFixture = { routes.append($0) }
        await HintFoxHarness.settle()
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        XCTAssertTrue(header.voiceAvailable)
        XCTAssertEqual(header.alpha, 1, accuracy: 0.001)
        let button = try rightButton(chat)
        XCTAssertTrue(button.isEnabled)
        button.sendActions(for: .touchUpInside)
        // 025: wait for the socket by condition (upper bound only). A fixed settle() window
        // failed on a loaded simulator (024 watcher run) while prepare had already been POSTed.
        try await waitUntil("HintFox socket after prepare") { !harness.sockets.isEmpty }
        await HintFoxHarness.settle()
        let socket = try XCTUnwrap(harness.sockets.first, "\(harness.server.keys)")
        // 014: one tap → straight to prepare; no budget read, no consent dialog.
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.budgetKey), 0)
        XCTAssertNil(chat.presentedViewController, "no modal over the chat")
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1)
        XCTAssertEqual(harness.permissionCalls, 1)
        XCTAssertEqual(harness.server.count(agataKey), 0, "HintFox selected: never Retell")
        socket.open()
        socket.server(HintFoxFixture.ready())
        XCTAssertTrue(chat.isHintFoxVoiceRunning)
        XCTAssertFalse(chat.isAgataVoiceRunning)
        // One voice at a time: the same button stops it; nothing else starts.
        button.sendActions(for: .touchUpInside)
        try await waitUntil("HintFox stopped by the same button") { !chat.isHintFoxVoiceRunning }
        await HintFoxHarness.settle()
        XCTAssertFalse(chat.isHintFoxVoiceRunning)
        XCTAssertEqual(harness.sockets.count, 1)
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1)
        XCTAssertEqual(harness.server.count(agataKey), 0)
        XCTAssertEqual(routes, [.hintFox, .hintFox])
        XCTAssertNil(ChatAudioOwnership.shared.owner)
    }

    func testWithoutHintFoxVoiceTapShowsServerReasonWithoutNetworkOrMicrophone() async throws {
        let reason = "Голосовой пилот выключен владельцем."
        var refused = HintFoxFixture.capability(available: false)
        refused["reason"] = reason
        let cases: [(String, [String: Any]?, String)] = [
            ("refused with reason", refused, reason),
            ("absent", nil, ChatHintFoxText.get("disabled")),
            ("refused without reason", HintFoxFixture.capability(available: false), ChatHintFoxText.get("disabled")),
        ]
        for (name, value, expected) in cases {
            SessionStore.shared.chatVoicePersona = .hintFox
            let harness = HintFoxHarness(hintFox: value)
            harness.server.respond("GET /api/chat-v1/capabilities", 200, capabilities(voiceMode: true, hintFox: value))
            let chat = try makeChat(harness)
            await HintFoxHarness.settle()
            let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
            // The fox is full brightness and tappable even without the capability.
            XCTAssertFalse(header.voiceAvailable, name)
            XCTAssertTrue(header.isEnabled, name)
            XCTAssertEqual(header.alpha, 1, accuracy: 0.001, name)
            XCTAssertEqual(header.foxView.alpha, 1, accuracy: 0.001, name)
            XCTAssertEqual(chat.hintFoxUnavailableText, expected, name)
            let before = harness.server.keys
            for control in [try rightButton(chat), header] as [UIControl] {
                XCTAssertTrue(control.isEnabled, name)
                control.sendActions(for: .touchUpInside)
                await HintFoxHarness.settle()
                XCTAssertTrue(all(chat.view, UILabel.self).contains { $0.text == expected }, "\(name): \(control)")
            }
            XCTAssertEqual(harness.server.keys, before, "\(name): no network")
            XCTAssertEqual(harness.permissionCalls, 0, "\(name): no microphone")
            XCTAssertTrue(harness.sockets.isEmpty, name)
            XCTAssertTrue(harness.audios.isEmpty, name)
            XCTAssertFalse(chat.isAgataVoiceRunning, "\(name): never a fallback to Agata")
            XCTAssertFalse(chat.isHintFoxVoiceRunning, name)
            XCTAssertNil(chat.presentedViewController, name)
            XCTAssertNil(ChatAudioOwnership.shared.owner, name)
            windows.forEach { $0.isHidden = true; $0.rootViewController = nil }
            windows = []
        }
    }

    // MARK: Helpers

    private func rightButton(_ chat: ChatViewController) throws -> UIButton {
        try XCTUnwrap(all(chat.view, UIButton.self).first {
            ["chat-voice-open", "chat-orb-unavailable"].contains($0.accessibilityIdentifier ?? "")
        }, "right-hand waveform button")
    }
    private func sourcePath(_ relative: String) -> String {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent(relative).path
    }
    private func makeChat(_ harness: HintFoxHarness) throws -> ChatViewController {
        let suite = "ChatVoiceButtonTests.\(UUID().uuidString)"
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
}
