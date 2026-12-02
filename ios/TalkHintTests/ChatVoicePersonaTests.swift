import XCTest
import UIKit
@testable import TalkHint

/// 007: chat header voice choice (Agata / HintFox), stored locally.
@MainActor
final class ChatVoicePersonaTests: XCTestCase {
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
        try await super.tearDown()
    }
    private func all<T: UIView>(_ root: UIView, _ type: T.Type) -> [T] {
        ((root as? T).map { [$0] } ?? []) + root.subviews.flatMap { all($0, type) }
    }

    func testDefaultIsAgataAndInvalidValueFallsBack() {
        UserDefaults.standard.removeObject(forKey: "talkhint.chat.voice.persona")
        XCTAssertEqual(SessionStore.shared.chatVoicePersona, .agata)
        UserDefaults.standard.set("gpt-live", forKey: "talkhint.chat.voice.persona")
        XCTAssertEqual(SessionStore.shared.chatVoicePersona, .agata)
        SessionStore.shared.chatVoicePersona = .hintFox
        XCTAssertEqual(UserDefaults.standard.string(forKey: "talkhint.chat.voice.persona"), "hintFox")
        XCTAssertEqual(SessionStore.shared.chatVoicePersona, .hintFox)
    }

    func testSettingsSwitchIsSavedAndChangesHeaderCaption() throws {
        SessionStore.shared.chatVoicePersona = .agata
        let offline = APIClient(transport: { _ in throw APIError.decoding }, tokenProvider: { nil })
        let settings = SettingsViewController(api: offline)
        settings.loadViewIfNeeded()
        let path = IndexPath(row: 2, section: 3) // Secretary section, next to the Katya/secretary choice.
        XCTAssertEqual(settings.tableView(settings.tableView, numberOfRowsInSection: 3), 3)
        let cell = settings.tableView(settings.tableView, cellForRowAt: path)
        XCTAssertEqual(cell.accessibilityIdentifier, "cell-chat-voice-persona")
        let segmented = try XCTUnwrap(all(cell.contentView, UISegmentedControl.self).first)
        XCTAssertEqual(segmented.accessibilityIdentifier, "segmented-chat-voice-persona")
        XCTAssertEqual(segmented.numberOfSegments, 2)
        XCTAssertEqual(segmented.titleForSegment(at: 0), NSLocalizedString("chat.agata", comment: ""))
        XCTAssertEqual(segmented.titleForSegment(at: 1), "HintFox")
        XCTAssertEqual(segmented.selectedSegmentIndex, 0)
        XCTAssertEqual(segmented.accessibilityLabel, NSLocalizedString("settings.chat_voice.title", comment: ""))

        segmented.selectedSegmentIndex = 1
        segmented.sendActions(for: .valueChanged)
        XCTAssertEqual(SessionStore.shared.chatVoicePersona, .hintFox)
        let reloaded = settings.tableView(settings.tableView, cellForRowAt: path)
        XCTAssertEqual(try XCTUnwrap(all(reloaded.contentView, UISegmentedControl.self).first).selectedSegmentIndex, 1)

        let header = ChatAgataHeaderControl()
        header.setPersona(SessionStore.shared.chatVoicePersona)
        XCTAssertEqual(header.caption.text, "HintFox")
        XCTAssertEqual(header.accessibilityLabel, "HintFox")
        XCTAssertEqual(header.orbView.tint, .hintFox)

        segmented.selectedSegmentIndex = 0
        segmented.sendActions(for: .valueChanged)
        XCTAssertEqual(SessionStore.shared.chatVoicePersona, .agata)
        header.setPersona(SessionStore.shared.chatVoicePersona)
        XCTAssertEqual(header.caption.text, "Agata")
        XCTAssertEqual(header.orbView.tint, .agata)
    }

    func testHintFoxOrbIsColdBlueAndDifferentFromAgata() {
        for phase in ChatVoiceOrbView.Phase.allCases {
            let agata = ChatVoiceOrbView(phase: phase, tint: .agata)
            let fox = ChatVoiceOrbView(phase: phase, tint: .hintFox)
            XCTAssertNotEqual(agata.colors, fox.colors, "\(phase)")
            for color in fox.colors {
                var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
                UIColor(color).getRed(&r, green: &g, blue: &b, alpha: &a)
                XCTAssertGreaterThan(b, r, "\(phase): HintFox must stay blue")
            }
        }
    }

    func testHintFoxCapabilityDecodesAndIsAbsentOnCurrentServer() throws {
        let base = #""ai":{"available":false},"voice":{"available":false},"attachments":{"available":false,"mimeTypes":[],"maxBytes":1}"#
        let absent = try JSONDecoder().decode(ChatCapabilities.self, from: Data("{\(base)}".utf8))
        XCTAssertNil(absent.hintFoxVoice)
        let object = try JSONDecoder().decode(ChatCapabilities.self,
            from: Data("{\(base),\"hintFoxVoice\":{\"available\":true}}".utf8))
        XCTAssertEqual(object.hintFoxVoice?.available, true)
        let flag = try JSONDecoder().decode(ChatCapabilities.self,
            from: Data("{\(base),\"hintFoxVoice\":false}".utf8))
        XCTAssertEqual(flag.hintFoxVoice?.available, false)
    }

    private func makeChat(hintFoxVoice: Bool?, record: @escaping (URLRequest) -> Void) throws -> ChatViewController {
        let client = APIClient(transport: { request in
            record(request)
            var object: [String: Any] = [:]
            switch request.url!.path {
            case "/api/chat-v1/capabilities":
                object = ["ai": ["available": false], "voice": ["available": false],
                          "attachments": ["available": false, "mimeTypes": [], "maxBytes": 2097152]]
                if let hintFoxVoice { object["hintFoxVoice"] = ["available": hintFoxVoice] }
            case "/api/chat-v1/conversations":
                object = ["conversations": [["id": "fixture", "title": "Offline", "createdAt": "", "updatedAt": ""]]]
            default: object = ["messages": [], "hasMore": false]
            }
            return (try JSONSerialization.data(withJSONObject: object),
                    HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "offline-fixture" })
        let suite = "ChatVoicePersonaTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { defaults.removePersistentDomain(forName: suite) }
        let chat = ChatViewController(api: client, ownerId: "fixture", currentOwnerId: { "fixture" },
            draftStore: ChatOutbox(owner: "fixture", origin: "https://fixture.invalid", defaults: defaults))
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        previousWindow = previousWindow ?? scene.windows.first { $0.isKeyWindow }
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        windows.append(window)
        window.rootViewController = chat
        window.makeKeyAndVisible()
        return chat
    }
    private func settle() async throws {
        for _ in 0..<15 { try await Task.sleep(nanoseconds: 20_000_000) }
    }

    func testHintFoxWithoutCapabilityIsInactiveAndTapUsesNoNetworkOrMicrophone() async throws {
        for announced in [nil, false, true] as [Bool?] {
            SessionStore.shared.chatVoicePersona = .hintFox
            var paths: [String] = []
            let chat = try makeChat(hintFoxVoice: announced) { paths.append("\($0.httpMethod ?? "") \($0.url!.path)") }
            try await settle()
            let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
            XCTAssertEqual(header.caption.text, "HintFox")
            XCTAssertEqual(header.orbView.tint, .hintFox)
            // 006: HintFox shows the fox (80 pt high) instead of the orb.
            XCTAssertTrue(header.orbHost.view.isHidden)
            XCTAssertFalse(header.foxView.isHidden)
            XCTAssertEqual(header.foxView.bounds.height, ChatHintFoxView.height, accuracy: 0.5)
            if announced != true {
                // 010: no hintFoxVoice — fox still opaque and tappable, waiting picture.
                XCTAssertFalse(header.voiceAvailable)
                XCTAssertEqual(header.alpha, 1, accuracy: 0.001)
                XCTAssertEqual(header.orbView.phase, .unavailable)
            }
            let before = paths.count
            header.sendActions(for: .touchUpInside)
            try await settle()
            // No session request, no microphone (the only mic request sits behind a running voice).
            XCTAssertEqual(paths.count, before, "\(String(describing: announced)): \(paths)")
            XCTAssertFalse(chat.isAgataVoiceRunning)
            XCTAssertFalse(paths.contains { $0.contains("/agata") || $0.lowercased().contains("hintfox") })
            XCTAssertTrue(paths.allSatisfy { $0.hasPrefix("GET ") })
            XCTAssertNil(chat.presentedViewController)
        }
    }

    func testAgataStaysTheDefaultHeaderAndSwitchingUpdatesCaptionOnReturn() async throws {
        SessionStore.shared.chatVoicePersona = .agata
        let chat = try makeChat(hintFoxVoice: nil) { request in
            XCTAssertFalse(request.url!.path.contains("/agata"), "Opening the chat must not start Agata")
        }
        try await settle()
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        XCTAssertEqual(header.caption.text, "Agata")
        XCTAssertEqual(header.orbView.tint, .agata)
        XCTAssertFalse(header.orbHost.view.isHidden)
        XCTAssertTrue(header.foxView.isHidden)
        XCTAssertFalse(chat.isAgataVoiceRunning)
        SessionStore.shared.chatVoicePersona = .hintFox
        chat.updateHeaderVoice() // What viewWillAppear does after returning from Settings.
        XCTAssertEqual(header.caption.text, "HintFox")
        XCTAssertFalse(header.voiceAvailable)
        XCTAssertTrue(header.orbHost.view.isHidden)
        XCTAssertFalse(header.foxView.isHidden)
        SessionStore.shared.chatVoicePersona = .agata
        chat.updateHeaderVoice()
        XCTAssertEqual(header.caption.text, "Agata")
        XCTAssertFalse(header.orbHost.view.isHidden)
        XCTAssertTrue(header.foxView.isHidden)
        XCTAssertFalse(chat.isAgataVoiceRunning)
    }
}
