import XCTest
import UIKit
@testable import TalkHint

/// 008: HintFox second voice over the same chat — fixtures only (no paid network, no Live).
@MainActor
final class ChatHintFoxVoiceTests: XCTestCase {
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

    private struct Run {
        let voice: ChatHintFoxInlineVoice
        var statuses: [String?] = []
        var rawStatuses: [String?] = []
        var ended: [ChatHintFoxError?] = []
        var latency: [ChatVoiceLatencyReport] = []
        var phases: [ChatVoiceOrbView.Phase] = []
        var partials: [(String, String, String)] = []
        var saved: [ChatHintFoxSavedLine] = []
    }
    private final class Box { var run: Run; init(_ run: Run) { self.run = run } }

    private func coordinator(_ harness: HintFoxHarness) -> Box {
        let voice = ChatHintFoxInlineVoice(deps: harness.deps)
        let box = Box(Run(voice: voice))
        // 012: end statuses carry "Code: X"; `statuses` keeps the explanation, `rawStatuses` all.
        voice.onStatus = { box.run.statuses.append(hintFoxPlain($0)); box.run.rawStatuses.append($0) }
        voice.onEnded = { box.run.ended.append($0) }
        voice.onLatency = { box.run.latency.append($0) }
        voice.onPhase = { phase, _ in box.run.phases.append(phase) }
        voice.onPartial = { box.run.partials.append(($0, $1, $2)) }
        voice.onSaved = { line, _ in box.run.saved.append(line) }
        return box
    }

    private func text(_ key: String) -> String { ChatHintFoxText.get(key) }

