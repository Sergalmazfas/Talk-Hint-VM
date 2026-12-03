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

    func testEveryRejectedFrameRecordsTypeAndCheck() async throws {
        let wrongSession = "11111111-2222-4333-8444-555555555555"
        let prod = HintFoxFixture.productionReady()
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
            ("delta before ready", [delta(0)], "delta.beforeReady", "LIVE_PROTOCOL_ERROR"),
            ("delta epoch ahead", [prod, delta(0, epoch: 3)], "delta.epoch", "LIVE_PROTOCOL_ERROR"),
            ("reset same epoch", [prod, ["type": "playback.reset", "epoch": 0]], "reset.epoch", "LIVE_PROTOCOL_ERROR"),
            ("ended other session", [prod, ["type": "ended", "sessionId": wrongSession, "reason": "user"]],
             "ended.sessionId", "LIVE_PROTOCOL_ERROR"),
            ("not json", ["{not json"], "frame.json", "LIVE_PROTOCOL_ERROR"),
            ("no type", [["sessionId": HintFoxFixture.session]], "frame.json", "LIVE_PROTOCOL_ERROR"),
            ("repeated seq", [prod, delta(0), delta(0)], "delta.seq", "INVALID_SEQUENCE"),
        ]
        for (name, frames, check, code) in cases {
            let harness = HintFoxHarness()
            let (box, socket) = try await tapToOpenSocket(harness)
            for frame in frames {
                if let text = frame as? String { socket.onText?(text) }
                else if let object = frame as? [String: Any] { socket.server(object) }
            }
            XCTAssertEqual(box.ended.count, 1, name)
            let error = try XCTUnwrap(box.ended.first ?? nil, name)
            XCTAssertEqual(error, .protocolViolation(code, check: check), name)
            XCTAssertEqual(box.statuses.last ?? nil, ChatHintFoxText.ended(error), name)
            XCTAssertTrue((box.statuses.last ?? nil)?.hasSuffix("\(code) / \(check)") == true, "\(name): \(box.statuses)")
            let violation = try XCTUnwrap(harness.stageLog.entries.first { $0.stage == "protocol.violation" }, name)
            XCTAssertEqual(violation.detail, "code=\(code) check=\(check)", name)
            let end = try XCTUnwrap(harness.stageLog.entries.last { $0.stage == "session.end" }, name)
            XCTAssertTrue(end.detail.hasPrefix("code=\(code) check=\(check) "), "\(name): \(end.detail)")
            if check.hasPrefix("ready.") {
                if check != "ready.duplicate" {
                    XCTAssertTrue(harness.audios.isEmpty, "\(name): microphone never opens")
                } else {
                    XCTAssertTrue(harness.audios.allSatisfy(\.stopped), "\(name): microphone released")
                }
                XCTAssertTrue(harness.stageLog.entries.contains { $0.stage == "ready.rejected" && $0.detail == "check=\(check)" },
                              name)
            }
            // Never frame content, tokens or chat text in the log.
            XCTAssertFalse(harness.stageLog.report.contains(HintFoxFixture.ticket), name)
            XCTAssertFalse(harness.stageLog.report.contains(HintFoxFixture.bearer), name)
            XCTAssertFalse(harness.stageLog.report.contains(HintFoxFixture.session), name)
            XCTAssertTrue(socket.closed, name)
            await HintFoxHarness.settle()
        }
    }
}
