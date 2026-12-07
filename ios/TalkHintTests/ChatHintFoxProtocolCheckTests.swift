import XCTest
@testable import TalkHint

/// 015: every rejected server frame names the exact rule it failed (stage log + on-screen
/// code), and the exact production `ready` passes. Fixtures only: no network, mic or speaker.
@MainActor
final class ChatHintFoxProtocolCheckTests: XCTestCase {
    private final class Box {
        let voice: ChatHintFoxInlineVoice
        var statuses: [String?] = []
        var ended: [ChatHintFoxError?] = []
        var partials: [(String, String)] = []
        var saved: [ChatHintFoxSavedLine] = []
        init(_ voice: ChatHintFoxInlineVoice) { self.voice = voice }
    }

    /// Byte-for-byte shape of the production `ready` (server/chat/hintfox/session.ts:
    /// JSON.stringify key order, ints, a real boolean ownerPilot and contextTruncated).
    private static func productionReadyText(contextTruncated: Bool) -> String {
        #"{"type":"ready","sessionId":"\#(HintFoxFixture.session)","model":"gpt-live-1.1","voice":"marin","#
            + #""contractVersion":2,"environment":"production","ownerPilot":true,"#
            + #""inputSampleRateHz":24000,"outputSampleRateHz":24000,"contextTruncated":\#(contextTruncated)}"#
    }

    private static func parse(_ text: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
    }

    private static func with(_ base: [String: Any], _ changes: [String: Any?]) -> [String: Any] {
        var object = base
        for (key, value) in changes { object[key] = value } // nil removes the field
        return object
    }

    /// Through a real JSON round trip, like the socket text.
    private static func roundTrip(_ object: [String: Any]) throws -> [String: Any] {
        try parse(String(data: JSONSerialization.data(withJSONObject: object), encoding: .utf8)!)
    }

    private func delta(_ seq: Int, epoch: Int = 0) -> [String: Any] {
        ["type": "audio.delta", "seq": seq, "epoch": epoch, "audio": HintFoxFixture.pcm(1200).base64EncodedString()]
    }