    /// 014: tap → permission → prepare → WS (not yet open). No budget read, no consent.
    private func startToSocket(_ harness: HintFoxHarness, valid: @escaping () -> Bool = { true }) async throws
        -> (Box, FakeHintFoxSocket) {
        let box = coordinator(harness)
        box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: valid)
        await HintFoxHarness.settle()
        let socket = try XCTUnwrap(harness.sockets.last, "\(box.run.statuses) \(harness.server.keys)")
        return (box, socket)
    }

    private func startToReady(_ harness: HintFoxHarness) async throws -> (Box, FakeHintFoxSocket, FakeHintFoxAudio) {
        let (box, socket) = try await startToSocket(harness)
        socket.open()
        socket.server(HintFoxFixture.ready())
        await HintFoxHarness.settle(3)
        let audio = try XCTUnwrap(harness.audios.last)
        return (box, socket, audio)
    }

    private func delta(_ seq: Int, epoch: Int = 0, _ pcm: Data = HintFoxFixture.pcm(1200)) -> [String: Any] {
        ["type": "audio.delta", "seq": seq, "epoch": epoch, "audio": pcm.base64EncodedString()]
    }

    // MARK: Capability

    func testCapabilityRequiresExactV1DevContract() throws {
        func decode(_ value: Any?) throws -> ChatCapabilities.HintFoxVoice? {
            var object: [String: Any] = ["ai": ["available": false], "voice": ["available": false],
                                         "attachments": ["available": false, "mimeTypes": [], "maxBytes": 1]]
            if let value { object["hintFoxVoice"] = value }
            return try JSONDecoder().decode(ChatCapabilities.self,
                from: JSONSerialization.data(withJSONObject: object)).hintFoxVoice
        }
        XCTAssertNil(try decode(nil))
        XCTAssertEqual(try decode(true)?.supportsV1, false, "007 bool shape is not a v1 contract")
        XCTAssertEqual(try decode(["available": true])?.supportsV1, false)
        XCTAssertEqual(try decode(HintFoxFixture.capability(available: false))?.supportsV1, false)
        XCTAssertEqual(try decode(HintFoxFixture.capability(environment: "production"))?.supportsV1, false)
        XCTAssertEqual(try decode(HintFoxFixture.capability(contractVersion: 2))?.supportsV1, false)
        XCTAssertEqual(try decode(HintFoxFixture.capability(transport: "webrtc"))?.supportsV1, false)
        var newer = HintFoxFixture.capability(); newer["clientRevisionRequired"] = 9
        XCTAssertEqual(try decode(newer)?.supportsV1, false)
        var badType = HintFoxFixture.capability(); badType["contractVersion"] = "1"
        XCTAssertEqual(try decode(badType)?.supportsV1, false)
        var disabled = HintFoxFixture.capability(available: false); disabled["reason"] = "DISABLED"
        XCTAssertEqual(try decode(disabled)?.reason, "DISABLED")
        XCTAssertEqual(try decode(HintFoxFixture.capability())?.supportsV1, true)
    }

    func testUnsupportedCapabilityTapMakesNoRequestsCaptureOrPermissionPrompt() async throws {
        let variants: [[String: Any]?] = [nil, HintFoxFixture.capability(available: false),
            HintFoxFixture.capability(environment: "production"), HintFoxFixture.capability(contractVersion: 2),
            ["available": true]]
        for variant in variants {
            SessionStore.shared.chatVoicePersona = .hintFox
            let harness = HintFoxHarness(hintFox: variant)
            let chat = try makeChat(harness)
            await HintFoxHarness.settle()
            let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
            // 010: the fox stays tappable and opaque; the tap only explains why.
            XCTAssertFalse(header.voiceAvailable, "\(String(describing: variant))")
            XCTAssertEqual(header.alpha, 1, accuracy: 0.001)
            XCTAssertTrue(header.orbHost.view.isHidden, "fox, never a ball, for HintFox")
            XCTAssertFalse(header.foxView.isHidden)
            header.sendActions(for: .touchUpInside)
            chat.hintFoxVoiceForTests.tap(conversationId: HintFoxFixture.conversation,
                                          valid: { false }) // even a direct call fails closed
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.server.hintFoxKeys, [], "\(String(describing: variant))")
            XCTAssertEqual(harness.permissionCalls, 0)
            XCTAssertTrue(harness.sockets.isEmpty)
            XCTAssertTrue(harness.audios.isEmpty)
            XCTAssertFalse(chat.isAgataVoiceRunning, "never a fallback to Agata")
            XCTAssertFalse(harness.server.keys.contains { $0.contains("/agata") })
            XCTAssertNil(ChatAudioOwnership.shared.owner)
            windows.forEach { $0.isHidden = true; $0.rootViewController = nil }
            windows = []
        }
    }

    func testAgataPersonaKeepsItsOwnPathAndNeverTouchesHintFox() async throws {
        SessionStore.shared.chatVoicePersona = .agata
        let harness = HintFoxHarness()
        let chat = try makeChat(harness)
        await HintFoxHarness.settle()
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        XCTAssertFalse(header.orbHost.view.isHidden, "Agata keeps her 80 pt orb")
        XCTAssertTrue(header.foxView.isHidden)
        header.sendActions(for: .touchUpInside)
        await HintFoxHarness.settle()
        XCTAssertEqual(harness.server.hintFoxKeys, [])
        XCTAssertEqual(harness.permissionCalls, 0)
        XCTAssertTrue(harness.sockets.isEmpty)
        // Agata's own API surface is unchanged: create / status / stop / reconcile / recovery only.
        let agataAPI = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatAgataAPI.swift"), encoding: .utf8)
        XCTAssertFalse(agataAPI.contains("hintfox"))
        let agataSession = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatAgataSession.swift"), encoding: .utf8)
        XCTAssertFalse(agataSession.contains("HintFox"))
        XCTAssertTrue(agataSession.contains("createChatAgata"))
    }

    // MARK: Allowed fixture session

    func testFixtureSessionPrepareSocketStartReadyThenPCM() async throws {
        let harness = HintFoxHarness()
        let (box, socket) = try await startToSocket(harness)
        // Prepare: strict body, revision header, same login, no-store.
        let prepare = try XCTUnwrap(harness.server.requests.first { $0.url?.path.hasSuffix("/hintfox/sessions") == true })
        XCTAssertEqual(prepare.value(forHTTPHeaderField: "X-TalkHint-Voice-Revision"), "8")
        XCTAssertEqual(prepare.value(forHTTPHeaderField: "Authorization"), "Bearer \(HintFoxFixture.bearer)")
        XCTAssertEqual(prepare.value(forHTTPHeaderField: "Cache-Control"), "no-store")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(prepare.httpBody)) as? [String: Any])
        // 014: no `consent` field — the explicit tap is the start.
        XCTAssertEqual(Set(body.keys), ["clientRequestId", "contractVersion", "language", "voiceLanguage"])
        XCTAssertEqual(body["contractVersion"] as? Int, 1)
        XCTAssertTrue(["ru", "en", "es"].contains(body["language"] as? String ?? ""))
        XCTAssertEqual(body["voiceLanguage"] as? String, "ru", "022: no choice → ru")
        XCTAssertTrue(ChatHintFoxContract.isUUID(body["clientRequestId"] as? String))
        // Order: permission → prepare → socket. No budget/recovery read before the start.
        XCTAssertEqual(harness.log.all.prefix(3).map { $0 }, ["permission",
            "http \(HintFoxFixtureServer.prepareKey)", "ws connect"])
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.budgetKey), 0)
        // WS: same origin, socket path, headers, no query; ticket only in its header.
        XCTAssertEqual(socket.request.url?.absoluteString, "wss://talkhint-native-tests.invalid/chat-hintfox-stream")
        XCTAssertNil(socket.request.url?.query)
        XCTAssertEqual(socket.request.value(forHTTPHeaderField: "X-TalkHint-Voice-Token"), HintFoxFixture.ticket)
        XCTAssertEqual(socket.request.value(forHTTPHeaderField: "Authorization"), "Bearer \(HintFoxFixture.bearer)")
        XCTAssertNil(socket.request.value(forHTTPHeaderField: "Origin"))
        XCTAssertNil(socket.request.value(forHTTPHeaderField: "Sec-WebSocket-Protocol"))
        XCTAssertTrue(socket.sent.isEmpty, "nothing before 101")
        XCTAssertTrue(harness.audios.isEmpty, "no capture before ready")
        socket.open()
        XCTAssertEqual(socket.types, ["start"])
        XCTAssertEqual(socket.sent[0]["sessionId"] as? String, HintFoxFixture.session)
        XCTAssertEqual(socket.sent[0]["contractVersion"] as? Int, 1)
        XCTAssertTrue(harness.audios.isEmpty, "microphone stays closed until ready")
        socket.server(HintFoxFixture.ready())
        let audio = try XCTUnwrap(harness.audios.first)
        XCTAssertTrue(audio.started)
        // Microphone frames → audio.append with serial seq from 0.
        for index in 0..<3 { audio.capture(HintFoxFixture.pcm(Int16(index * 10)), end: harness.now + Int64(index * 20)) }
        let appends = socket.sent.filter { $0["type"] as? String == "audio.append" }
        XCTAssertEqual(appends.map { $0["seq"] as? Int }, [0, 1, 2])
        for frame in appends {
            XCTAssertEqual(Data(base64Encoded: frame["audio"] as? String ?? "")?.count, 960)
            XCTAssertEqual(Set(frame.keys), ["type", "seq", "audio"])
        }
        // Server audio streams straight into the bounded player.
        socket.server(delta(0)); socket.server(delta(1))
        XCTAssertEqual(audio.enqueued, 2)
        XCTAssertEqual(audio.queuedMs, 40)
        // Ping/pong.
        let ping = UUID().uuidString.lowercased()
        socket.server(["type": "ping", "id": ping])
        XCTAssertEqual(socket.sent.last?["type"] as? String, "pong")
        XCTAssertEqual(socket.sent.last?["id"] as? String, ping)
        // The single-use ticket is never re-sent nor reused: one socket, one prepare.
        XCTAssertEqual(harness.sockets.count, 1)
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1)
        XCTAssertFalse(socket.sent.contains { "\($0)".contains(HintFoxFixture.ticket) })
        XCTAssertTrue(box.run.voice.isRunning)
        box.run.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    // MARK: 022: conversation language, not interface language

    private func preparedBody(_ harness: HintFoxHarness) throws -> [String: Any] {
        let prepare = try XCTUnwrap(harness.server.requests.last { $0.url?.path.hasSuffix("/hintfox/sessions") == true })
        return try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(prepare.httpBody)) as? [String: Any])
    }

    func testVoiceLanguageComesFromConversationChoiceNotInterface() async throws {
        // Mapping: no / unknown choice → ru; explicit ru/en/es kept. UI is not an input.
        for (selected, expected) in [(nil, "ru"), ("", "ru"), ("fr", "ru"), ("ru", "ru"), ("ru-RU", "ru"),
                                     ("en", "en"), ("es", "es"), ("ES", "es")] as [(String?, String)] {
            XCTAssertEqual(ChatHintFoxContract.voiceLanguage(selected: selected), expected, "\(String(describing: selected))")
        }
        // UI=en + conversation ru → voiceLanguage ru; legacy `language` stays the UI value.
        let request = ChatHintFoxStartRequest(persona: .hintFox, conversationId: HintFoxFixture.conversation,
            language: ChatHintFoxContract.language("en-US"),
            voiceLanguage: ChatHintFoxContract.voiceLanguage(selected: "ru"),
            clientRequestId: UUID(), generation: 1)
        let body = ChatHintFoxHTTP.prepareBody(request)
        XCTAssertEqual(body["language"] as? String, "en")
        XCTAssertEqual(body["voiceLanguage"] as? String, "ru")
        // Full tap path: each tap freezes the current choice; only the prepare body changes.
        for (selected, expected) in [(nil, "ru"), ("ru", "ru"), ("en", "en"), ("es", "es")] as [(String?, String)] {
            let harness = HintFoxHarness()
            harness.conversationLanguage = selected
            let (box, _) = try await startToSocket(harness)
            let sent = try preparedBody(harness)
            XCTAssertEqual(sent["voiceLanguage"] as? String, expected, "\(String(describing: selected))")
            XCTAssertEqual(sent["language"] as? String,
                           ChatHintFoxContract.language(Bundle.main.preferredLocalizations.first ?? "en"),
                           "legacy field unchanged (UI language)")
            XCTAssertEqual(Set(sent.keys), ["clientRequestId", "contractVersion", "language", "voiceLanguage"])
            XCTAssertEqual(harness.sockets.count, 1, "one voice session, no second recognizer/session")
            box.run.voice.stop(reason: "user")
            await HintFoxHarness.settle()
        }
    }

    func testLiveDependenciesReadSavedConversationLanguageNotUI() throws {
        let key = "talkhint.assistant.language"
        let saved = UserDefaults.standard.object(forKey: key)
        defer {
            if let saved { UserDefaults.standard.set(saved, forKey: key) }
            else { UserDefaults.standard.removeObject(forKey: key) }
        }
        let deps = ChatHintFoxDependencies.live(api: HintFoxHarness().apiClient)
        UserDefaults.standard.removeObject(forKey: key)
        XCTAssertEqual(ChatHintFoxContract.voiceLanguage(selected: deps.conversationLanguage()), "ru",
                       "no choice → ru, whatever the UI language")
        SessionStore.shared.language = "es"
        XCTAssertEqual(ChatHintFoxContract.voiceLanguage(selected: deps.conversationLanguage()), "es")
        SessionStore.shared.language = "ru"
        XCTAssertEqual(ChatHintFoxContract.voiceLanguage(selected: deps.conversationLanguage()), "ru")
        // The inline voice never derives the spoken language from the bundle localization.
        let inline = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatHintFoxInline.swift"), encoding: .utf8)
        XCTAssertTrue(inline.contains("voiceLanguage: ChatHintFoxContract.voiceLanguage(selected: deps.conversationLanguage())"))
    }

    /// 022 cabin facts: one voice-chat session with system voice processing; no unsupported
    /// Realtime knobs (noise reduction / turn detection) are sent by the client; pauses are
    /// not a client stop reason.
    func testCabinAudioFactsAndNoUnsupportedRealtimeFields() throws {
        let audio = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatHintFoxAudio.swift"), encoding: .utf8)
        XCTAssertTrue(audio.contains("setCategory(.playAndRecord, mode: .voiceChat, options: options)"))
        XCTAssertTrue(audio.contains("setVoiceProcessingEnabled(true)"))
        XCTAssertTrue(audio.contains(".allowBluetoothHFP") && audio.contains(".defaultToSpeaker"))
        for file in ["ChatHintFoxAPI.swift", "ChatHintFoxSession.swift", "ChatHintFoxSocket.swift", "ChatHintFoxAudio.swift"] {
            let source = try String(contentsOfFile: sourcePath("TalkHint/Chat/\(file)"), encoding: .utf8)
            for field in ["near_field", "far_field", "noise_reduction", "semantic_vad", "turn_detection", "eagerness"] {
                XCTAssertFalse(source.contains(field), "\(file) must not send \(field)")
            }
            XCTAssertFalse(source.contains("silence_limit"), "\(file): an owner pause is never a client stop")
        }
    }

    func testReadyValidationAndSessionIdentity() async throws {
        for bad in [["sessionId": UUID().uuidString.lowercased()], ["model": "gpt-4o"], ["voice": "alloy"],
                    ["inputSampleRateHz": 16000]] as [[String: Any]] {
            let harness = HintFoxHarness()
            harness.readyTimeout = 0.3
            let (box, socket) = try await startToSocket(harness)
            socket.open()
            var ready = HintFoxFixture.ready()
            bad.forEach { ready[$0.key] = $0.value }
            socket.server(ready)
            XCTAssertTrue(harness.audios.isEmpty, "\(bad)")
            // 023: skipped, not a stop; the handshake watchdog ends it with the rule named.
            XCTAssertTrue(box.run.ended.isEmpty, "\(bad)")
            let deadline = Date().addingTimeInterval(5)
            while box.run.ended.isEmpty, Date() < deadline { await HintFoxHarness.settle(1) }
            XCTAssertTrue(harness.audios.isEmpty, "\(bad)")
            XCTAssertEqual(box.run.ended.count, 1)
            XCTAssertEqual(box.run.ended.first??.messageKey, "protocolError")
            XCTAssertTrue(socket.closed)
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, "no retry")
        }
        // Prepare with another conversation / bad ticket is rejected before any socket.
        for mutate in [["conversationId": UUID().uuidString.lowercased()], ["connectToken": "short"],
                       ["socketPath": "/elsewhere"], ["model": "gpt-4o"]] as [[String: Any]] {
            let harness = HintFoxHarness()
            var prepared = HintFoxFixture.prepared()
            mutate.forEach { prepared[$0.key] = $0.value }
            harness.server.respond(HintFoxFixtureServer.prepareKey, 201, prepared)
            let box = coordinator(harness)
            box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
            await HintFoxHarness.settle()
            XCTAssertTrue(harness.sockets.isEmpty, "\(mutate)")
            XCTAssertEqual(box.run.statuses.last ?? nil, text("protocolError"))
        }
    }

    func testResamplerProducesFinite24kFramesFromDeviceRates() {
        for rate in [48_000.0, 44_100.0, 16_000.0, 24_000.0] {
            var resampler = ChatHintFoxResampler(inputRate: rate)
            var framer = ChatHintFoxFramer()
            var produced = 0, frames: [Data] = []
            // One second in uneven device buffers (real taps vary).
            var t = 0
            for size in Array(repeating: [941, 1024, 512, 1157], count: 40).flatMap({ $0 }) where t < Int(rate) {
                let chunk = (0..<min(size, Int(rate) - t)).map { i -> Float in
                    Float(sin(2 * Double.pi * 440 * Double(t + i) / rate)) * 0.5
                }
                t += chunk.count
                let out = resampler.process(chunk)
                produced += out.count
                frames += framer.append(out)
            }
            XCTAssertEqual(Double(produced), 24_000, accuracy: 3, "\(rate)")
            XCTAssertTrue(frames.allSatisfy { $0.count == 960 })
            let peak = frames.flatMap(ChatHintFoxPCM.samples).map { abs(Int($0)) }.max() ?? 0
            XCTAssertEqual(Double(peak), 0.5 * 32767, accuracy: 600, "\(rate): amplitude preserved")
        }
        var resampler = ChatHintFoxResampler(inputRate: 48_000)
        let hostile = resampler.process([.nan, .infinity, -.infinity, 4, -4, 0.25])
        XCTAssertTrue(hostile.allSatisfy { $0 >= -32767 && $0 <= 32767 })
        XCTAssertEqual(ChatHintFoxPCM.int16(.nan), 0)
        XCTAssertEqual(ChatHintFoxPCM.int16(9), 32767)
        XCTAssertEqual(ChatHintFoxPCM.samples(ChatHintFoxPCM.data([-2, 1, 32767])), [-2, 1, 32767])
        XCTAssertNil(ChatHintFoxPCM.decodeDelta(Data(count: 962).base64EncodedString()))
        XCTAssertNil(ChatHintFoxPCM.decodeDelta(Data(count: 3).base64EncodedString()))
        XCTAssertNil(ChatHintFoxPCM.decodeDelta("not base64"))
        XCTAssertEqual(ChatHintFoxPCM.decodeDelta(Data(count: 960).base64EncodedString())?.count, 960)
    }

    // MARK: Cancellation at every await

    func testStopOrPersonaChangeAtEachAwaitPreventsLaterWork() async throws {
        // 1. 014: a second tap while the iOS permission prompt is open cancels: nothing reaches the server.
        do {
            let harness = HintFoxHarness()
            harness.holdPermission = true
            let box = coordinator(harness)
            box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
            await HintFoxHarness.settle(4)
            box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true }) // 2nd tap = cancel
            harness.releasePermission(true)
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.permissionCalls, 1)
            XCTAssertEqual(harness.server.hintFoxKeys, [])
            XCTAssertFalse(box.run.voice.isRunning)
        }
        // 2. Persona changed while the permission prompt was open: a late grant is inert.
        do {
            let harness = HintFoxHarness()
            harness.holdPermission = true
            var persona = ChatVoicePersona.hintFox
            let box = coordinator(harness)
            box.run.voice.tap(conversationId: HintFoxFixture.conversation,
                              valid: { persona == .hintFox })
            await HintFoxHarness.settle()
            persona = .agata
            harness.releasePermission(true)
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 0)
            XCTAssertTrue(harness.sockets.isEmpty)
            box.run.voice.stop(reason: "persona_changed")
        }
        // 3. Stop during the permission prompt: no prepare even if granted later.
        do {
            let harness = HintFoxHarness()
            harness.holdPermission = true
            let box = coordinator(harness)
            box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
            await HintFoxHarness.settle(4)
            XCTAssertTrue(harness.permissionPending)
            XCTAssertEqual(ChatAudioOwnership.shared.owner, .hintFox)
            box.run.voice.stop(reason: "user")
            XCTAssertNil(ChatAudioOwnership.shared.owner, "local release is immediate")
            harness.releasePermission(true)
            await HintFoxHarness.settle()
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 0)
            XCTAssertTrue(harness.sockets.isEmpty)
        }
        // 4. Stop / persona change during prepare: the late receipt is stopped, never connected.
        for switchPersona in [false, true] {
            let harness = HintFoxHarness()
            harness.server.hold(HintFoxFixtureServer.prepareKey)
            var persona = ChatVoicePersona.hintFox
            let box = coordinator(harness)
            box.run.voice.tap(conversationId: HintFoxFixture.conversation,
                              valid: { persona == .hintFox })
            await HintFoxHarness.settle(4)
            XCTAssertTrue(harness.server.isWaiting(HintFoxFixtureServer.prepareKey))
            if switchPersona { persona = .agata } else { box.run.voice.stop(reason: "user") }
            harness.server.release(HintFoxFixtureServer.prepareKey)
            await HintFoxHarness.settle()
            XCTAssertTrue(harness.sockets.isEmpty, "late prepare must not connect")
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 1, "late receipt is released")
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, "no new request id")
            XCTAssertNil(ChatAudioOwnership.shared.owner)
            if switchPersona { box.run.voice.stop(reason: "persona_changed") }
        }
        // 5. Late ready after Stop: the microphone does not resume.
        do {
            let harness = HintFoxHarness()
            let (box, socket) = try await startToSocket(harness)
            socket.open()
            box.run.voice.stop(reason: "user")
            XCTAssertTrue(socket.closed)
            XCTAssertEqual(socket.types, ["start", "stop"])
            XCTAssertEqual(socket.sent.last?["reason"] as? String, "user")
            socket.server(HintFoxFixture.ready())
            await HintFoxHarness.settle()
            XCTAssertTrue(harness.audios.isEmpty, "late ready must not open capture")
        }
        // 6. Late audio / frames after Stop are inert.
        do {
            let harness = HintFoxHarness()
            let (box, socket, audio) = try await startToReady(harness)
            box.run.voice.stop(reason: "user")
            XCTAssertTrue(audio.stopped)
            let sent = socket.sent.count
            audio.capture(HintFoxFixture.pcm(500), end: harness.now)
            socket.server(delta(0))
            XCTAssertEqual(socket.sent.count, sent)
            XCTAssertEqual(audio.enqueued, 0)
            XCTAssertEqual(audio.permit?.isValid, false)
            await HintFoxHarness.settle()
        }
    }

    /// 014: a lost prepare is never retried automatically. The next explicit tap is a NEW
    /// request (new clientRequestId) straight to prepare — no budget read, no "active
    /// session" dialog: the server closes the owner's previous session itself.
    func testLostPrepareIsNotRetriedAndNextTapIsAFreshRequest() async throws {
        let harness = HintFoxHarness()
        harness.server.fail(HintFoxFixtureServer.prepareKey, URLError(.networkConnectionLost))
        let box = coordinator(harness)
        box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
        await HintFoxHarness.settle()
        XCTAssertEqual(box.run.statuses.last ?? nil, text("prepareLost"))
        XCTAssertEqual(box.run.ended.last??.code, "PREPARE_LOST")
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1)
        XCTAssertTrue(harness.sockets.isEmpty)
        XCTAssertFalse(box.run.voice.isRunning)
        await HintFoxHarness.settle()
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, "no hidden retry")
        // Next explicit tap: a fresh prepare with a different request id.
        harness.server.fail(HintFoxFixtureServer.prepareKey, URLError(.networkConnectionLost))
        box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
        await HintFoxHarness.settle()
        let prepares = harness.server.requests.filter { $0.url?.path.hasSuffix("/hintfox/sessions") == true }
        XCTAssertEqual(prepares.count, 2)
        let ids = try prepares.map { request -> String in
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
            XCTAssertNil(body["consent"])
            return try XCTUnwrap(body["clientRequestId"] as? String)
        }
        XCTAssertNotEqual(ids[0], ids[1], "each explicit tap is a new clientRequestId")
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.budgetKey), 0)
        XCTAssertEqual(harness.permissionCalls, 2, "the iOS permission check runs on every start")
    }

    func testNoDoubleTapAndNoParallelAudioSession() async throws {
        // Phone / Agata / dictation own audio → no budget call, no permission.
        let harness = HintFoxHarness()
        harness.phoneBusy = true
        let box = coordinator(harness)
        box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
        await HintFoxHarness.settle(3)
        XCTAssertEqual(box.run.statuses.last ?? nil, text("audioBusy"))
        XCTAssertEqual(harness.server.keys, [])
        harness.phoneBusy = false
        let agata = try XCTUnwrap(ChatAudioOwnership.shared.beginAgata())
        box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
        await HintFoxHarness.settle(3)
        XCTAssertEqual(box.run.statuses.last ?? nil, text("audioBusy"))
        XCTAssertEqual(harness.server.keys, [])
        XCTAssertNil(ChatAudioOwnership.shared.beginHintFox())
        ChatAudioOwnership.shared.endAgata(agata)
        // A running HintFox lease blocks Agata and dictation.
        let (running, _, _) = try await startToReady(harness)
        XCTAssertEqual(ChatAudioOwnership.shared.owner, .hintFox)
        XCTAssertNil(ChatAudioOwnership.shared.beginAgata())
        XCTAssertNil(ChatAudioOwnership.shared.beginDictation())
        // Second tap stops; it never opens a second session.
        running.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
        await HintFoxHarness.settle()
        XCTAssertFalse(running.run.voice.isRunning)
        XCTAssertEqual(harness.sockets.count, 1)
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1)
        XCTAssertNil(ChatAudioOwnership.shared.owner)
    }

    // MARK: HTTP failures and the monthly limit

    func testServerRefusalsAndMonthlyLimitAreExplainedWithoutHiddenRetry() async throws {
        // Prepare refusals: one request, explicit reason + code, capture closed, lease released.
        // 014: the only money refusal is the monthly threshold (429); an unconfirmed usage
        // code from an old server is a plain error, never "blocked until reconciled".
        let refusals: [(Int, String, String)] = [
            (429, "VOICE_MONTHLY_LIMIT_REACHED", "monthlyLimit"), (429, "SOMETHING_ELSE", "monthlyLimit"),
            (429, "SHARED_VOICE_BUDGET_REACHED", "monthlyLimit"), (409, "USAGE_UNRECONCILED", "error"),
            (409, "AUDIO_BUSY", "audioBusy"), (409, "REQUEST_ALREADY_USED", "requestUsed"),
            (426, "CLIENT_UPGRADE_REQUIRED", "upgradeRequired"),
            (503, "HINTFOX_DISABLED", "disabled"), (503, "CHAT_STORAGE_UNAVAILABLE", "historyUnavailable"),
            (410, "TOKEN_EXPIRED_OR_USED", "tokenExpired")]
        for (status, code, key) in refusals {
            let harness = HintFoxHarness()
            harness.server.respond(HintFoxFixtureServer.prepareKey, status, ["error": code])
            let box = coordinator(harness)
            box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
            await HintFoxHarness.settle()
            XCTAssertEqual(box.run.statuses.last ?? nil, text(key), code)
            XCTAssertEqual(box.run.rawStatuses.last ?? nil, String(format: text("errorCode"), text(key), code))
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, code)
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.budgetKey), 0, code)
            XCTAssertTrue(harness.sockets.isEmpty, code)
            XCTAssertTrue(harness.audios.isEmpty, code)
            XCTAssertNil(ChatAudioOwnership.shared.owner, code)
            XCTAssertFalse(harness.server.keys.contains { $0.contains("/agata") }, "no fallback to Agata")
        }
        // Microphone denied: no prepare, no reservation.
        do {
            let harness = HintFoxHarness()
            harness.permissionResult = false
            let box = coordinator(harness)
            box.run.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
            await HintFoxHarness.settle()
            XCTAssertEqual(box.run.statuses.last ?? nil, text("microphoneDenied"))
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 0)
        }
        // WS upgrade refusals (no 101): explained, released, never reconnected.
        for (status, key) in [(410, "tokenExpired"), (426, "upgradeRequired"), (409, "audioBusy"), (503, "disabled")] {
            let harness = HintFoxHarness()
            let (box, socket) = try await startToSocket(harness)
            socket.drop(httpStatus: status)
            await HintFoxHarness.settle()
            XCTAssertEqual(box.run.statuses.last ?? nil, text(key), "\(status)")
            XCTAssertEqual(harness.sockets.count, 1)
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1)
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 1, "best-effort stop")
        }
    }

    // MARK: Streaming

    func testStreamingSilenceAndBoundedPlaybackOverflowIsVisible() async throws {
        let harness = HintFoxHarness()
        let (box, socket, audio) = try await startToReady(harness)
        // Zero PCM is played but does not mean "speaking".
        socket.server(delta(0, HintFoxFixture.pcm(0)))
        audio.render(frames: 480, at: harness.now)
        await HintFoxHarness.settle(4)
        XCTAssertNil(audio.lastNonZeroRenderMs)
        XCTAssertFalse(box.run.phases.contains(.speaking))
        // Non-zero audio rendered → speaking.
        socket.server(delta(1))
        // 031: 40 ms < the 80 ms jitter buffer → released by the 120 ms pre-roll timeout.
        audio.render(frames: 3_360, at: harness.now + 20)
        harness.now += 40
        await HintFoxHarness.settle(4)
        XCTAssertEqual(box.run.phases.last, .speaking)
        // Seq must increase; epoch cannot jump ahead without reset.
        socket.server(delta(5)); XCTAssertTrue(box.run.voice.isRunning)
        // 016: fill beyond 60 s: 3000 × 20 ms + 1 → explicit stop.
        for seq in 6..<3_100 where box.run.voice.isRunning { socket.server(delta(seq)) }
        XCTAssertFalse(box.run.voice.isRunning)
        XCTAssertEqual(box.run.statuses.last ?? nil, text("playbackOverflow"))
        XCTAssertTrue(audio.stopped)
        XCTAssertEqual(audio.buffer.capacity, 1_440_000)
        await HintFoxHarness.settle()
        // 023: protocol anomalies are logged and skipped (no stop); the next valid delta plays.
        for (frame, check) in [(delta(0), "delta.seq"),                          // repeated seq
                               (delta(9, epoch: 3), "delta.epoch"),              // epoch ahead
                               (["type": "audio.delta", "seq": 9, "epoch": 0, "audio": Data(count: 3).base64EncodedString()],
                                "delta.audio")] as [([String: Any], String)] {
            let h = HintFoxHarness()
            let (b, s, a) = try await startToReady(h)
            s.server(delta(0))
            s.server(frame)
            XCTAssertTrue(b.run.voice.isRunning, "\(check)")
            XCTAssertTrue(h.stageLog.entries.contains { $0.stage == "protocol.violation" && $0.detail.contains("check=\(check) ") },
                          check)
            XCTAssertEqual(b.run.voice.session?.epoch, 0, check)
            let before = a.queuedMs
            s.server(delta(20))
            XCTAssertEqual(a.queuedMs, before + 20, check)
            b.run.voice.stop(reason: "user")
            await HintFoxHarness.settle()
        }
        // Real buffer bound: exactly 60 s fits, one more sample does not.
        let buffer = ChatHintFoxPlaybackBuffer()
        for _ in 0..<3_000 { XCTAssertTrue(buffer.enqueue(HintFoxFixture.pcm(1))) }
        XCTAssertFalse(buffer.enqueue(HintFoxFixture.pcm(1, samples: 1)))
        XCTAssertEqual(buffer.queuedSamples, 1_440_000)
    }

    /// 016: Live sends a reply faster than real time — 10 s of speech arriving within
    /// 100 ms of playback is queued and played, never PLAYBACK_OVERFLOW.
    func testFastLiveBurstOfTenSecondsPlaysWithoutOverflow() async throws {
        XCTAssertEqual(ChatHintFoxContract.playbackLimitBytes, 2_880_000)
        let harness = HintFoxHarness()
        let (box, socket, audio) = try await startToReady(harness)
        // 500 × 20 ms = 10 s arrive while only 100 ms (5 × 20 ms) is rendered.
        for seq in 0..<500 {
            socket.server(delta(seq))
            if seq % 100 == 99 { audio.render(frames: 480, at: harness.now); harness.now += 20 }
        }
        XCTAssertTrue(box.run.voice.isRunning, "\(box.run.statuses)")
        XCTAssertFalse(audio.stopped)
        XCTAssertEqual(audio.queuedMs, 10_000 - 100)
        XCTAssertFalse(box.run.statuses.contains(text("playbackOverflow")))
        // The rest of the queue plays out through the real render callback.
        var out = [Float](repeating: 0, count: 240_000 - 2_400)
        out.withUnsafeMutableBufferPointer { audio.buffer.render(into: $0.baseAddress!, frames: $0.count, startMono: harness.now) }
        XCTAssertTrue(out.allSatisfy { $0 > 0 })
        XCTAssertEqual(audio.queuedMs, 0)
        XCTAssertTrue(box.run.voice.isRunning)
        box.run.voice.stop(reason: "user")
        await HintFoxHarness.settle()
        withExtendedLifetime(harness) {}
    }

    /// 016: barge-in over a long (30 s) queue — the queue is flushed at once, the old
    /// reply never sounds again, and only the new epoch plays after playback.reset.
    func testInterruptDuringLongQueueIsSilentAtOnce() async throws {
        let harness = HintFoxHarness()
        let (box, socket, audio) = try await startToReady(harness)
        for seq in 0..<1_500 { socket.server(delta(seq)) }
        XCTAssertEqual(audio.queuedMs, 30_000)
        audio.render(frames: 480, at: harness.now)
        harness.now += 20
        for i in 0..<16 { audio.capture(HintFoxFixture.pcm(9000), end: harness.now + Int64(i * 20)) }
        XCTAssertEqual(audio.queuedMs, 0)
        XCTAssertGreaterThanOrEqual(audio.flushes, 1)
        XCTAssertEqual(socket.types.filter { $0 == "interrupt" }.count, 1)
        // Silence right after the interrupt: nothing of the old reply is rendered.
        var out = [Float](repeating: 1, count: 4_800)
        out.withUnsafeMutableBufferPointer { audio.buffer.render(into: $0.baseAddress!, frames: $0.count, startMono: harness.now) }
        XCTAssertTrue(out.allSatisfy { $0 == 0 })
        XCTAssertEqual(audio.outputLevel, 0)
        // Old-epoch audio still in flight is dropped.
        socket.server(delta(1_500))
        XCTAssertEqual(audio.queuedMs, 0)
        socket.server(["type": "playback.reset", "epoch": 1])
        XCTAssertEqual(audio.queuedMs, 0)
        socket.server(delta(1_501, epoch: 1))
        XCTAssertEqual(audio.queuedMs, 20)
        XCTAssertTrue(box.run.voice.isRunning)
        box.run.voice.stop(reason: "user")
        await HintFoxHarness.settle()
        withExtendedLifetime(harness) {}
    }

    /// 016: playback.reset over a long queue flushes it at once too.
    func testPlaybackResetFlushesLongQueue() async throws {
        let harness = HintFoxHarness()
        let (box, socket, audio) = try await startToReady(harness)
        for seq in 0..<1_000 { socket.server(delta(seq)) }
        XCTAssertEqual(audio.queuedMs, 20_000)
        socket.server(["type": "playback.reset", "epoch": 1])
        XCTAssertEqual(audio.queuedMs, 0)
        var out = [Float](repeating: 1, count: 2_400)
        out.withUnsafeMutableBufferPointer { audio.buffer.render(into: $0.baseAddress!, frames: $0.count, startMono: harness.now) }
        XCTAssertTrue(out.allSatisfy { $0 == 0 })
        XCTAssertTrue(box.run.voice.isRunning)
        box.run.voice.stop(reason: "user")
        await HintFoxHarness.settle()
        withExtendedLifetime(harness) {}
    }

    func testQueuedOnlyInterruptKeepsConnectionAndResetChangesEpoch() async throws {
        let harness = HintFoxHarness()
        let (box, socket, audio) = try await startToReady(harness)
        socket.server(delta(0)); socket.server(delta(1))
        XCTAssertEqual(audio.queuedMs, 40)
        // Sustained owner voice over queued playback → local flush + interrupt at once.
        for i in 0..<16 { audio.capture(HintFoxFixture.pcm(9000), end: harness.now + Int64(i * 20)) }
        XCTAssertEqual(audio.queuedMs, 0)
        XCTAssertGreaterThanOrEqual(audio.flushes, 1)
        XCTAssertEqual(socket.types.filter { $0 == "interrupt" }.count, 1)
        XCTAssertEqual(socket.sent.first { $0["type"] as? String == "interrupt" }.map { Set($0.keys) }, ["type"])
        // Old-epoch audio still in flight is not played.
        socket.server(delta(2))
        XCTAssertEqual(audio.queuedMs, 0)
        socket.server(["type": "playback.reset", "epoch": 1])
        XCTAssertEqual(box.run.voice.session?.epoch, 1)
        socket.server(delta(3, epoch: 0)) // stale epoch: ignored, connection kept
        XCTAssertEqual(audio.queuedMs, 0)
        socket.server(delta(4, epoch: 1))
        XCTAssertEqual(audio.queuedMs, 20)
        XCTAssertTrue(box.run.voice.isRunning, "queued-only interrupt keeps the connection")
        XCTAssertFalse(socket.closed)
        // 023: a reset that does not advance the epoch is logged and skipped (no rollback, no stop).
        socket.server(["type": "playback.reset", "epoch": 1])
        XCTAssertTrue(box.run.voice.isRunning)
        XCTAssertEqual(box.run.voice.session?.epoch, 1)
        XCTAssertEqual(box.run.voice.session?.ready, true)
        XCTAssertFalse(audio.stopped)
        XCTAssertTrue(harness.stageLog.entries.contains { $0.stage == "protocol.violation" && $0.detail.contains("check=reset.epoch") })
        box.run.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    func testActiveTailInterruptEndsHonestlyWithoutPaidReconnect() async throws {
        let harness = HintFoxHarness()
        let (box, socket, audio) = try await startToReady(harness)
        socket.server(delta(0))
        box.run.voice.session?.interrupt()
        socket.server(["type": "error", "code": "INTERRUPTED_RESTART_REQUIRED", "fatal": true, "retryable": false,
                       "sessionId": HintFoxFixture.session])
        XCTAssertFalse(box.run.voice.isRunning)
        XCTAssertEqual(box.run.statuses.last ?? nil, text("interruptedRestart"))
        XCTAssertTrue(audio.stopped)
        XCTAssertTrue(socket.closed)
        await HintFoxHarness.settle()
        XCTAssertEqual(harness.sockets.count, 1, "no automatic reconnect")
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1)
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 1)
        // Non-fatal errors do not stop; a server `ended` is a normal end, not success-by-close.
        let h2 = HintFoxHarness()
        let (b2, s2, _) = try await startToReady(h2)
        s2.server(["type": "error", "code": "LIVE_BACKPRESSURE", "fatal": false, "sessionId": HintFoxFixture.session])
        XCTAssertTrue(b2.run.voice.isRunning)
        s2.server(["type": "ended", "sessionId": HintFoxFixture.session, "reason": "user", "state": "ended",
                   "usage": ["providerSeconds": 12, "costMicroUsd": 10000, "kind": "estimate_not_invoice"], "stages": [:]])
        XCTAssertFalse(b2.run.voice.isRunning)
        XCTAssertEqual(b2.run.statuses.last ?? nil, text("ended"))
        await HintFoxHarness.settle()
        // A plain close (even 1000) without ended/error is a lost transport.
        let h3 = HintFoxHarness()
        let (b3, s3, _) = try await startToReady(h3)
        s3.onClose?(ChatHintFoxSocketEnd(closeCode: 1000))
        XCTAssertEqual(b3.run.statuses.last ?? nil, text("transportLost"))
        await HintFoxHarness.settle()
        XCTAssertEqual(h3.sockets.count, 1)
    }

    func testStopBackgroundAndInterruptionReleaseAudioBeforeNetwork() async throws {
        let triggers: [(String, (ChatHintFoxInlineVoice, FakeHintFoxAudio) -> Void)] = [
            ("user", { voice, _ in voice.stop(reason: "user") }),
            ("background", { _, _ in NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil) }),
            ("audio_interruption", { _, _ in
                NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil,
                    userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]) }),
            ("persona_changed", { voice, _ in voice.stop(reason: "persona_changed") }),
            ("route", { _, audio in audio.onFailure?("AUDIO_ROUTE_CHANGED") }),
        ]
        for (name, trigger) in triggers {
            let harness = HintFoxHarness()
            let (box, socket, audio) = try await startToReady(harness)
            trigger(box.run.voice, audio)
            await HintFoxHarness.settle()
            XCTAssertFalse(box.run.voice.isRunning, name)
            XCTAssertTrue(audio.stopped, name)
            XCTAssertTrue(socket.closed, name)
            XCTAssertNil(ChatAudioOwnership.shared.owner, name)
            let log = harness.log.all
            let audioStop = try XCTUnwrap(log.firstIndex(of: "audio stop"), name)
            let httpStop = try XCTUnwrap(log.firstIndex(of: "http \(HintFoxFixtureServer.stopKey())"), name)
            XCTAssertLessThan(audioStop, httpStop, "\(name): local stop precedes network cleanup")
            if name != "route" {
                XCTAssertEqual(socket.sent.last?["type"] as? String, "stop", name)
                XCTAssertEqual(socket.sent.last?["reason"] as? String, name, name)
            } else {
                XCTAssertEqual(box.run.statuses.last ?? nil, text("audioInterrupted"))
            }
            XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, "\(name): nothing restarts")
        }
    }

    // MARK: Transcript

    func testPartialSavedAndHistoryRefreshDoNotDuplicateOrUseNormalSend() async throws {
        var transcript = ChatHintFoxTranscript()
        let segment = UUID().uuidString.lowercased()
        XCTAssertTrue(transcript.partial(segmentId: segment, role: "user", text: "При"))
        XCTAssertTrue(transcript.partial(segmentId: segment, role: "user", text: "Привет, лис"))
        XCTAssertFalse(transcript.partial(segmentId: segment, role: "user", text: "Привет, лис"))
        XCTAssertEqual(transcript.lines.map(\.text), ["Привет, лис"], "partial replaces, never appends")
        let messageId = UUID().uuidString.lowercased()
        let saved = transcript.saved(ChatHintFoxSavedLine(segmentId: segment, messageId: messageId, sequence: 7,
            role: "user", text: "Привет, лис", completeness: "uncertain", playback: "unverified"),
            conversationId: HintFoxFixture.conversation, sessionId: HintFoxFixture.session)
        XCTAssertTrue(transcript.lines.isEmpty)
        XCTAssertFalse(transcript.partial(segmentId: segment, role: "user", text: "late"), "saved segment is final")
        XCTAssertEqual(saved.id, messageId); XCTAssertEqual(saved.sequence, 7)
        XCTAssertNil(ChatHintFoxTranscript.noteKey(for: saved), "ordinary saved voice line has no caption")

        // Through the chat: partial → saved → history refresh with the server row.
        SessionStore.shared.chatVoicePersona = .hintFox
        let harness = HintFoxHarness()
        let chat = try makeChat(harness)
        await HintFoxHarness.settle()
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        XCTAssertTrue(header.voiceAvailable)
        header.sendActions(for: .touchUpInside)
        await HintFoxHarness.settle()
        let socket = try XCTUnwrap(harness.sockets.first)
        socket.open(); socket.server(HintFoxFixture.ready())
        let userSegment = UUID().uuidString.lowercased(), foxSegment = UUID().uuidString.lowercased()
        socket.server(["type": "transcript.partial", "segmentId": userSegment, "role": "user", "text": "Что",
                       "startMs": NSNull(), "endMs": NSNull()])
        socket.server(["type": "transcript.partial", "segmentId": userSegment, "role": "user", "text": "Что нового?",
                       "startMs": NSNull(), "endMs": NSNull()])
        socket.server(["type": "transcript.partial", "segmentId": foxSegment, "role": "assistant", "text": "Сейчас расскажу",
                       "startMs": NSNull(), "endMs": NSNull()])
        XCTAssertEqual(texts(chat), ["Что нового?", "Сейчас расскажу"])
        XCTAssertNil(view(chat, "chat-hintfox-note-hintfox-live-\(foxSegment)"), "no long live caption")
        XCTAssertNotNil(view(chat, "chat-hintfox-voice-icon-hintfox-live-\(foxSegment)"))
        let userId = UUID().uuidString.lowercased()
        socket.server(["type": "message.saved", "segmentId": userSegment, "messageId": userId, "sequence": 1,
                       "role": "user", "text": "Что нового?", "source": "hintfox_voice",
                       "completeness": "uncertain", "playback": "unverified"])
        XCTAssertEqual(texts(chat), ["Что нового?", "Сейчас расскажу"], "saved replaces its caption, no duplicate")
        XCTAssertNil(view(chat, "chat-hintfox-note-\(userId)"))
        XCTAssertNotNil(view(chat, "chat-hintfox-voice-icon-\(userId)"))
        // History refresh returns the server rows with voiceSource; the live caption folds into them.
        let foxId = UUID().uuidString.lowercased()
        harness.server.messages = [
            message(userId, 1, "user", "Что нового?", segment: userSegment, playback: "unverified"),
            message(foxId, 2, "assistant", "Сейчас расскажу всё", segment: foxSegment, playback: "interrupted")]
        chat.hintFoxVoiceForTests.stop(reason: "user")
        await HintFoxHarness.settle(20)
        XCTAssertEqual(texts(chat), ["Что нового?", "Сейчас расскажу всё"])
        let note = try XCTUnwrap(view(chat, "chat-hintfox-note-\(foxId)") as? UILabel)
        XCTAssertEqual(note.text, text("noteInterrupted"))
        // Never the normal chat send (second brain / payment).
        XCTAssertEqual(harness.server.count("POST /api/chat-v1/conversations/\(HintFoxFixture.conversation)/messages"), 0)
        XCTAssertFalse(harness.server.keys.contains { $0.hasPrefix("POST") && $0.hasSuffix("/messages") })
        XCTAssertEqual(chat.hintFoxTranscript.lines, [])
    }

    func testConsecutiveVoiceSegmentsJoinIntoOneBubbleWithIconAndNoCaption() async throws {
        // Pure grouping: 3 user segments → 1 bubble; fox reply is its own bubble; text chat is never joined.
        var transcript = ChatHintFoxTranscript()
        let segments = (0..<3).map { _ in UUID().uuidString.lowercased() }
        transcript.partial(segmentId: segments[0], role: "user", text: "Привет,")
        transcript.partial(segmentId: segments[1], role: "user", text: "лис,")
        transcript.partial(segmentId: segments[2], role: "user", text: "как дела?")
        let fox = (0..<2).map { _ in UUID().uuidString.lowercased() }
        transcript.partial(segmentId: fox[0], role: "assistant", text: "Отлично.")
        transcript.partial(segmentId: fox[1], role: "assistant", text: "А у тебя?")
        let live = transcript.liveMessages(conversationId: HintFoxFixture.conversation, after: 0)
        let plain = ChatMessage(id: "t1", conversationId: HintFoxFixture.conversation, sequence: 10, role: "user",
            text: "текст", status: "complete", clientRequestId: nil, attachmentIds: [], createdAt: "", errorCode: nil)
        let plain2 = ChatMessage(id: "t2", conversationId: HintFoxFixture.conversation, sequence: 11, role: "user",
            text: "ещё", status: "complete", clientRequestId: nil, attachmentIds: [], createdAt: "", errorCode: nil)
        let bubbles = ChatHintFoxTranscript.bubbles(live + [plain, plain2])
        XCTAssertEqual(bubbles.map(\.message.text), ["Привет, лис, как дела?", "Отлично. А у тебя?", "текст", "ещё"])
        XCTAssertEqual(bubbles.map(\.parts), [3, 2, 1, 1])
        XCTAssertEqual(bubbles[0].message.id, ChatHintFoxTranscript.livePrefix + segments[0])
        XCTAssertNil(ChatHintFoxTranscript.noteKey(for: bubbles[0].message), "no caption")
        XCTAssertTrue(ChatHintFoxTranscript.isHintFoxVoice(bubbles[0].message), "icon shown")
        XCTAssertFalse(ChatHintFoxTranscript.isHintFoxVoice(bubbles[2].message))
        // An unsaved part keeps the honest "not saved" note on the joined bubble.
        transcript.markUnsaved()
        let unsaved = ChatHintFoxTranscript.bubbles(transcript.liveMessages(conversationId: HintFoxFixture.conversation, after: 0))
        XCTAssertEqual(unsaved.first.flatMap { ChatHintFoxTranscript.noteKey(for: $0.message) }, "noteUnsaved")

        // Through the chat: 3 live segments of one phrase → one bubble, icon, no caption.
        SessionStore.shared.chatVoicePersona = .hintFox
        let harness = HintFoxHarness()
        let chat = try makeChat(harness)
        await HintFoxHarness.settle()
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        header.sendActions(for: .touchUpInside)
        await HintFoxHarness.settle()
        let socket = try XCTUnwrap(harness.sockets.first)
        socket.open(); socket.server(HintFoxFixture.ready())
        for (segment, text) in zip(segments, ["Привет,", "лис,", "как дела?"]) {
            socket.server(["type": "transcript.partial", "segmentId": segment, "role": "user", "text": text,
                           "startMs": NSNull(), "endMs": NSNull()])
        }
        XCTAssertEqual(texts(chat), ["Привет, лис, как дела?"])
        let firstId = ChatHintFoxTranscript.livePrefix + segments[0]
        XCTAssertNotNil(view(chat, "chat-hintfox-voice-icon-\(firstId)"))
        XCTAssertFalse(all(chat.view, UIView.self).contains {
            ($0.accessibilityIdentifier ?? "").hasPrefix("chat-hintfox-note-")
        }, "no caption under voice lines")
        let staleCaptions = ["live caption, may change", "the caption may be incomplete"]
        XCTAssertFalse(all(chat.view, UILabel.self).contains { label in
            staleCaptions.contains { (label.text ?? "").contains($0) }
        })
        // A fox answer between my segments splits them.
        socket.server(["type": "transcript.partial", "segmentId": fox[0], "role": "assistant", "text": "Отлично.",
                       "startMs": NSNull(), "endMs": NSNull()])
        let after = UUID().uuidString.lowercased()
        socket.server(["type": "transcript.partial", "segmentId": after, "role": "user", "text": "Супер",
                       "startMs": NSNull(), "endMs": NSNull()])
        XCTAssertEqual(texts(chat), ["Привет, лис, как дела?", "Отлично.", "Супер"])
        chat.hintFoxVoiceForTests.stop(reason: "user")
        await HintFoxHarness.settle(20)
    }

    func testStorageErrorNeverClaimsSaved() async throws {
        let harness = HintFoxHarness()
        let (box, socket, _) = try await startToReady(harness)
        let segment = UUID().uuidString.lowercased()
        socket.server(["type": "transcript.partial", "segmentId": segment, "role": "assistant", "text": "Ответ",
                       "startMs": NSNull(), "endMs": NSNull()])
        socket.server(["type": "error", "code": "HISTORY_UNAVAILABLE", "fatal": true, "retryable": false,
                       "sessionId": HintFoxFixture.session])
        XCTAssertEqual(box.run.statuses.last ?? nil, text("historyUnavailable"))
        XCTAssertTrue(box.run.saved.isEmpty)
        var transcript = ChatHintFoxTranscript()
        transcript.partial(segmentId: segment, role: "assistant", text: "Ответ")
        transcript.markUnsaved()
        let live = transcript.liveMessages(conversationId: HintFoxFixture.conversation, after: 3)
        XCTAssertEqual(live.map(\.status), ["voice_unsaved"])
        XCTAssertEqual(live.first.flatMap(ChatHintFoxTranscript.noteKey), "noteUnsaved")
        XCTAssertEqual(live.first?.sequence, 4)
        // Malformed saved frame is rejected, not shown as saved. 023: logged and skipped —
        // the voice keeps running and the next valid saved line is accepted.
        let h2 = HintFoxHarness()
        let (b2, s2, _) = try await startToReady(h2)
        s2.server(["type": "message.saved", "segmentId": segment, "messageId": "x", "sequence": 1, "role": "user",
                   "text": "t", "source": "hintfox_voice"])
        XCTAssertTrue(b2.run.saved.isEmpty)
        XCTAssertTrue(b2.run.voice.isRunning)
        s2.server(["type": "message.saved", "segmentId": segment, "messageId": UUID().uuidString.lowercased(),
                   "sequence": 1, "role": "user", "text": "t", "source": "hintfox_voice"])
        XCTAssertEqual(b2.run.saved.count, 1)
        b2.run.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    // MARK: Latency

    func testHintFoxLatencyIsSignalEstimateAndAmbiguityIsNeverZero() async throws {
        let big: Int64 = 9_000_000_000_000
        var tracker = ChatHintFoxLatencyTracker(sessionId: HintFoxFixture.session)
        XCTAssertNil(tracker.speechEnded(at: big, playbackActive: false))
        let single = try XCTUnwrap(tracker.firstRender(at: big + 640, outputLatencyMs: 21.4, route: "speaker"))
        XCTAssertEqual(single.association, .singlePending)
        XCTAssertEqual(single.delayMs, 661)
        XCTAssertEqual(single.json["speechEndMonoMs"] as? Int64, big)
        XCTAssertEqual(single.json["method"] as? String, "device_signal_estimate_v1")
        XCTAssertEqual(Set(single.json.keys), ["measurementId", "sessionId", "persona", "segmentId", "method",
            "speechEndMonoMs", "firstRenderMonoMs", "outputLatencyMs", "delayMs", "association", "reason", "route",
            "interrupted"])
        // Overlap: second utterance before any render → both ambiguous, delay null.
        XCTAssertNil(tracker.speechEnded(at: big + 1000, playbackActive: false))
        let flushed = try XCTUnwrap(tracker.speechEnded(at: big + 1500, playbackActive: false))
        XCTAssertEqual(flushed.association, .ambiguous); XCTAssertNil(flushed.delayMs)
        let second = try XCTUnwrap(tracker.firstRender(at: big + 1600, outputLatencyMs: 10, route: "speaker"))
        XCTAssertEqual(second.association, .ambiguous); XCTAssertNil(second.delayMs)
        XCTAssertTrue(second.json["delayMs"] is NSNull)
        // Speech end while our audio still plays → ambiguous.
        _ = tracker.speechEnded(at: big + 2000, playbackActive: true)
        XCTAssertNil(tracker.firstRender(at: big + 2100, outputLatencyMs: 10, route: "bluetooth")?.delayMs)
        // Barge-in → interrupted, null, never 0 ms.
        _ = tracker.speechEnded(at: big + 3000, playbackActive: false)
        let interrupted = try XCTUnwrap(tracker.interrupted(route: "headphones"))
        XCTAssertTrue(interrupted.interrupted); XCTAssertNil(interrupted.delayMs)
        // Out-of-range output latency or negative delays → null.
        _ = tracker.speechEnded(at: big + 5000, playbackActive: false)
        XCTAssertNil(tracker.firstRender(at: big + 4000, outputLatencyMs: 10, route: "speaker")?.delayMs)
        _ = tracker.speechEnded(at: big + 6000, playbackActive: false)
        XCTAssertNil(tracker.firstRender(at: big + 6100, outputLatencyMs: 20_000, route: "speaker")?.delayMs)
        _ = tracker.speechEnded(at: big + 7000, playbackActive: false)
        XCTAssertEqual(tracker.ended()?.association, .unavailable)

        // End to end: local VAD speech end → first NON-ZERO sample in the render callback.
        let harness = HintFoxHarness()
        harness.now = big
        let (box, socket, audio) = try await startToReady(harness)
        var t = big
        for _ in 0..<10 { audio.capture(HintFoxFixture.pcm(9000), end: t); t += 20 } // voiced 200 ms
        let speechEnd = t - 20
        for _ in 0..<31 { audio.capture(HintFoxFixture.pcm(0), end: t); t += 20 }    // 620 ms silence
        socket.server(delta(0, HintFoxFixture.pcm(0, samples: 240) + HintFoxFixture.pcm(800, samples: 240)))
        // 031: fill the 80 ms jitter buffer so the render below plays at once.
        for seq in 1...3 { socket.server(delta(seq)) }
        // Arrival of audio.delta is NOT the measurement; only rendering is.
        await HintFoxHarness.settle(3)
        XCTAssertTrue(box.run.latency.isEmpty)
        audio.render(frames: 480, at: speechEnd + 900)
        harness.now = speechEnd + 920
        await HintFoxHarness.settle(4)
        let report = try XCTUnwrap(box.run.latency.first)
        XCTAssertEqual(report.persona, .hintfox)
        XCTAssertEqual(report.speechEndMonoMs, speechEnd)
        XCTAssertEqual(report.firstRenderMonoMs, speechEnd + 910, "first non-zero sample, not buffer start")
        XCTAssertEqual(report.outputLatencyMs, 12)
        XCTAssertEqual(report.delayMs, 922)
        await HintFoxHarness.settle()
        XCTAssertGreaterThanOrEqual(harness.server.count("POST /api/chat-v1/voice-sessions/latency"), 1)
        let posted = try XCTUnwrap(harness.server.requests.first { $0.url?.path == "/api/chat-v1/voice-sessions/latency" })
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(posted.httpBody)) as? [String: Any])
        XCTAssertFalse("\(json)".contains("Что"), "no speech in telemetry")
        box.run.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    func testAgataLatencyHasNoRenderHookAndStaysNull() {
        var probe = ChatAgataLatencyProbe()
        XCTAssertNil(probe.sample(phase: .listening, level: 0.5, now: 9_000_000_000_000, sessionId: "agata_1"))
        XCTAssertNil(probe.sample(phase: .thinking, level: 0, now: 9_000_000_000_400, sessionId: "agata_1"))
        let report = try? XCTUnwrap(probe.sample(phase: .speaking, level: 0.9, now: 9_000_000_000_900, sessionId: "agata_1"))
        XCTAssertEqual(report?.persona, .agata)
        XCTAssertEqual(report?.speechEndMonoMs, 9_000_000_000_000)
        XCTAssertNil(report?.firstRenderMonoMs, "RTC energy is never a first render")
        XCTAssertNil(report?.outputLatencyMs)
        XCTAssertNil(report?.delayMs)
        XCTAssertEqual(report?.association, .unavailable)
        XCTAssertEqual(report?.reason, "no_render_hook")
        XCTAssertTrue(report?.json["delayMs"] is NSNull)
        // Continuing to speak, or speaking without a voiced turn, does not add reports.
        XCTAssertNil(probe.sample(phase: .speaking, level: 0.9, now: 9_000_000_001_000, sessionId: "agata_1"))
        XCTAssertNil(probe.sample(phase: .listening, level: 0.01, now: 9_000_000_002_000, sessionId: "agata_1"))
        XCTAssertNil(probe.sample(phase: .speaking, level: 0.9, now: 9_000_000_003_000, sessionId: "agata_1"))
        XCTAssertNil(probe.sample(phase: .listening, level: .nan, now: 1, sessionId: nil))
    }

    // MARK: Transport rules

    func testSameOriginRequestsRejectRedirectsAndArbitraryURLs() async throws {
        let origin = URL(string: "https://talkhint-native-tests.invalid")!
        XCTAssertThrowsError(try ChatHintFoxSocketRequest.make(origin: origin, socketPath: "/other",
            bearer: "b", connectToken: HintFoxFixture.ticket))
        XCTAssertThrowsError(try ChatHintFoxSocketRequest.make(origin: URL(string: "http://talkhint-native-tests.invalid")!,
            socketPath: ChatHintFoxContract.socketPath, bearer: "b", connectToken: HintFoxFixture.ticket))
        XCTAssertThrowsError(try ChatHintFoxSocketRequest.make(origin: origin, socketPath: ChatHintFoxContract.socketPath,
            bearer: "b", connectToken: "short"))
        XCTAssertThrowsError(try ChatHintFoxHTTP.url("https://evil.example/api/chat-v1/x", origin: origin))
        XCTAssertThrowsError(try ChatHintFoxHTTP.url("/api/chat-v1/../admin", origin: origin))
        XCTAssertThrowsError(try ChatHintFoxHTTP.url("/api/chat-v1/x?token=1", origin: origin))
        // A response whose final URL is another host (followed redirect) is refused.
        let http = ChatHintFoxHTTP(origin: origin, token: { "b" }, transport: { request in
            (try JSONSerialization.data(withJSONObject: HintFoxFixture.status("ended")),
             HTTPURLResponse(url: URL(string: "https://elsewhere.invalid/x")!, statusCode: 200, httpVersion: nil,
                             headerFields: nil)!)
        })
        do { _ = try await http.status(HintFoxFixture.session); XCTFail("redirected content accepted") }
        catch { XCTAssertEqual(error as? ChatHintFoxError, .protocolViolation("REDIRECT_REJECTED")) }
        // No token → nothing is sent.
        var sent = 0
        let anonymous = ChatHintFoxHTTP(origin: origin, token: { nil }, transport: { _ in
            sent += 1; throw URLError(.badURL)
        })
        do { _ = try await anonymous.status(HintFoxFixture.session); XCTFail() } catch {}
        XCTAssertEqual(sent, 0)
        // The live transport is ephemeral with redirects refused (same delegate type as chat binaries).
        let source = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatHintFoxAPI.swift"), encoding: .utf8)
        XCTAssertTrue(source.contains("URLSessionConfiguration.ephemeral"))
        XCTAssertTrue(source.contains("delegate: ChatNoRedirect()"))
        for file in ["ChatHintFoxAPI", "ChatHintFoxSession", "ChatHintFoxSocket", "ChatHintFoxAudio", "ChatHintFoxInline",
                     "ChatHintFoxCase"] {
            let text = try String(contentsOfFile: sourcePath("TalkHint/Chat/\(file).swift"), encoding: .utf8)
            for forbidden in ["print(", "NSLog(", "Logger(", "os_log(", "UserDefaults", "Keychain", "write(to:",
                              "FileManager", "sendChatMessage", "createChatAgata", "ChatAgataSession("] {
                XCTAssertFalse(text.contains(forbidden), "\(file) must not use \(forbidden)")
            }
        }
    }

    // MARK: UI

    func testLightDarkLargeTextChatStaysVisibleDuringFixtureConversation() async throws {
        SessionStore.shared.chatVoicePersona = .hintFox
        let harness = HintFoxHarness()
        harness.server.messages = [message(UUID().uuidString.lowercased(), 1, "user", "Расскажи про план на день",
                                           segment: nil, playback: nil),
                                   message(UUID().uuidString.lowercased(), 2, "assistant",
                                           "Вот план: встреча в 10:00, звонок в 14:00.", segment: nil, playback: nil)]
        let chat = try makeChat(harness)
        await HintFoxHarness.settle()
        let header = try XCTUnwrap(all(chat.view, ChatAgataHeaderControl.self).first)
        header.sendActions(for: .touchUpInside)
        await HintFoxHarness.settle()
        let socket = try XCTUnwrap(harness.sockets.first)
        socket.open(); socket.server(HintFoxFixture.ready())
        socket.server(["type": "transcript.partial", "segmentId": UUID().uuidString.lowercased(), "role": "user",
                       "text": "А что вечером?", "startMs": NSNull(), "endMs": NSNull()])
        socket.server(["type": "transcript.partial", "segmentId": UUID().uuidString.lowercased(), "role": "assistant",
                       "text": "Вечером свободно — могу напомнить про спорт.", "startMs": NSNull(), "endMs": NSNull()])
        await HintFoxHarness.settle(4)
        // During the conversation: header fox 80 pt (no ball), caption, chat readable and scrollable.
        XCTAssertTrue(chat.isHintFoxVoiceRunning)
        XCTAssertTrue(header.orbHost.view.isHidden)
        XCTAssertFalse(header.foxView.isHidden)
        XCTAssertEqual(header.foxView.bounds.height, ChatHintFoxView.height, accuracy: 0.5)
        XCTAssertEqual(header.caption.text, "HintFox")
        XCTAssertTrue(header.isActive)
        let scroll = try XCTUnwrap(all(chat.view, UIScrollView.self).first { $0.isScrollEnabled && !($0 is UITextView) })
        XCTAssertFalse(scroll.isHidden)
        XCTAssertGreaterThan(scroll.bounds.height, 200)
        XCTAssertNil(chat.presentedViewController, "no new screen")
        XCTAssertEqual(texts(chat).count, 4)
        let window = try XCTUnwrap(windows.last)
        snapshot(window, "HintFox-008-chat-light")
        window.overrideUserInterfaceStyle = .dark
        try await Task.sleep(nanoseconds: 120_000_000)
        snapshot(window, "HintFox-008-chat-dark")
        // Voice lines carry only the small grey waveform icon, no long caption.
        XCTAssertFalse(all(chat.view, UILabel.self).contains { $0.accessibilityIdentifier?.hasPrefix("chat-hintfox-note-") == true })
        let icons = all(chat.view, UIImageView.self).filter { $0.accessibilityIdentifier?.hasPrefix("chat-hintfox-voice-icon-") == true }
        XCTAssertEqual(icons.count, 2)
        XCTAssertEqual(icons.first?.tintColor, .secondaryLabel)
        if #available(iOS 17.0, *) {
            window.traitOverrides.preferredContentSizeCategory = .accessibilityExtraExtraLarge
        }
        window.overrideUserInterfaceStyle = .light
        try await Task.sleep(nanoseconds: 150_000_000)
        chat.view.layoutIfNeeded()
        XCTAssertGreaterThan(scroll.bounds.height, 150)
        // Large text: the conversation still scrolls to the live HintFox lines.
        XCTAssertGreaterThan(scroll.contentSize.height, scroll.bounds.height)
        scroll.setContentOffset(CGPoint(x: 0, y: scroll.contentSize.height - scroll.bounds.height
                                        + scroll.adjustedContentInset.bottom), animated: false)
        chat.view.layoutIfNeeded()
        let large = try XCTUnwrap(all(chat.view, UIImageView.self).last {
            $0.accessibilityIdentifier?.hasPrefix("chat-hintfox-voice-icon-") == true })
        let visible = scroll.convert(large.bounds, from: large)
        XCTAssertTrue(scroll.bounds.intersects(visible), "last HintFox voice line reachable by scrolling")
        snapshot(window, "HintFox-008-chat-large-text")
        chat.hintFoxVoiceForTests.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    // MARK: Install over the previous build

    func testInstallOverKeepsChatsSettingsAndSelectionReadable() throws {
        // A message persisted/returned by the previous build (no voiceSource) still decodes.
        let old = #"{"id":"m1","conversationId":"c1","sequence":3,"role":"assistant","text":"hi","status":"complete","clientRequestId":null,"attachmentIds":[],"createdAt":"2026-11-30T10:00:00Z","errorCode":null}"#
        let decoded = try JSONDecoder().decode(ChatMessage.self, from: Data(old.utf8))
        XCTAssertNil(decoded.voiceSource)
        XCTAssertNil(ChatHintFoxTranscript.noteKey(for: decoded))
        // Round trip keeps the new optional field.
        var voice = decoded
        voice.voiceSource = .init(persona: "hintfox", sessionId: HintFoxFixture.session, segmentId: "s",
                                  completeness: "uncertain", playback: "unverified")
        XCTAssertEqual(try JSONDecoder().decode(ChatMessage.self, from: JSONEncoder().encode(voice)), voice)
        // 007 capability shape still decodes (as unsupported) — no crash, no data reset.
        XCTAssertEqual(try JSONDecoder().decode(ChatCapabilities.HintFoxVoice.self, from: Data("true".utf8)).available, true)
        // Existing stored keys are untouched: persona, outbox, drafts, selection.
        let suite = "ChatHintFoxVoiceTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let outbox = ChatOutbox(owner: "owner", origin: "https://fixture.invalid", defaults: defaults)
        outbox.selectedConversationId = "c1"
        outbox.composerDrafts = ["c1": ChatComposerDraft(text: "draft", attachments: [])]
        _ = outbox.enqueue(conversationId: "c1", text: "queued", attachmentIds: [], language: "ru")
        let reopened = ChatOutbox(owner: "owner", origin: "https://fixture.invalid", defaults: defaults)
        XCTAssertEqual(reopened.selectedConversationId, "c1")
        XCTAssertEqual(reopened.composerDrafts["c1"]?.text, "draft")
        XCTAssertEqual(reopened.pendingSends.map(\.text), ["queued"])
        SessionStore.shared.chatVoicePersona = .hintFox
        XCTAssertEqual(UserDefaults.standard.string(forKey: "talkhint.chat.voice.persona"), "hintFox")
        // HintFox code persists nothing (RAM only): checked in testSameOriginRequests… by source scan.
    }

    // MARK: Fixture chat

    private func makeChat(_ harness: HintFoxHarness) throws -> ChatViewController {
        let suite = "ChatHintFoxVoiceTests.\(UUID().uuidString)"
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
    private func message(_ id: String, _ sequence: Int, _ role: String, _ text: String, segment: String?,
                         playback: String?) -> [String: Any] {
        var object: [String: Any] = ["id": id, "conversationId": HintFoxFixture.conversation, "sequence": sequence,
            "role": role, "text": text, "status": "complete", "clientRequestId": NSNull(), "attachmentIds": [],
            "createdAt": "2026-12-01T10:0\(sequence):00Z", "errorCode": NSNull()]
        if let segment {
            object["voiceSource"] = ["persona": "hintfox", "sessionId": HintFoxFixture.session, "segmentId": segment,
                                     "completeness": "uncertain", "playback": playback ?? "unverified"]
        }
        return object
    }
    private func sourcePath(_ relative: String) -> String {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent(relative).path
    }
    private func snapshot(_ window: UIWindow, _ name: String) {
        window.layoutIfNeeded()
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        let image = UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
