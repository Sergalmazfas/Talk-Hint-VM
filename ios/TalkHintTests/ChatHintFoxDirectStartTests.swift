import XCTest
import UIKit
@testable import TalkHint

/// 014: Agata + HintFox — tap and talk. No spend dialog, no budget/recovery read, no
/// "active session" dialog; the server applies the shared monthly admission to NEW starts
/// and money never stops a running conversation. Fixtures only: no OpenAI, no Retell,
/// no real socket, microphone or speaker, no paid call.
@MainActor
final class ChatHintFoxDirectStartTests: XCTestCase {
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

    private func text(_ key: String) -> String { ChatHintFoxText.get(key) }
    private func coded(_ key: String, _ code: String) -> String {
        String(format: text("errorCode"), text(key), code)
    }
    private static func with(_ base: [String: Any], _ changes: [String: Any?]) -> [String: Any] {
        var object = base
        for (key, value) in changes { object[key] = value } // nil removes the field
        return object
    }
    private func decode(_ value: Any?) throws -> ChatCapabilities.HintFoxVoice? {
        var object: [String: Any] = ["ai": ["available": false], "voice": ["available": false],
                                     "attachments": ["available": false, "mimeTypes": [], "maxBytes": 1]]
        if let value { object["hintFoxVoice"] = value }
        return try JSONDecoder().decode(ChatCapabilities.self,
            from: JSONSerialization.data(withJSONObject: object)).hintFoxVoice
    }
    private func settle(until condition: () -> Bool, timeout: TimeInterval = 5) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { await HintFoxHarness.settle(1) }
        await HintFoxHarness.settle(2)
    }

    // MARK: Capability: direct-start policy, owner pilot guard

    func testCapabilityAnnouncesDirectStartAndKeepsOwnerPilotGuard() throws {
        let dev = HintFoxFixture.capability(), prod = HintFoxFixture.productionCapability()
        let devCap = try XCTUnwrap(decode(dev))
        XCTAssertEqual(devCap.consentRequired, false)
        XCTAssertEqual(devCap.budgetPolicy, "monthly-postpaid-v1")
        XCTAssertTrue(devCap.supportsDirectStart)
        XCTAssertEqual(devCap.sessionContract, .development)
        XCTAssertEqual(try decode(prod)?.sessionContract, .production)
        XCTAssertEqual(try decode(prod)?.supportsDirectStart, true)
        // Production stays owner-pilot only: the new fields never grant a contract by themselves.
        XCTAssertNil(try decode(Self.with(prod, ["ownerPilot": false]))?.sessionContract)
        XCTAssertNil(try decode(Self.with(prod, ["ownerPilot": nil]))?.sessionContract)
        XCTAssertNil(try decode(Self.with(prod, ["clientRevisionRequired": 8]))?.sessionContract)
        // Older server (consent still required / no monthly policy): no direct start.
        for changes in [["consentRequired": nil], ["consentRequired": true], ["budgetPolicy": nil],
                        ["budgetPolicy": "daily-reserve-v0"], ["consentRequired": "false"]] as [[String: Any?]] {
            XCTAssertEqual(try decode(Self.with(dev, changes))?.supportsDirectStart, false, "\(changes)")
        }
        // keepsRunning: only the monthly money refusal keeps an already running session.
        let limited = try XCTUnwrap(decode(Self.with(prod, ["available": false,
                                                             "reason": "VOICE_MONTHLY_LIMIT_REACHED"])))
        XCTAssertNil(limited.sessionContract, "no NEW start")
        XCTAssertTrue(limited.keepsRunning(.production), "running conversation is not stopped for money")
        XCTAssertFalse(limited.keepsRunning(.development))
        let disabled = try XCTUnwrap(decode(Self.with(prod, ["available": false, "reason": "DISABLED"])))
        XCTAssertFalse(disabled.keepsRunning(.production), "a pilot withdrawal still stops (009)")
        let noPilot = try XCTUnwrap(decode(Self.with(prod, ["available": false, "ownerPilot": false,
                                                             "reason": "VOICE_MONTHLY_LIMIT_REACHED"])))
        XCTAssertFalse(noPilot.keepsRunning(.production), "never weaker than the owner pilot")
        XCTAssertTrue(try XCTUnwrap(decode(prod)).keepsRunning(.production))
    }

    // MARK: Tap → direct start (no consent/budget UI), owner + capability guards

    func testTapStartsDirectlyWithoutConsentBudgetOrModal() async throws {
        SessionStore.shared.chatVoicePersona = .hintFox
        let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
        harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
        let chat = try makeChat(harness)
        await HintFoxHarness.settle()
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        XCTAssertTrue(header.voiceAvailable)
        header.sendActions(for: .touchUpInside)
        await settle(until: { !harness.sockets.isEmpty })
        XCTAssertNil(chat.presentedViewController, "no consent / budget / active-session modal")
        XCTAssertEqual(harness.permissionCalls, 1, "the iOS microphone permission is still required")
        XCTAssertEqual(harness.server.hintFoxKeys, [HintFoxFixtureServer.prepareKey])
        XCTAssertFalse(harness.server.keys.contains { $0.contains("budget") || $0.contains("recover") })
        let prepare = try XCTUnwrap(harness.server.requests.first { $0.url?.path.hasSuffix("/hintfox/sessions") == true })
        XCTAssertEqual(prepare.value(forHTTPHeaderField: "X-TalkHint-Voice-Revision"), "9")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(prepare.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(body.keys), ["clientRequestId", "contractVersion", "language", "voiceLanguage"], "consent is never sent")
        XCTAssertEqual(ChatHintFoxStrict.int(body["contractVersion"]), 2)
        // A small status line while connecting; the chat stays visible.
        XCTAssertEqual(chat.statusTextForTests, text("connecting"))
        XCTAssertFalse(chat.view.isHidden)
        let socket = try XCTUnwrap(harness.sockets.first)
        socket.open()
        socket.server(HintFoxFixture.productionReady())
        XCTAssertEqual(harness.audios.first?.started, true)
        XCTAssertTrue(chat.isHintFoxVoiceRunning)
        header.sendActions(for: .touchUpInside) // "Закончить"
        await HintFoxHarness.settle()
        XCTAssertFalse(chat.isHintFoxVoiceRunning)
        XCTAssertEqual(harness.audios.first?.stopped, true)
        // Source guard: no consent/previous-session/recovery dialogs remain in the chat.
        let source = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatViewController.swift"), encoding: .utf8)
        for gone in ["chat-hintfox-consent", "chat-hintfox-previous", "chat-agata-recovery", "consentAccept",
                     "presentHintFoxConsent", "checkPrevious("] {
            XCTAssertFalse(source.contains(gone), gone)
        }
        // Action confirmations are unchanged (a menu destination still needs its button).
        XCTAssertTrue(source.contains("chat-agata-confirmation"))
    }

    func testOldServerPolicyAndRefusalsOpenNoNetworkOrMicrophone() async throws {
        let oldPolicy = Self.with(HintFoxFixture.productionCapability(), ["consentRequired": nil, "budgetPolicy": nil])
        let monthly = Self.with(HintFoxFixture.productionCapability(),
                                ["available": false, "reason": "VOICE_MONTHLY_LIMIT_REACHED"])
        let cases: [(String, [String: Any], String)] = [
            ("old server, consent required", oldPolicy, coded("policyUnsupported", "VOICE_POLICY_UNSUPPORTED")),
            ("monthly limit", monthly, coded("monthlyLimit", "VOICE_MONTHLY_LIMIT_REACHED")),
        ]
        for (name, capability, expected) in cases {
            SessionStore.shared.chatVoicePersona = .hintFox
            let harness = HintFoxHarness(hintFox: capability)
            let chat = try makeChat(harness)
            await HintFoxHarness.settle()
            let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
            XCTAssertFalse(header.voiceAvailable, name)
            header.sendActions(for: .touchUpInside)
            await HintFoxHarness.settle()
            XCTAssertEqual(chat.statusTextForTests, expected, name)
            XCTAssertEqual(harness.server.hintFoxKeys, [], "\(name): no HintFox network, no fabricated consent")
            XCTAssertEqual(harness.permissionCalls, 0, "\(name): no microphone")
            XCTAssertTrue(harness.sockets.isEmpty, name)
            XCTAssertTrue(harness.audios.isEmpty, name)
            XCTAssertNil(chat.presentedViewController, "\(name): no fake consent window")
            XCTAssertFalse(chat.isAgataVoiceRunning, name)
            windows.forEach { $0.isHidden = true; $0.rootViewController = nil }
            windows = []
        }
    }

    // MARK: Money never stops a running conversation

    func testMonthlyCapabilityRefreshDoesNotStopRunningConversationButWithdrawalDoes() async throws {
        for (name, refreshed, keeps) in [
            ("monthly limit", ["available": false, "reason": "VOICE_MONTHLY_LIMIT_REACHED"], true),
            ("pilot withdrawn", ["available": false, "reason": "DISABLED"], false),
        ] as [(String, [String: Any?], Bool)] {
            SessionStore.shared.chatVoicePersona = .hintFox
            let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
            harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
            let chat = try makeChat(harness)
            await HintFoxHarness.settle()
            let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
            header.sendActions(for: .touchUpInside)
            await settle(until: { !harness.sockets.isEmpty })
            let socket = try XCTUnwrap(harness.sockets.first, name)
            socket.open()
            socket.server(HintFoxFixture.productionReady())
            let audio = try XCTUnwrap(harness.audios.first, name)
            audio.capture(HintFoxFixture.pcm(10), end: harness.now)
            chat.refreshHintFoxCapabilityForTests(try decode(Self.with(HintFoxFixture.productionCapability(), refreshed)))
            await HintFoxHarness.settle()
            XCTAssertEqual(chat.isHintFoxVoiceRunning, keeps, name)
            XCTAssertEqual(socket.closed, !keeps, name)
            XCTAssertEqual(audio.stopped, !keeps, name)
            audio.capture(HintFoxFixture.pcm(20), end: harness.now + 20)
            socket.server(["type": "audio.delta", "seq": 0, "epoch": 0,
                           "audio": HintFoxFixture.pcm(1200).base64EncodedString()])
            let appends = socket.sent.filter { $0["type"] as? String == "audio.append" }.count
            XCTAssertEqual(appends, keeps ? 2 : 1, "\(name): microphone keeps streaming only when kept")
            XCTAssertEqual(audio.enqueued, keeps ? 1 : 0, name)
            if keeps {
                // Server "ended" with an unconfirmed usage receipt is accounting, not an error.
                socket.server(["type": "ended", "sessionId": HintFoxFixture.session, "state": "unknown",
                               "reason": "user"])
                await HintFoxHarness.settle()
                XCTAssertFalse(chat.isHintFoxVoiceRunning)
                XCTAssertEqual(chat.statusTextForTests, text("ended"), "no unknown-spend block, no code")
            }
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, "\(name): no automatic restart")
            XCTAssertFalse(harness.server.keys.contains { $0.contains("budget") }, name)
            windows.forEach { $0.isHidden = true; $0.rootViewController = nil }
            windows = []
        }
    }

    // MARK: Replacement: new request id, stale attempt can't open the mic

    func testNewTapReplacesSessionAndLateResponsesOfOldAttemptAreInert() async throws {
        let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
        let second = "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d"
        harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
        let voice = ChatHintFoxInlineVoice(deps: harness.deps)
        var ended: [ChatHintFoxError?] = []
        voice.onEnded = { ended.append($0) }
        // 1. First attempt: socket opened, ready not yet received.
        voice.tap(conversationId: HintFoxFixture.conversation, contract: .production, valid: { true })
        await settle(until: { !harness.sockets.isEmpty })
        let old = try XCTUnwrap(harness.sockets.first)
        old.open()
        XCTAssertEqual(old.types, ["start"])
        // 2. Explicit tap ends it: local first (WS closed, lease free), then the server stop.
        voice.tap(conversationId: HintFoxFixture.conversation, contract: .production, valid: { true })
        XCTAssertTrue(old.closed)
        XCTAssertNil(ChatAudioOwnership.shared.owner)
        XCTAssertFalse(voice.isRunning)
        // 3. A new explicit tap: new request id; the server closes our previous one itself.
        harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared(session: second))
        voice.tap(conversationId: HintFoxFixture.conversation, contract: .production, valid: { true })
        await settle(until: { harness.sockets.count == 2 })
        let fresh = try XCTUnwrap(harness.sockets.last)
        XCTAssertFalse(fresh === old)
        let ids = try harness.server.requests.filter { $0.url?.path.hasSuffix("/hintfox/sessions") == true }.map {
            try XCTUnwrap((JSONSerialization.jsonObject(with: XCTUnwrap($0.httpBody)) as? [String: Any])?["clientRequestId"]
                          as? String)
        }
        XCTAssertEqual(ids.count, 2)
        XCTAssertNotEqual(ids[0], ids[1], "new clientRequestId for each explicit tap")
        fresh.open()
        // 4. The OLD attempt's late ready must not open the microphone nor replace the new session.
        old.server(HintFoxFixture.productionReady())
        XCTAssertTrue(harness.audios.isEmpty, "late ready of the old attempt is inert")
        XCTAssertTrue(voice.isRunning)
        fresh.server(HintFoxFixture.productionReady(session: second))
        XCTAssertEqual(harness.audios.count, 1, "exactly one microphone")
        XCTAssertEqual(voice.session?.sessionId, second)
        XCTAssertEqual(ChatAudioOwnership.shared.owner, .hintFox)
        // 5. Late audio of the old attempt never reaches the new player.
        old.server(["type": "audio.delta", "seq": 0, "epoch": 0, "audio": HintFoxFixture.pcm(1200).base64EncodedString()])
        XCTAssertEqual(harness.audios.first?.enqueued, 0)
        voice.stop(reason: "user")
        await HintFoxHarness.settle()
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 2, "no automatic paid restart")
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.budgetKey), 0)
        XCTAssertEqual(harness.audios.first?.stopped, true)
    }

    func testLatePrepareOfStoppedAttemptIsReleasedAndNeverConnects() async throws {
        let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
        harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
        harness.server.hold(HintFoxFixtureServer.prepareKey)
        let voice = ChatHintFoxInlineVoice(deps: harness.deps)
        voice.tap(conversationId: HintFoxFixture.conversation, contract: .production, valid: { true })
        await settle(until: { harness.server.isWaiting(HintFoxFixtureServer.prepareKey) })
        voice.tap(conversationId: HintFoxFixture.conversation, contract: .production, valid: { true }) // stop
        XCTAssertNil(ChatAudioOwnership.shared.owner)
        harness.server.release(HintFoxFixtureServer.prepareKey)
        await settle(until: { harness.server.count(HintFoxFixtureServer.stopKey()) > 0 })
        XCTAssertTrue(harness.sockets.isEmpty, "late prepare never connects")
        XCTAssertTrue(harness.audios.isEmpty)
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 1, "late receipt is released")
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1)
        XCTAssertFalse(voice.isRunning)
    }

    // MARK: Localization

    func testFiveLocalizationsShareKeysPlaceholdersAndMonthlyText() throws {
        let languages = ["en", "ru", "uk", "es", "kk"]
        for table in ["HintFox", "Agata"] {
            var tables: [String: [String: String]] = [:]
            for language in languages {
                let path = try XCTUnwrap(Bundle.main.path(forResource: table, ofType: "strings",
                                                          inDirectory: nil, forLocalization: language), "\(table) \(language)")
                tables[language] = try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String])
            }
            let keys = Set(tables["en"]!.keys)
            XCTAssertTrue(keys.contains("monthlyLimit"), table)
            XCTAssertTrue(keys.contains("errorCode"), table)
            for language in languages {
                let values = tables[language]!
                XCTAssertEqual(Set(values.keys), keys, "\(table) \(language)")
                for (key, value) in values {
                    XCTAssertEqual(placeholders(value), placeholders(tables["en"]![key]!), "\(table) \(language) \(key)")
                    // No daily $5 / reserve / unknown-spend / old active-session text on the start path.
                    XCTAssertFalse(value.contains("$5"), "\(table) \(language) \(key)")
                }
                for gone in ["consentTitle", "consentMessage", "consentAccept", "budgetSummary", "checkingBudget",
                             "budgetUnavailable", "unknownSpend", "budgetReached", "budgetChanged", "agataActive",
                             "previousMessage", "previousStop", "checkPrevious", "recoveryReady", "budget"] {
                    XCTAssertNil(values[gone], "\(table) \(language) \(gone)")
                }
            }
            XCTAssertTrue(tables["ru"]!["monthlyLimit"]!.hasPrefix("Месячный лимит голоса исчерпан"), table)
        }
    }

    // MARK: Agata: no recovery gate, no financial stop

    func testAgataStartHasNoRecoveryGateAndMoneyNeverStopsItsConversation() throws {
        let inline = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatAgataInline.swift"), encoding: .utf8)
        let start = try XCTUnwrap(inline.components(separatedBy: "func start(conversationId:").last)
            .components(separatedBy: "func stop()").first ?? ""
        for gone in ["recoverChatAgata", "isRecovering", "onRecoveryOffer", "budget"] {
            XCTAssertFalse(start.contains(gone), gone)
            XCTAssertFalse(inline.contains(gone), gone)
        }
        let session = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatAgataSession.swift"), encoding: .utf8)
        XCTAssertFalse(session.contains("budgetExceeded == true"), "no financial stop of a running conversation")
        XCTAssertTrue(session.contains("requestId = UUID()"), "a new clientRequestId per session")
        XCTAssertEqual(ChatAgataFailure.messageKey(APIError.http(429, "VOICE_MONTHLY_LIMIT_REACHED")), "monthlyLimit")
        let monthly = NSLocalizedString("monthlyLimit", tableName: "Agata", comment: "")
        XCTAssertNotEqual(monthly, "monthlyLimit", "localized")
        // HintFox inline: no budget/consent/previous-session step remains.
        let fox = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatHintFoxInline.swift"), encoding: .utf8)
        for gone in ["http.budget", "onConsentRequest", "onPreviousSession", "budgetRevision", "unknownSpend"] {
            XCTAssertFalse(fox.contains(gone), gone)
        }
    }

    // MARK: Helpers

    private func placeholders(_ value: String) -> [String] {
        let regex = try! NSRegularExpression(pattern: "%(\\d+\\$)?[@dDuUxXfFeEgGcCsSpaAiIoO]")
        return regex.matches(in: value, range: NSRange(value.startIndex..., in: value)).map {
            String(value[Range($0.range, in: value)!])
        }.sorted()
    }
    private func sourcePath(_ relative: String) -> String {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent(relative).path
    }
    private func makeChat(_ harness: HintFoxHarness) throws -> ChatViewController {
        let suite = "ChatHintFoxDirectStartTests.\(UUID().uuidString)"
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