    private func settle(until condition: () -> Bool, timeout: TimeInterval = 5) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { await HintFoxHarness.settle(1) }
        await HintFoxHarness.settle(2)
    }

    private func tapToOpenSocket(_ harness: HintFoxHarness,
                                 contract: ChatHintFoxSessionContract = .production) async throws -> (Box, FakeHintFoxSocket) {
        if contract == .production {
            harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
        }
        let box = Box(ChatHintFoxInlineVoice(deps: harness.deps))
        box.voice.onStatus = { box.statuses.append($0) }
        box.voice.onEnded = { box.ended.append($0) }
        box.voice.onPartial = { _, role, text in box.partials.append((role, text)) }
        box.voice.onSaved = { line, _ in box.saved.append(line) }
        box.voice.tap(conversationId: HintFoxFixture.conversation, contract: contract, valid: { true })
        await settle(until: { !harness.sockets.isEmpty || !box.ended.isEmpty })
        let socket = try XCTUnwrap(harness.sockets.last, "\(box.statuses) \(harness.server.keys)")
        socket.open()
        return (box, socket)
    }

    override func tearDown() async throws {
        await HintFoxHarness.settle(3)
        XCTAssertNil(ChatAudioOwnership.shared.owner, "a fixture leaked an audio lease")
        try await super.tearDown()
    }

    // MARK: Pure checks

    func testExactProductionReadyPassesMatches() throws {
        for truncated in [false, true] {
            let object = try Self.parse(Self.productionReadyText(contextTruncated: truncated))
            XCTAssertTrue(ChatHintFoxSessionContract.production.matches(
                contractVersion: object["contractVersion"], environment: object["environment"],
                ownerPilot: object["ownerPilot"]))
            XCTAssertNil(ChatHintFoxSessionContract.production.mismatch(
                contractVersion: object["contractVersion"], environment: object["environment"],
                ownerPilot: object["ownerPilot"]))
            XCTAssertNil(ChatHintFoxFrameCheck.ready(object, sessionId: HintFoxFixture.session,
                                                     contract: .production, alreadyReady: false, opened: true))
        }
        // The fixture used by older tests is the same frame.
        XCTAssertNil(ChatHintFoxFrameCheck.ready(try Self.roundTrip(HintFoxFixture.productionReady()),
            sessionId: HintFoxFixture.session, contract: .production, alreadyReady: false, opened: true))
    }

    func testEachWrongReadyFieldNamesItsOwnCheck() throws {
        let prod = HintFoxFixture.productionReady()
        let dev = HintFoxFixture.ready()
        let cases: [(ChatHintFoxSessionContract, [String: Any], String)] = [
            (.production, Self.with(prod, ["contractVersion": 1]), "ready.contractVersion"),
            (.production, Self.with(prod, ["contractVersion": nil]), "ready.contractVersion"),
            (.production, Self.with(prod, ["contractVersion": "2"]), "ready.contractVersion"),
            (.production, Self.with(prod, ["contractVersion": 2.5]), "ready.contractVersion"),
            (.production, Self.with(prod, ["contractVersion": true]), "ready.contractVersion"),
            (.production, Self.with(prod, ["environment": "development"]), "ready.environment"),
            (.production, Self.with(prod, ["environment": nil]), "ready.environment"),
            (.production, Self.with(prod, ["ownerPilot": false]), "ready.ownerPilot"),
            (.production, Self.with(prod, ["ownerPilot": nil]), "ready.ownerPilot"),
            (.production, Self.with(prod, ["ownerPilot": 1]), "ready.ownerPilot"),
            (.production, Self.with(prod, ["ownerPilot": "true"]), "ready.ownerPilot"),
            (.production, Self.with(prod, ["sessionId": "11111111-2222-4333-8444-555555555555"]), "ready.sessionId"),
            (.production, Self.with(prod, ["sessionId": nil]), "ready.sessionId"),
            (.production, Self.with(prod, ["model": "gpt-realtime"]), "ready.model"),
            (.production, Self.with(prod, ["voice": "alloy"]), "ready.voice"),
            (.production, Self.with(prod, ["inputSampleRateHz": 16000]), "ready.inputRate"),
            (.production, Self.with(prod, ["inputSampleRateHz": nil]), "ready.inputRate"),
            (.production, Self.with(prod, ["outputSampleRateHz": 48000]), "ready.outputRate"),
            (.production, dev, "ready.contractVersion"),
            (.development, prod, "ready.contractVersion"),
            (.development, Self.with(dev, ["environment": "production"]), "ready.environment"),
            (.development, Self.with(dev, ["ownerPilot": true]), "ready.ownerPilot"),
        ]
        for (contract, frame, expected) in cases {
            let object = try Self.roundTrip(frame)
            XCTAssertEqual(ChatHintFoxFrameCheck.ready(object, sessionId: HintFoxFixture.session, contract: contract,
                                                       alreadyReady: false, opened: true), expected, "\(frame)")
            // matches() and mismatch() agree: identity rules fail matches(), the rest pass it.
            let identity = ["ready.contractVersion", "ready.environment", "ready.ownerPilot"].contains(expected)
            XCTAssertEqual(contract.matches(contractVersion: object["contractVersion"],
                environment: object["environment"], ownerPilot: object["ownerPilot"]), !identity, "\(frame)")
        }
        // Dev 008 shape (no identity) still passes; checks were not relaxed or tightened.
        XCTAssertNil(ChatHintFoxFrameCheck.ready(try Self.roundTrip(dev), sessionId: HintFoxFixture.session,
                                                 contract: .development, alreadyReady: false, opened: true))
        XCTAssertEqual(ChatHintFoxFrameCheck.ready(try Self.roundTrip(prod), sessionId: HintFoxFixture.session,
                                                   contract: .production, alreadyReady: true, opened: true),
                       "ready.duplicate")
        XCTAssertEqual(ChatHintFoxFrameCheck.reset(["epoch": 0], currentEpoch: 0), "reset.epoch")
        XCTAssertEqual(ChatHintFoxFrameCheck.reset([:], currentEpoch: 0), "reset.epoch")
        XCTAssertNil(ChatHintFoxFrameCheck.reset(["epoch": 1], currentEpoch: 0))
        XCTAssertEqual(ChatHintFoxFrameCheck.ended(["sessionId": "x"], sessionId: HintFoxFixture.session), "ended.sessionId")
        XCTAssertNil(ChatHintFoxFrameCheck.ended(["sessionId": HintFoxFixture.session], sessionId: HintFoxFixture.session))
    }

    func testOnScreenCodeNamesTheCheck() {
        let error = ChatHintFoxError.protocolViolation("LIVE_PROTOCOL_ERROR", check: "ready.ownerPilot")
        XCTAssertEqual(error.code, "LIVE_PROTOCOL_ERROR")
        XCTAssertEqual(error.displayCode, "LIVE_PROTOCOL_ERROR / ready.ownerPilot")
        XCTAssertEqual(error.messageKey, "protocolError")
        XCTAssertEqual(ChatHintFoxText.ended(error), String(format: ChatHintFoxText.get("errorCode"),
            ChatHintFoxText.get("protocolError"), "LIVE_PROTOCOL_ERROR / ready.ownerPilot"))
        // Without a check the code is unchanged.
        XCTAssertEqual(ChatHintFoxError.protocolViolation("PREPARE_INVALID").displayCode, "PREPARE_INVALID")
    }

    // MARK: Session

    func testProductionReadyTextStartsMicrophoneAndAudioAppend() async throws {
        let harness = HintFoxHarness()
        let (box, socket) = try await tapToOpenSocket(harness)
        socket.onText?(Self.productionReadyText(contextTruncated: true))
        let audio = try XCTUnwrap(harness.audios.first, "ready rejected: \(box.statuses) \(harness.stageLog.report)")
        XCTAssertTrue(audio.started)
        XCTAssertTrue(box.ended.isEmpty)
        audio.capture(HintFoxFixture.pcm(300), end: harness.now)
        let append = try XCTUnwrap(socket.sent.first { $0["type"] as? String == "audio.append" })
        XCTAssertEqual(append["seq"] as? Int, 0)
        XCTAssertTrue(harness.stageLog.stages.contains("ready.received"))
        XCTAssertTrue(harness.stageLog.stages.contains("audio.append.first"))
        XCTAssertFalse(harness.stageLog.stages.contains("protocol.violation"))
        box.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    func testInterruptResetThenAudioPlays() async throws {
        let harness = HintFoxHarness()
        let (box, socket) = try await tapToOpenSocket(harness)
        socket.onText?(Self.productionReadyText(contextTruncated: false))
        let audio = try XCTUnwrap(harness.audios.first)
        audio.capture(HintFoxFixture.pcm(300), end: harness.now)
        socket.server(delta(0))
        XCTAssertEqual(audio.queuedMs, 20)
        box.voice.session?.interrupt()
        XCTAssertEqual(audio.queuedMs, 0)
        XCTAssertEqual(socket.types.filter { $0 == "interrupt" }.count, 1)
        socket.server(delta(1)) // in flight before the reset: dropped, not an error
        XCTAssertEqual(audio.queuedMs, 0)
        socket.server(["type": "playback.reset", "epoch": 1])
        socket.server(delta(2, epoch: 1))
        XCTAssertEqual(audio.queuedMs, 20)
        XCTAssertTrue(box.ended.isEmpty, "\(box.statuses)")
        XCTAssertFalse(socket.closed)
        box.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    /// 023: every rejected server frame is logged with its rule (code, check, type, seq, epoch,
    /// local ready) and SKIPPED: no stop, no alert, the socket stays open and the next valid
    /// frame is accepted. Foreign ready never opens the microphone.
    func testEveryRejectedFrameIsLoggedSkippedAndNextValidFrameAccepted() async throws {
        let wrongSession = "11111111-2222-4333-8444-555555555555"
        let prod = HintFoxFixture.productionReady()
        let segment = "22222222-3333-4444-8555-666666666666"
        // (frames sent after open, expected check, expected code)
        let cases: [(String, [Any], String, String)] = [
            ("ownerPilot false", [Self.with(prod, ["ownerPilot": false])], "ready.ownerPilot", "LIVE_PROTOCOL_ERROR"),
            ("environment dev", [Self.with(prod, ["environment": "development"])], "ready.environment", "LIVE_PROTOCOL_ERROR"),
            ("contractVersion 1", [Self.with(prod, ["contractVersion": 1])], "ready.contractVersion", "LIVE_PROTOCOL_ERROR"),
            ("sessionId", [Self.with(prod, ["sessionId": wrongSession])], "ready.sessionId", "LIVE_PROTOCOL_ERROR"),
            ("model", [Self.with(prod, ["model": "x"])], "ready.model", "LIVE_PROTOCOL_ERROR"),
            ("voice", [Self.with(prod, ["voice": "alloy"])], "ready.voice", "LIVE_PROTOCOL_ERROR"),
            ("inputRate", [Self.with(prod, ["inputSampleRateHz": 16000])], "ready.inputRate", "LIVE_PROTOCOL_ERROR"),
            ("outputRate", [Self.with(prod, ["outputSampleRateHz": 16000])], "ready.outputRate", "LIVE_PROTOCOL_ERROR"),
            ("duplicate", [prod, prod], "ready.duplicate", "LIVE_PROTOCOL_ERROR"),
            ("delta epoch ahead", [prod, delta(0, epoch: 3)], "delta.epoch", "LIVE_PROTOCOL_ERROR"),
            ("delta no audio", [prod, ["type": "audio.delta", "seq": 0, "epoch": 0]], "delta.fields", "LIVE_PROTOCOL_ERROR"),
            ("delta bad audio", [prod, ["type": "audio.delta", "seq": 0, "epoch": 0, "audio": "%%%"]],
             "delta.audio", "INVALID_AUDIO"),
            ("reset same epoch", [prod, ["type": "playback.reset", "epoch": 0]], "reset.epoch", "LIVE_PROTOCOL_ERROR"),
            ("ended other session", [prod, ["type": "ended", "sessionId": wrongSession, "reason": "user"]],
             "ended.sessionId", "LIVE_PROTOCOL_ERROR"),
            ("not json", ["{not json"], "frame.json", "LIVE_PROTOCOL_ERROR"),
            ("no type", [["sessionId": HintFoxFixture.session]], "frame.json", "LIVE_PROTOCOL_ERROR"),
            ("bad ping", [prod, ["type": "ping", "id": "x"]], "ping.id", "LIVE_PROTOCOL_ERROR"),
            ("repeated seq", [prod, delta(0), delta(0)], "delta.seq", "INVALID_SEQUENCE"),
            ("bad partial", [prod, ["type": "transcript.partial", "segmentId": "x", "role": "user", "text": "a"]],
             "partial.fields", "LIVE_INVALID_TRANSCRIPT"),
            ("bad saved", [prod, ["type": "message.saved", "segmentId": segment, "role": "user", "text": "a"]],
             "saved.fields", "LIVE_INVALID_TRANSCRIPT"),
        ]
        for (name, frames, check, code) in cases {
            let harness = HintFoxHarness()
            let (box, socket) = try await tapToOpenSocket(harness)
            for frame in frames {
                if let text = frame as? String { socket.onText?(text) }
                else if let object = frame as? [String: Any] { socket.server(object) }
            }
            XCTAssertTrue(box.ended.isEmpty, "\(name): \(box.statuses)")
            XCTAssertFalse(socket.closed, name)
            XCTAssertFalse(socket.types.contains("stop"), name)
            let violation = try XCTUnwrap(harness.stageLog.entries.first { $0.stage == "protocol.violation" }, name)
            XCTAssertTrue(violation.detail.hasPrefix("code=\(code) check=\(check) type="), "\(name): \(violation.detail)")
            XCTAssertTrue(violation.detail.contains(" seq=") && violation.detail.contains(" epoch="), name)
            XCTAssertTrue(violation.detail.contains(" ready="), name)
            if check.hasPrefix("ready.") {
                if check != "ready.duplicate" {
                    XCTAssertTrue(harness.audios.isEmpty, "\(name): microphone never opens")
                    XCTAssertEqual(box.voice.session?.ready, false, name)
                }
                XCTAssertTrue(harness.stageLog.entries.contains { $0.stage == "ready.rejected" && $0.detail == "check=\(check)" },
                              name)
            }
            // The next valid frames are accepted: ready (if still needed), then playable audio.
            let session = try XCTUnwrap(box.voice.session, name)
            if !session.ready { socket.server(prod) }
            XCTAssertEqual(harness.audios.count, 1, "\(name): exactly one capture")
            let audio = try XCTUnwrap(harness.audios.first, name)
            XCTAssertTrue(audio.started && !audio.stopped, name)
            let queuedBefore = audio.queuedMs
            socket.server(delta(100, epoch: session.epoch))
            XCTAssertEqual(audio.queuedMs, queuedBefore + 20, name)
            socket.server(["type": "transcript.partial", "segmentId": segment, "role": "user", "text": "ok"])
            XCTAssertEqual(box.partials.last?.1, "ok", name)
            // Never frame content, tokens or chat text in the log.
            XCTAssertFalse(harness.stageLog.report.contains(HintFoxFixture.ticket), name)
            XCTAssertFalse(harness.stageLog.report.contains(HintFoxFixture.bearer), name)
            XCTAssertFalse(harness.stageLog.report.contains(HintFoxFixture.session), name)
            XCTAssertTrue(box.ended.isEmpty, name)
            box.voice.stop(reason: "user")
            XCTAssertTrue(audio.stopped, name)
            XCTAssertTrue(socket.closed, name)
            await HintFoxHarness.settle()
        }
    }

    /// 023: provider audio before ready (the 07.12 race) is buffered, played in order after a
    /// valid ready; ready.ack goes out exactly once and only when the server announced it.
    func testDeltaBeforeReadyIsBufferedThenPlaysAndReadyAckSentOnce() async throws {
        let harness = HintFoxHarness()
        let (box, socket) = try await tapToOpenSocket(harness)
        socket.server(delta(0))
        socket.server(delta(1))
        XCTAssertTrue(box.ended.isEmpty, "\(box.statuses)")
        XCTAssertTrue(harness.audios.isEmpty, "no capture before ready")
        XCTAssertFalse(socket.closed)
        XCTAssertEqual(box.voice.session?.pendingDeltaBytes, 2 * ChatHintFoxContract.frameBytes)
        XCTAssertTrue(harness.stageLog.entries.contains {
            $0.stage == "protocol.violation" && $0.detail.contains("check=delta.beforeReady") && $0.detail.hasSuffix("ready=false buffered")
        })
        var ready = HintFoxFixture.productionReady()
        ready["readyAckSupported"] = true
        socket.server(ready)
        let audio = try XCTUnwrap(harness.audios.first)
        XCTAssertTrue(audio.started)
        XCTAssertEqual(audio.queuedMs, 40, "both early frames play after ready")
        XCTAssertEqual(box.voice.session?.pendingDeltaBytes, 0)
        let acks = socket.sent.filter { $0["type"] as? String == "ready.ack" }
        XCTAssertEqual(acks.count, 1)
        XCTAssertEqual(acks.first?["sessionId"] as? String, HintFoxFixture.session)
        XCTAssertEqual(acks.first?.count, 2, "only type + sessionId")
        XCTAssertEqual(Array(socket.types.prefix(2)), ["start", "ready.ack"])
        audio.capture(HintFoxFixture.pcm(300), end: harness.now)
        XCTAssertEqual(socket.sent.first { $0["type"] as? String == "audio.append" }?["seq"] as? Int, 0)
        // A repeated valid ready: logged + ignored, no second ack, no second capture.
        socket.server(ready)
        XCTAssertEqual(socket.types.filter { $0 == "ready.ack" }.count, 1)
        XCTAssertEqual(harness.audios.count, 1)
        XCTAssertFalse(audio.stopped)
        socket.server(delta(2))
        XCTAssertEqual(audio.queuedMs, 60, "conversation continues")
        XCTAssertTrue(box.ended.isEmpty)
        box.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    func testReadyAckOnlyForRealBooleanAnnouncement() async throws {
        for flag in [nil, false, 1, "true"] as [Any?] {
            let harness = HintFoxHarness()
            let (box, socket) = try await tapToOpenSocket(harness)
            var ready = HintFoxFixture.productionReady()
            ready["readyAckSupported"] = flag
            socket.server(ready)
            XCTAssertEqual(harness.audios.count, 1, "\(String(describing: flag))")
            XCTAssertFalse(socket.types.contains("ready.ack"), "\(String(describing: flag))")
            box.voice.stop(reason: "user")
            await HintFoxHarness.settle()
        }
    }

    /// 023: at most 0.5 s (24 000 bytes) is held before ready; the oldest is dropped, never a stop.
    /// Stop clears whatever is still waiting.
    func testPreReadyBufferIsBoundedDropsOldestAndStopClearsIt() async throws {
        let harness = HintFoxHarness()
        let (box, socket) = try await tapToOpenSocket(harness)
        for seq in 0..<30 { socket.server(delta(seq)) }
        XCTAssertTrue(box.ended.isEmpty)
        XCTAssertEqual(box.voice.session?.pendingDeltaBytes, ChatHintFoxContract.preReadyAudioLimitBytes)
        XCTAssertEqual(box.voice.session?.pendingDeltaDropped, 5)
        XCTAssertTrue(harness.stageLog.entries.contains {
            $0.stage == "protocol.violation" && $0.detail.contains("check=delta.preReadyOverflow")
        })
        // A future epoch before ready is skipped and does not move the epoch.
        socket.server(delta(30, epoch: 4))
        XCTAssertEqual(box.voice.session?.epoch, 0)
        socket.server(HintFoxFixture.productionReady())
        let audio = try XCTUnwrap(harness.audios.first)
        XCTAssertEqual(audio.queuedMs, 500, "exactly the newest 0.5 s")
        XCTAssertTrue(box.ended.isEmpty)
        box.voice.stop(reason: "user")
        await HintFoxHarness.settle()

        let second = HintFoxHarness()
        let (box2, socket2) = try await tapToOpenSocket(second)
        socket2.server(delta(0))
        let session = try XCTUnwrap(box2.voice.session)
        XCTAssertGreaterThan(session.pendingDeltaBytes, 0)
        box2.voice.stop(reason: "user")
        XCTAssertEqual(session.pendingDeltaBytes, 0, "stop drops waiting audio")
        XCTAssertTrue(second.audios.isEmpty, "never captured")
        await HintFoxHarness.settle()
    }

    /// 023: valid ready → interrupt → reset → new delta: ready, microphone and audio session stay.
    /// Stale/repeated reset and a future epoch are logged and skipped without rollback.
    func testResetAfterInterruptKeepsReadyAndMicrophone() async throws {
        let harness = HintFoxHarness()
        let (box, socket) = try await tapToOpenSocket(harness)
        socket.server(HintFoxFixture.productionReady())
        let audio = try XCTUnwrap(harness.audios.first)
        let session = try XCTUnwrap(box.voice.session)
        audio.capture(HintFoxFixture.pcm(300), end: harness.now)
        socket.server(delta(0))
        session.interrupt()
        XCTAssertTrue(session.awaitingReset)
        socket.server(["type": "playback.reset", "epoch": 1])
        XCTAssertEqual(session.epoch, 1)
        XCTAssertFalse(session.awaitingReset)
        XCTAssertTrue(session.ready)
        socket.server(["type": "playback.reset", "epoch": 1]) // repeated
        socket.server(["type": "playback.reset", "epoch": 0]) // stale
        XCTAssertEqual(session.epoch, 1, "no rollback")
        socket.server(delta(1, epoch: 0)) // old epoch: accepted seq, never played
        XCTAssertEqual(audio.queuedMs, 0)
        socket.server(delta(2, epoch: 5)) // unknown future epoch: skipped
        XCTAssertEqual(session.epoch, 1)
        socket.server(delta(3, epoch: 1))
        XCTAssertEqual(audio.queuedMs, 20)
        XCTAssertTrue(session.ready)
        XCTAssertTrue(audio.started && !audio.stopped)
        XCTAssertEqual(harness.audios.count, 1)
        audio.capture(HintFoxFixture.pcm(300), end: harness.now)
        XCTAssertEqual(socket.types.filter { $0 == "audio.append" }.count, 2, "microphone still sends")
        XCTAssertEqual(harness.stageLog.entries.filter { $0.stage == "protocol.violation" }.count, 3)
        XCTAssertTrue(box.ended.isEmpty)
        XCTAssertFalse(socket.closed)
        box.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    /// 023: partial/saved keep flowing after anomalies; an empty placeholder is never "saved".
    /// Ten conversations in a row with barge-ins: both roles reach the history each time.
    func testTenConversationsWithInterruptsAndAnomaliesSaveBothRoles() async throws {
        for run in 0..<10 {
            let harness = HintFoxHarness()
            let (box, socket) = try await tapToOpenSocket(harness)
            socket.server(delta(0)) // early audio, as in the 07.12 race
            socket.server(HintFoxFixture.productionReady())
            let audio = try XCTUnwrap(harness.audios.first, "run \(run)")
            audio.capture(HintFoxFixture.pcm(300), end: harness.now)
            socket.onText?("{garbage")
            socket.server(delta(0)) // duplicate seq
            box.voice.session?.interrupt()
            socket.server(["type": "playback.reset", "epoch": 1])
            socket.server(delta(1, epoch: 1))
            XCTAssertEqual(audio.queuedMs, 20, "run \(run)")
            let user = UUID().uuidString.lowercased(), assistant = UUID().uuidString.lowercased()
            socket.server(["type": "transcript.partial", "segmentId": user, "role": "user", "text": "привет"])
            socket.server(["type": "message.saved", "segmentId": user, "messageId": UUID().uuidString.lowercased(),
                           "sequence": 2 * run, "role": "user", "text": "   ", "source": "hintfox_voice"])
            XCTAssertTrue(box.saved.isEmpty, "run \(run): empty placeholder is not saved")
            socket.server(["type": "message.saved", "segmentId": user, "messageId": UUID().uuidString.lowercased(),
                           "sequence": 2 * run, "role": "user", "text": "привет", "source": "hintfox_voice"])
            socket.server(["type": "message.saved", "segmentId": assistant, "messageId": UUID().uuidString.lowercased(),
                           "sequence": 2 * run + 1, "role": "assistant", "text": "здравствуй", "source": "hintfox_voice"])
            XCTAssertEqual(box.saved.map(\.role), ["user", "assistant"], "run \(run)")
            XCTAssertTrue(box.ended.isEmpty, "run \(run): \(box.statuses)")
            XCTAssertEqual(socket.types.filter { $0 == "start" }.count, 1)
            socket.server(["type": "ended", "sessionId": HintFoxFixture.session, "reason": "user"])
            XCTAssertEqual(box.ended.count, 1)
            XCTAssertNil(box.ended.first ?? nil, "run \(run): server ended is a normal end")
            XCTAssertTrue(audio.stopped)
            XCTAssertEqual(harness.audios.count, 1, "capture/release once")
            await HintFoxHarness.settle()
        }
    }

    /// 023: a real transport failure still ends visibly; a stuck handshake still has a bounded
    /// watchdog (no paid reconnect); denied microphone after ready still stops.
    func testRealFailuresStillEndWithClearCode() async throws {
        let dropped = HintFoxHarness()
        let (box, socket) = try await tapToOpenSocket(dropped)
        socket.server(HintFoxFixture.productionReady())
        socket.onText?("{garbage")
        socket.drop()
        XCTAssertEqual(box.ended.count, 1)
        XCTAssertEqual(box.ended.first ?? nil, .transportLost)
        XCTAssertTrue(dropped.audios.allSatisfy(\.stopped))
        await HintFoxHarness.settle()
        XCTAssertEqual(dropped.sockets.count, 1, "no reconnect")

        let stuck = HintFoxHarness()
        stuck.readyTimeout = 0.3
        let (box2, socket2) = try await tapToOpenSocket(stuck)
        socket2.onText?("{garbage")
        socket2.server(delta(0))
        XCTAssertTrue(box2.ended.isEmpty)
        await settle(until: { !box2.ended.isEmpty })
        XCTAssertEqual(box2.ended.first ?? nil, .server("LIVE_NOT_READY"))
        XCTAssertTrue(stuck.audios.isEmpty)
        XCTAssertEqual(stuck.sockets.count, 1, "no reconnect")
        XCTAssertNil(box2.voice.session)

        let revoked = HintFoxHarness()
        let (box3, socket3) = try await tapToOpenSocket(revoked)
        socket3.server(HintFoxFixture.productionReady())
        let audio = try XCTUnwrap(revoked.audios.first)
        audio.onFailure?("MICROPHONE_DENIED")
        XCTAssertEqual(box3.ended.first ?? nil, .audio("MICROPHONE_DENIED"))
        XCTAssertTrue(audio.stopped)
        XCTAssertTrue(socket3.closed)
        await HintFoxHarness.settle()
    }
}
