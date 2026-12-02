import XCTest
import UIKit
@testable import TalkHint

/// 009: owner-only production pilot (v2) next to the unchanged 008 Dev contract (v1).
/// Fixtures only: no OpenAI, no Live, no real socket, microphone or speaker.
@MainActor
final class ChatHintFoxPilotTests: XCTestCase {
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

    // MARK: Helpers

    private final class Box {
        let voice: ChatHintFoxInlineVoice
        var statuses: [String?] = []
        var ended: [ChatHintFoxError?] = []
        var consent: (() -> Void)?
        init(_ voice: ChatHintFoxInlineVoice) { self.voice = voice }
    }

    private func coordinator(_ harness: HintFoxHarness) -> Box {
        let box = Box(ChatHintFoxInlineVoice(deps: harness.deps))
        // 012: end statuses carry "Code: X"; compare the explanation part here.
        box.voice.onStatus = { box.statuses.append(hintFoxPlain($0)) }
        box.voice.onEnded = { box.ended.append($0) }
        box.voice.onConsentRequest = { _, _, accept in box.consent = accept }
        return box
    }

    private func text(_ key: String) -> String { ChatHintFoxText.get(key) }

    /// Waits for an async fixture outcome instead of a fixed delay: under the full suite the
    /// fixture server can answer later than `settle()`'s ~100 ms. Assertions stay unchanged.
    private func settle(until condition: () -> Bool, timeout: TimeInterval = 5) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { await HintFoxHarness.settle(1) }
        await HintFoxHarness.settle(2)
    }

    private func tapToSocket(_ harness: HintFoxHarness, contract: ChatHintFoxSessionContract,
                             valid: @escaping () -> Bool = { true }) async throws -> (Box, FakeHintFoxSocket) {
        let box = coordinator(harness)
        box.voice.tap(conversationId: HintFoxFixture.conversation, contract: contract, maxSeconds: 300, valid: valid)
        await HintFoxHarness.settle()
        let accept = try XCTUnwrap(box.consent, "\(box.statuses)")
        accept()
        await settle(until: { !harness.sockets.isEmpty || !box.ended.isEmpty })
        let socket = try XCTUnwrap(harness.sockets.last, "\(box.statuses) \(harness.server.keys)")
        return (box, socket)
    }

    private func prepareRequest(_ harness: HintFoxHarness) throws -> (URLRequest, [String: Any]) {
        let request = try XCTUnwrap(harness.server.requests.first { $0.url?.path.hasSuffix("/hintfox/sessions") == true })
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        return (request, body)
    }

    private func decode(_ value: Any?) throws -> ChatCapabilities.HintFoxVoice? {
        var object: [String: Any] = ["ai": ["available": false], "voice": ["available": false],
                                     "attachments": ["available": false, "mimeTypes": [], "maxBytes": 1]]
        if let value { object["hintFoxVoice"] = value }
        return try JSONDecoder().decode(ChatCapabilities.self,
            from: JSONSerialization.data(withJSONObject: object)).hintFoxVoice
    }

    private static func with(_ base: [String: Any], _ changes: [String: Any?]) -> [String: Any] {
        var object = base
        for (key, value) in changes { object[key] = value } // nil removes the field
        return object
    }

    /// Every capability that must NOT start anything (009 list + 008 shapes).
    private static var incompatibleCapabilities: [(String, Any?)] {
        let prod = HintFoxFixture.productionCapability()
        let dev = HintFoxFixture.capability()
        return [
            ("absent", nil),
            ("bool true (007)", true),
            ("available-only", ["available": true]),
            ("available false", with(prod, ["available": false])),
            ("production v1", with(prod, ["contractVersion": 1])),
            ("production v1 rev 8", with(prod, ["contractVersion": 1, "clientRevisionRequired": 8, "ownerPilot": false])),
            ("production v2 without ownerPilot", with(prod, ["ownerPilot": nil])),
            ("production v2 ownerPilot false", with(prod, ["ownerPilot": false])),
            ("production v2 ownerPilot \"true\"", with(prod, ["ownerPilot": "true"])),
            ("production v2 ownerPilot 1", with(prod, ["ownerPilot": 1])),
            ("production v2 rev 8", with(prod, ["clientRevisionRequired": 8])),
            ("production v2 newer rev 10", with(prod, ["clientRevisionRequired": 10])),
            ("production v2 without rev", with(prod, ["clientRevisionRequired": nil])),
            ("production v2 other voice", with(prod, ["voice": "alloy"])),
            ("production v2 other model", with(prod, ["model": "gpt-4o"])),
            ("production v2 no model", with(prod, ["model": nil])),
            ("production v2 other transport", with(prod, ["transport": "webrtc"])),
            ("production v2 other scope", with(prod, ["budgetScope": "hintfox-only"])),
            ("production v3", with(prod, ["contractVersion": 3])),
            ("development v2", with(dev, ["contractVersion": 2])),
            ("development v2 pilot rev 9", with(prod, ["environment": "development"])),
            ("development ownerPilot true", with(dev, ["ownerPilot": true])),
            ("development ownerPilot garbage", with(dev, ["ownerPilot": "no"])),
            ("development newer rev 9", with(dev, ["clientRevisionRequired": 9])),
            ("unknown environment", with(prod, ["environment": "staging"])),
            ("test environment v1", with(dev, ["environment": "test"])),
        ]
    }

    // MARK: Capability → exactly two contracts

    func testCapabilityGrantsOnlyExactDevV1OrProductionPilotV2() throws {
        XCTAssertEqual(try decode(HintFoxFixture.capability())?.sessionContract, .development, "008 Dev unchanged")
        XCTAssertEqual(try decode(Self.with(HintFoxFixture.capability(), ["ownerPilot": false]))?.sessionContract,
                       .development, "009 Dev answer with ownerPilot:false")
        XCTAssertEqual(try decode(HintFoxFixture.productionCapability())?.sessionContract, .production)
        XCTAssertEqual(try decode(HintFoxFixture.productionCapability())?.supportsV1, false)
        for (name, value) in Self.incompatibleCapabilities {
            XCTAssertNil(try decode(value)?.sessionContract, name)
        }
        // The two snapshots and their wire values.
        XCTAssertEqual(ChatHintFoxSessionContract.development.contractVersion, 1)
        XCTAssertEqual(ChatHintFoxSessionContract.development.clientRevision, 8)
        XCTAssertFalse(ChatHintFoxSessionContract.development.ownerPilot)
        XCTAssertEqual(ChatHintFoxSessionContract.production.contractVersion, 2)
        XCTAssertEqual(ChatHintFoxSessionContract.production.clientRevision, 9)
        XCTAssertTrue(ChatHintFoxSessionContract.production.ownerPilot)
        // Build/origin: the release app on talkhint.app may run only the pilot; the Dev app
        // on *.replit.dev only v1. The baseURL is never switched to reach the other one.
        let release = URL(string: "https://talkhint.app")!, dev = URL(string: "https://abc-1.replit.dev")!
        XCTAssertTrue(ChatHintFoxSessionContract.production.allowsClient(build: .productionOwnerPilot, origin: release))
        XCTAssertFalse(ChatHintFoxSessionContract.production.allowsClient(build: .productionOwnerPilot, origin: dev))
        XCTAssertFalse(ChatHintFoxSessionContract.production.allowsClient(build: .development, origin: dev))
        XCTAssertFalse(ChatHintFoxSessionContract.production.allowsClient(build: .isolated, origin: release))
        XCTAssertTrue(ChatHintFoxSessionContract.development.allowsClient(build: .development, origin: dev))
        XCTAssertFalse(ChatHintFoxSessionContract.development.allowsClient(build: .productionOwnerPilot, origin: release))
        XCTAssertFalse(ChatHintFoxSessionContract.development.allowsClient(build: .development, origin: release))
        // Old shapes still decode without a crash.
        XCTAssertEqual(try decode(false)?.available, false)
        XCTAssertEqual(try decode(["available": true, "ownerPilot": NSNull()])?.ownerPilot, nil)
    }

    func testIncompatibleCapabilitiesMakeNoHintFoxTrafficPermissionOrAgataFallback() async throws {
        for (name, value) in Self.incompatibleCapabilities {
            SessionStore.shared.chatVoicePersona = .hintFox
            // Non-object shapes (the 007 bool) are covered by the decode test; here they are "absent".
            let harness = HintFoxHarness(hintFox: value as? [String: Any])
            let chat = try makeChat(harness)
            await HintFoxHarness.settle()
            let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
            XCTAssertFalse(header.voiceAvailable, name)
            header.sendActions(for: .touchUpInside)
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.server.hintFoxKeys, [], name)
            XCTAssertEqual(harness.permissionCalls, 0, name)
            XCTAssertTrue(harness.sockets.isEmpty, name)
            XCTAssertTrue(harness.audios.isEmpty, name)
            XCTAssertFalse(chat.isAgataVoiceRunning, "\(name): never a fallback to Agata")
            XCTAssertFalse(harness.server.keys.contains { $0.contains("/agata") }, name)
            XCTAssertEqual(harness.server.count("GET /api/chat-v1/capabilities"), 1, "\(name): normal load only")
            XCTAssertNil(ChatAudioOwnership.shared.owner)
            windows.forEach { $0.isHidden = true; $0.rootViewController = nil }
            windows = []
        }
    }

    // MARK: Full fixture paths

    func testProductionPilotFullPathUsesRevision9BodyStartAndReady2() async throws {
        let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
        harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
        let (box, socket) = try await tapToSocket(harness, contract: .production)
        let (prepare, body) = try prepareRequest(harness)
        XCTAssertEqual(prepare.value(forHTTPHeaderField: "X-TalkHint-Voice-Revision"), "9")
        XCTAssertEqual(prepare.value(forHTTPHeaderField: "Authorization"), "Bearer \(HintFoxFixture.bearer)")
        XCTAssertEqual(Set(body.keys), ["clientRequestId", "contractVersion", "language", "consent"],
                       "strict body: no ownerPilot/environment/model/voice/budget")
        XCTAssertEqual(ChatHintFoxStrict.int(body["contractVersion"]), 2)
        let consent = try XCTUnwrap(body["consent"] as? [String: Any])
        XCTAssertEqual(Set(consent.keys), ["accepted", "budgetScope", "budgetRevision"])
        XCTAssertEqual(consent["budgetScope"] as? String, "chat-voice-shared")
        XCTAssertEqual(consent["budgetRevision"] as? String, HintFoxFixture.revision)
        XCTAssertEqual(harness.log.all.prefix(4).map { $0 }, ["http \(HintFoxFixtureServer.budgetKey)", "permission",
            "http \(HintFoxFixtureServer.prepareKey)", "ws connect"])
        XCTAssertEqual(socket.request.url?.absoluteString, "wss://talkhint-native-tests.invalid/chat-hintfox-stream")
        XCTAssertEqual(socket.request.value(forHTTPHeaderField: "X-TalkHint-Voice-Token"), HintFoxFixture.ticket)
        XCTAssertNil(socket.request.url?.query)
        XCTAssertTrue(harness.audios.isEmpty)
        socket.open()
        XCTAssertEqual(socket.types, ["start"])
        XCTAssertEqual(ChatHintFoxStrict.int(socket.sent[0]["contractVersion"]), 2)
        XCTAssertEqual(socket.sent[0]["sessionId"] as? String, HintFoxFixture.session)
        XCTAssertEqual(Set(socket.sent[0].keys), ["type", "contractVersion", "sessionId"])
        XCTAssertTrue(harness.audios.isEmpty, "no PCM before a verified ready")
        socket.server(HintFoxFixture.productionReady())
        let audio = try XCTUnwrap(harness.audios.first)
        XCTAssertTrue(audio.started)
        audio.capture(HintFoxFixture.pcm(10), end: harness.now)
        XCTAssertEqual(socket.sent.filter { $0["type"] as? String == "audio.append" }.count, 1)
        socket.server(["type": "audio.delta", "seq": 0, "epoch": 0, "audio": HintFoxFixture.pcm(1200).base64EncodedString()])
        XCTAssertEqual(audio.enqueued, 1)
        XCTAssertEqual(box.voice.contract, .production)
        box.voice.stop(reason: "user")
        await HintFoxHarness.settle()
        XCTAssertNil(box.voice.contract, "snapshot is cancelled with the session")
    }

    func testDevContractStillUsesRevision8BodyStartAndReady1() async throws {
        let harness = HintFoxHarness()
        let (box, socket) = try await tapToSocket(harness, contract: .development)
        let (prepare, body) = try prepareRequest(harness)
        XCTAssertEqual(prepare.value(forHTTPHeaderField: "X-TalkHint-Voice-Revision"), "8")
        XCTAssertEqual(ChatHintFoxStrict.int(body["contractVersion"]), 1)
        XCTAssertEqual(Set(body.keys), ["clientRequestId", "contractVersion", "language", "consent"])
        socket.open()
        XCTAssertEqual(ChatHintFoxStrict.int(socket.sent[0]["contractVersion"]), 1)
        // A 009 Dev server adds consistent identity to ready; the 008 shape without it also works.
        var ready = HintFoxFixture.ready()
        ready["contractVersion"] = 1; ready["environment"] = "development"; ready["ownerPilot"] = false
        socket.server(ready)
        XCTAssertEqual(harness.audios.first?.started, true)
        box.voice.stop(reason: "user")
        await HintFoxHarness.settle()
        // Dev 201 with consistent new fields is accepted too.
        let second = HintFoxHarness()
        var prepared = HintFoxFixture.prepared()
        prepared["contractVersion"] = 1; prepared["environment"] = "development"; prepared["ownerPilot"] = false
        second.server.respond(HintFoxFixtureServer.prepareKey, 201, prepared)
        let (box2, socket2) = try await tapToSocket(second, contract: .development)
        socket2.open()
        socket2.server(HintFoxFixture.ready())
        XCTAssertEqual(second.audios.first?.started, true, "008 ready without identity fields")
        box2.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    // MARK: Mismatch in 201 / ready

    func testPrepareIdentityMismatchStopsPreparedSessionWithoutSocket() async throws {
        let prod = HintFoxFixture.productionPrepared()
        let dev = HintFoxFixture.prepared()
        let cases: [(String, ChatHintFoxSessionContract, [String: Any])] = [
            ("prod without identity (008 shape)", .production, dev),
            ("prod ownerPilot missing", .production, Self.with(prod, ["ownerPilot": nil])),
            ("prod ownerPilot false", .production, Self.with(prod, ["ownerPilot": false])),
            ("prod ownerPilot string", .production, Self.with(prod, ["ownerPilot": "true"])),
            ("prod ownerPilot 1", .production, Self.with(prod, ["ownerPilot": 1])),
            ("prod environment development", .production, Self.with(prod, ["environment": "development"])),
            ("prod contractVersion 1", .production, Self.with(prod, ["contractVersion": 1])),
            ("prod contractVersion true", .production, Self.with(prod, ["contractVersion": true])),
            ("dev answered as production", .development, prod),
            ("dev ownerPilot true", .development, Self.with(dev, ["ownerPilot": true])),
            ("dev contractVersion 2", .development, Self.with(dev, ["contractVersion": 2])),
            ("dev environment production", .development, Self.with(dev, ["environment": "production"])),
        ]
        for (name, contract, body) in cases {
            let harness = HintFoxHarness()
            harness.server.respond(HintFoxFixtureServer.prepareKey, 201, body)
            let box = coordinator(harness)
            box.voice.tap(conversationId: HintFoxFixture.conversation, contract: contract, maxSeconds: 300, valid: { true })
            await settle(until: { box.consent != nil })
            box.consent?()
            // Wait for the outcome, not a fixed delay (a slow fixture answer leaked the lease
            // into the next case and cascaded failures).
            await settle(until: { !box.ended.isEmpty && harness.server.count(HintFoxFixtureServer.stopKey()) > 0 })
            XCTAssertTrue(harness.sockets.isEmpty, name)
            XCTAssertTrue(harness.audios.isEmpty, name)
            XCTAssertEqual(box.statuses.last ?? nil, text("protocolError"), name)
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, "\(name): no retry/fallback")
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 1, "\(name): prepared session is stopped")
            XCTAssertNil(ChatAudioOwnership.shared.owner, name)
            XCTAssertNil(box.voice.contract, name)
        }
    }

    func testReadyIdentityMismatchStopsBeforePCM() async throws {
        let prod = HintFoxFixture.productionReady()
        let cases: [(String, ChatHintFoxSessionContract, [String: Any])] = [
            ("prod 008 ready", .production, HintFoxFixture.ready()),
            ("prod ownerPilot false", .production, Self.with(prod, ["ownerPilot": false])),
            ("prod ownerPilot missing", .production, Self.with(prod, ["ownerPilot": nil])),
            ("prod ownerPilot 1", .production, Self.with(prod, ["ownerPilot": 1])),
            ("prod environment development", .production, Self.with(prod, ["environment": "development"])),
            ("prod contractVersion 1", .production, Self.with(prod, ["contractVersion": 1])),
            ("prod other voice", .production, Self.with(prod, ["voice": "alloy"])),
            ("dev ready as production", .development, prod),
            ("dev ownerPilot true", .development, Self.with(HintFoxFixture.ready(), ["ownerPilot": true])),
        ]
        for (name, contract, ready) in cases {
            let harness = HintFoxHarness()
            if contract == .production {
                harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
            }
            let (box, socket) = try await tapToSocket(harness, contract: contract)
            socket.open()
            socket.server(ready)
            XCTAssertTrue(harness.audios.isEmpty, "\(name): microphone never opens")
            XCTAssertEqual(box.ended.count, 1, name)
            XCTAssertEqual(box.ended.first??.messageKey, "protocolError", name)
            XCTAssertTrue(socket.closed, name)
            XCTAssertEqual(socket.types, ["start", "stop"], name)
            XCTAssertFalse(socket.sent.contains { $0["type"] as? String == "audio.append" }, name)
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 1, "\(name): server stop")
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, "\(name): no retry")
            XCTAssertEqual(harness.sockets.count, 1, name)
        }
    }

    // MARK: Frozen snapshot vs. refreshed capability / cancel at each await

    func testRefreshedCapabilityCannotMixVersionsAcrossAwaits() async throws {
        // 1. Capability flips Dev → production during the budget await: the old snapshot dies.
        do {
            let harness = HintFoxHarness()
            var current: ChatHintFoxSessionContract? = .development
            harness.server.hold(HintFoxFixtureServer.budgetKey)
            let box = coordinator(harness)
            box.voice.tap(conversationId: HintFoxFixture.conversation, contract: .development, maxSeconds: 300,
                          valid: { current == .development })
            await HintFoxHarness.settle(4)
            current = .production
            harness.server.release(HintFoxFixtureServer.budgetKey)
            await HintFoxHarness.settle()
            XCTAssertNil(box.consent)
            XCTAssertEqual(harness.permissionCalls, 0)
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 0)
        }
        // 2. Flip while the consent alert is open: accept is inert.
        do {
            let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
            var current: ChatHintFoxSessionContract? = .production
            let box = coordinator(harness)
            box.voice.tap(conversationId: HintFoxFixture.conversation, contract: .production, maxSeconds: 300,
                          valid: { current == .production })
            await HintFoxHarness.settle()
            current = .development
            box.consent?()
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.permissionCalls, 0)
            XCTAssertEqual(harness.server.hintFoxKeys, [HintFoxFixtureServer.budgetKey])
        }
        // 3. Capability disappears during the permission prompt: no prepare.
        do {
            let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
            var current: ChatHintFoxSessionContract? = .production
            harness.holdPermission = true
            let box = coordinator(harness)
            box.voice.tap(conversationId: HintFoxFixture.conversation, contract: .production, maxSeconds: 300,
                          valid: { current == .production })
            await HintFoxHarness.settle()
            box.consent?()
            await HintFoxHarness.settle(4)
            XCTAssertTrue(harness.permissionPending)
            current = nil
            harness.releasePermission(true)
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 0)
            XCTAssertTrue(harness.sockets.isEmpty)
            XCTAssertNil(ChatAudioOwnership.shared.owner)
            box.voice.stop(reason: "user")
        }
        // 4. Flip during prepare: header/body stay those of the snapshot; the late receipt is stopped.
        do {
            let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
            harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
            harness.server.hold(HintFoxFixtureServer.prepareKey)
            var current: ChatHintFoxSessionContract? = .production
            let box = coordinator(harness)
            box.voice.tap(conversationId: HintFoxFixture.conversation, contract: .production, maxSeconds: 300,
                          valid: { current == .production })
            await HintFoxHarness.settle()
            box.consent?()
            await HintFoxHarness.settle(4)
            XCTAssertTrue(harness.server.isWaiting(HintFoxFixtureServer.prepareKey))
            current = .development
            harness.server.release(HintFoxFixtureServer.prepareKey)
            await HintFoxHarness.settle()
            let (prepare, body) = try prepareRequest(harness)
            XCTAssertEqual(prepare.value(forHTTPHeaderField: "X-TalkHint-Voice-Revision"), "9")
            XCTAssertEqual(ChatHintFoxStrict.int(body["contractVersion"]), 2)
            XCTAssertTrue(harness.sockets.isEmpty, "late prepare must not connect")
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 1)
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1)
            box.voice.stop(reason: "user")
        }
        // 5. Flip after the socket opened: a late ready opens nothing.
        do {
            let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
            harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
            var current: ChatHintFoxSessionContract? = .production
            let (box, socket) = try await tapToSocket(harness, contract: .production, valid: { current == .production })
            socket.open()
            XCTAssertEqual(ChatHintFoxStrict.int(socket.sent.first?["contractVersion"]), 2)
            current = nil
            socket.server(HintFoxFixture.productionReady())
            XCTAssertTrue(harness.audios.isEmpty, "late ready after capability loss")
            box.voice.stop(reason: "user")
            await HintFoxHarness.settle()
        }
        // 6. Stop / background / persona change while production is live: local audio first.
        for reason in ["user", "background", "persona_changed", "audio_interruption"] {
            let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
            harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
            let (box, socket) = try await tapToSocket(harness, contract: .production)
            socket.open()
            socket.server(HintFoxFixture.productionReady())
            let audio = try XCTUnwrap(harness.audios.first)
            box.voice.stop(reason: reason)
            XCTAssertTrue(audio.stopped, reason)
            XCTAssertNil(ChatAudioOwnership.shared.owner, reason)
            XCTAssertEqual(socket.sent.last?["type"] as? String, "stop", reason)
            XCTAssertEqual(socket.sent.last?["reason"] as? String, reason)
            XCTAssertNil(box.voice.contract, reason)
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 1, reason)
        }
    }

    // MARK: Refusals and revocation

    func testPilotRefusalsAndAccessRevokedReleaseAudioWithoutPaidReconnect() async throws {
        let refusals: [(Int, String, String)] = [
            (503, "HINTFOX_DISABLED", "disabled"), (403, "OWNER_ONLY", "disabled"),
            (426, "CLIENT_UPGRADE_REQUIRED", "upgradeRequired"), (409, "USAGE_UNRECONCILED", "unknownSpend"),
            (409, "SOMETHING_NEW", "error"), (429, "SHARED_VOICE_BUDGET_REACHED", "budgetReached")]
        for (status, code, key) in refusals {
            let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
            harness.server.respond(HintFoxFixtureServer.prepareKey, status, ["error": code])
            let box = coordinator(harness)
            box.voice.tap(conversationId: HintFoxFixture.conversation, contract: .production, maxSeconds: 300,
                          valid: { true })
            await settle(until: { box.consent != nil })
            box.consent?()
            await settle(until: { !box.ended.isEmpty })
            XCTAssertEqual(box.statuses.last ?? nil, text(key), code)
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, code)
            XCTAssertTrue(harness.sockets.isEmpty, code)
            XCTAssertTrue(harness.audios.isEmpty, code)
            XCTAssertNil(ChatAudioOwnership.shared.owner, code)
            XCTAssertFalse(harness.server.keys.contains { $0.contains("/agata") }, code)
        }
        // WS upgrade refused with 403/426/503: explicit, no second socket.
        for status in [403, 426, 503] {
            let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
            harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
            let (box, socket) = try await tapToSocket(harness, contract: .production)
            socket.drop(httpStatus: status)
            await settle(until: { !box.ended.isEmpty })
            XCTAssertEqual(box.ended.first??.revokesAccess, true, "\(status)")
            XCTAssertEqual(harness.sockets.count, 1)
            XCTAssertTrue(harness.audios.isEmpty)
        }
        // Live production session revoked by the server: mic/speaker off at once, clear text,
        // captions kept, no restart; stop/reconcile stay allowed although the pilot is off.
        let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
        harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
        harness.server.respond(HintFoxFixtureServer.stopKey(), 200, HintFoxFixture.status("stopping"))
        let (box, socket) = try await tapToSocket(harness, contract: .production)
        var partials: [String] = []
        box.voice.onPartial = { _, _, text in partials.append(text) }
        socket.open()
        socket.server(HintFoxFixture.productionReady())
        let audio = try XCTUnwrap(harness.audios.first)
        socket.server(["type": "transcript.partial", "segmentId": UUID().uuidString.lowercased(), "role": "user",
                       "text": "привет"])
        socket.server(["type": "error", "code": "HINTFOX_ACCESS_REVOKED", "fatal": true, "retryable": false,
                       "sessionId": HintFoxFixture.session])
        XCTAssertTrue(audio.stopped)
        XCTAssertEqual(audio.permit?.isValid, false)
        XCTAssertNil(ChatAudioOwnership.shared.owner)
        XCTAssertTrue(socket.closed)
        XCTAssertEqual(box.ended.first??.code, "HINTFOX_ACCESS_REVOKED")
        XCTAssertEqual(box.ended.first??.revokesAccess, true)
        XCTAssertEqual(box.statuses.last ?? nil, text("accessRevoked"))
        XCTAssertNotEqual(text("accessRevoked"), "accessRevoked", "localized")
        XCTAssertEqual(partials, ["привет"], "transcript is not deleted")
        await settle(until: { harness.server.count(HintFoxFixtureServer.reconcileKey()) > 0 })
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 1)
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.reconcileKey()), 1)
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, "no paid reconnect")
        XCTAssertEqual(harness.sockets.count, 1)
    }

    func testAccessRevokedDisablesFoxInChatUntilCapabilitiesReload() async throws {
        SessionStore.shared.chatVoicePersona = .hintFox
        let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
        harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
        let chat = try makeChat(harness)
        chat.hintFoxConsentFixture = { _, accept in accept() }
        await HintFoxHarness.settle()
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        XCTAssertTrue(header.voiceAvailable, "production pilot capability enables the fox")
        XCTAssertFalse(header.foxView.isHidden)
        header.sendActions(for: .touchUpInside)
        await HintFoxHarness.settle()
        let socket = try XCTUnwrap(harness.sockets.first, "\(harness.server.keys)")
        let (prepare, body) = try prepareRequest(harness)
        XCTAssertEqual(prepare.value(forHTTPHeaderField: "X-TalkHint-Voice-Revision"), "9")
        XCTAssertEqual(ChatHintFoxStrict.int(body["contractVersion"]), 2)
        socket.open()
        socket.server(HintFoxFixture.productionReady())
        XCTAssertTrue(chat.isHintFoxVoiceRunning)
        socket.server(["type": "error", "code": "HINTFOX_ACCESS_REVOKED", "fatal": true, "retryable": false,
                       "sessionId": HintFoxFixture.session])
        await HintFoxHarness.settle()
        XCTAssertFalse(chat.isHintFoxVoiceRunning)
        XCTAssertFalse(header.voiceAvailable, "fox inactive after revocation")
        XCTAssertNil(ChatAudioOwnership.shared.owner)
        // 012: the label shows the explanation plus "Code: HINTFOX_ACCESS_REVOKED".
        XCTAssertTrue(all(chat.view, UILabel.self).contains {
            hintFoxPlain($0.text) == text("accessRevoked") && $0.text?.contains("HINTFOX_ACCESS_REVOKED") == true
        })
        let before = harness.server.hintFoxKeys.filter { $0.contains("budget") || $0.contains("/conversations/") }
        header.sendActions(for: .touchUpInside)
        await HintFoxHarness.settle()
        XCTAssertEqual(harness.server.hintFoxKeys.filter { $0.contains("budget") || $0.contains("/conversations/") },
                       before, "a new tap without capability makes no HintFox request")
        XCTAssertEqual(harness.sockets.count, 1)
        XCTAssertFalse(chat.isAgataVoiceRunning)
    }

    // MARK: Chat helpers

    private func makeChat(_ harness: HintFoxHarness) throws -> ChatViewController {
        let suite = "ChatHintFoxPilotTests.\(UUID().uuidString)"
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
