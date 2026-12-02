import AVFoundation
import XCTest
import UIKit
@testable import TalkHint

/// 012: production HintFox — after `ready` the microphone must reach `audio.append`
/// quickly, and every stop on the way shows an explanation with its code.
/// Fixtures only: no OpenAI, no real socket, microphone or speaker.
@MainActor
final class ChatHintFoxMicStartTests: XCTestCase {
    override func tearDown() async throws {
        await HintFoxHarness.settle(3)
        XCTAssertNil(ChatAudioOwnership.shared.owner, "a fixture leaked an audio lease")
        try await super.tearDown()
    }

    private final class Box {
        let voice: ChatHintFoxInlineVoice
        var statuses: [String?] = []
        var ended: [ChatHintFoxError?] = []
        var consent: (() -> Void)?
        init(_ voice: ChatHintFoxInlineVoice) { self.voice = voice }
    }

    private func text(_ key: String) -> String { ChatHintFoxText.get(key) }
    private func coded(_ key: String, _ code: String) -> String {
        String(format: text("errorCode"), text(key), code)
    }

    private func settle(until condition: () -> Bool, timeout: TimeInterval = 5) async {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { await HintFoxHarness.settle(1) }
        await HintFoxHarness.settle(2)
    }

    private func productionHarness() -> HintFoxHarness {
        let harness = HintFoxHarness(hintFox: HintFoxFixture.productionCapability())
        harness.server.respond(HintFoxFixtureServer.prepareKey, 201, HintFoxFixture.productionPrepared())
        return harness
    }

    private func tap(_ harness: HintFoxHarness) async throws -> Box {
        let box = Box(ChatHintFoxInlineVoice(deps: harness.deps))
        box.voice.onStatus = { box.statuses.append($0) }
        box.voice.onEnded = { box.ended.append($0) }
        box.voice.onConsentRequest = { _, _, accept in box.consent = accept }
        box.voice.tap(conversationId: HintFoxFixture.conversation, contract: .production, maxSeconds: 300,
                      valid: { true })
        await settle(until: { box.consent != nil })
        try XCTUnwrap(box.consent, "\(box.statuses)")()
        await settle(until: { !harness.sockets.isEmpty || !box.ended.isEmpty })
        return box
    }

    private func toReady(_ harness: HintFoxHarness) async throws -> (Box, FakeHintFoxSocket) {
        let box = try await tap(harness)
        let socket = try XCTUnwrap(harness.sockets.last, "\(box.statuses)")
        socket.open()
        socket.server(HintFoxFixture.productionReady())
        return (box, socket)
    }

    private func appends(_ socket: FakeHintFoxSocket) -> [[String: Any]] {
        socket.sent.filter { $0["type"] as? String == "audio.append" }
    }

    // MARK: ready → first audio.append

    func testProductionReadyStartsCaptureAndFirstAppendLeavesWithin500ms() async throws {
        let harness = productionHarness()
        // Like a real tap: the first 20 ms buffer arrives asynchronously after the engine starts.
        harness.autoCaptureAfter = 0.02
        let box = try await tap(harness)
        let socket = try XCTUnwrap(harness.sockets.last)
        socket.open()
        XCTAssertEqual(socket.types, ["start"])
        XCTAssertEqual(socket.sent[0]["contractVersion"] as? Int, 2)
        XCTAssertTrue(harness.audios.isEmpty, "microphone stays closed until ready")
        let readyAt = DispatchTime.now().uptimeNanoseconds
        socket.server(HintFoxFixture.productionReady())
        // Capture starts synchronously on `ready` — nothing is awaited in between.
        let audio = try XCTUnwrap(harness.audios.first)
        XCTAssertTrue(audio.started)
        await settle(until: { !self.appends(socket).isEmpty }, timeout: 2)
        let index = try XCTUnwrap(socket.sent.firstIndex { $0["type"] as? String == "audio.append" },
                                  "no audio.append after ready: \(harness.stageLog.report)")
        let elapsedMs = Double(socket.sentAtNs[index] - readyAt) / 1_000_000
        XCTAssertLessThanOrEqual(elapsedMs, 500, "first audio.append \(elapsedMs) ms after ready")
        let first = socket.sent[index]
        XCTAssertEqual(first["seq"] as? Int, 0)
        XCTAssertEqual(Data(base64Encoded: first["audio"] as? String ?? "")?.count, 960)
        XCTAssertTrue(box.voice.isRunning)
        XCTAssertTrue(box.ended.isEmpty)
        // Next frames continue the sequence.
        audio.capture(HintFoxFixture.pcm(5), end: harness.now)
        XCTAssertEqual(appends(socket).map { $0["seq"] as? Int }, [0, 1])
        // Technical stage log: ordered stages, no secrets, no audio.
        let stages = harness.stageLog.stages
        let expected = ["session.start", "permission", "prepare.ok", "ws.connect", "ws.open", "ws.start.sent",
                        "ready.received", "audio.started", "audio.append.first"]
        var cursor = stages.startIndex
        for stage in expected {
            let found = try XCTUnwrap(stages[cursor...].firstIndex(of: stage), "\(stage) missing in \(stages)")
            cursor = found + 1
        }
        let report = harness.stageLog.report
        XCTAssertFalse(report.contains(HintFoxFixture.ticket))
        XCTAssertFalse(report.contains(HintFoxFixture.bearer))
        XCTAssertFalse(report.contains(HintFoxFixture.pcm(300).base64EncodedString()))
        XCTAssertTrue(report.contains("afterReadyMs="), report)
        box.voice.stop(reason: "user")
        await settle(until: { harness.server.count(HintFoxFixtureServer.stopKey()) > 0 })
        XCTAssertTrue(audio.stopped)
        XCTAssertTrue(harness.stageLog.stages.contains("session.end"))
    }

    // MARK: Microphone refusals

    func testMicrophoneDeniedBeforePrepareShowsReasonAndCode() async throws {
        let harness = productionHarness()
        harness.permissionResult = false
        let box = try await tap(harness)
        await settle(until: { !box.ended.isEmpty })
        XCTAssertEqual(box.ended.first??.code, "MICROPHONE_DENIED")
        XCTAssertEqual(box.statuses.last ?? nil, coded("microphoneDenied", "MICROPHONE_DENIED"))
        XCTAssertNotEqual(text("microphoneDenied"), "microphoneDenied", "localized")
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 0, "no reservation without a microphone")
        XCTAssertTrue(harness.sockets.isEmpty)
        XCTAssertTrue(harness.audios.isEmpty)
        XCTAssertTrue(harness.stageLog.entries.contains { $0.stage == "permission" && $0.detail == "granted=false" })
    }

    func testMicrophoneRevokedAtCaptureStartAfterReadyShowsReasonAndCode() async throws {
        let harness = productionHarness()
        harness.audioStartError = .audio("MICROPHONE_DENIED")
        let (box, socket) = try await toReady(harness)
        XCTAssertFalse(box.voice.isRunning)
        XCTAssertEqual(box.ended.first??.code, "MICROPHONE_DENIED")
        let status = try XCTUnwrap(box.statuses.last ?? nil)
        XCTAssertEqual(status, coded("microphoneRevoked", "MICROPHONE_DENIED"))
        XCTAssertNotEqual(text("microphoneRevoked"), "microphoneRevoked", "localized")
        XCTAssertTrue(appends(socket).isEmpty)
        XCTAssertEqual(socket.types.last, "stop")
        XCTAssertTrue(socket.closed)
        await settle(until: { harness.server.count(HintFoxFixtureServer.stopKey()) > 0 })
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.stopKey()), 1, "reservation released")
        XCTAssertEqual(harness.server.count(HintFoxFixtureServer.prepareKey), 1, "no retry")
        XCTAssertTrue(harness.stageLog.entries.contains { $0.stage == "session.end" && $0.detail.contains("MICROPHONE_DENIED") })
    }

    func testEveryCaptureStartFailureNamesItsStep() async throws {
        for code in ["AUDIO_SESSION_CATEGORY", "AUDIO_SESSION_ACTIVATE", "AUDIO_NO_INPUT", "AUDIO_VOICE_PROCESSING",
                     "AUDIO_INPUT_INVALID", "AUDIO_ENGINE_START"] {
            let harness = productionHarness()
            harness.audioStartError = .audio(code)
            let (box, socket) = try await toReady(harness)
            XCTAssertEqual(box.ended.first??.code, code)
            XCTAssertEqual(box.statuses.last ?? nil, coded("audioFailed", code), code)
            XCTAssertFalse((box.statuses.last ?? nil)?.contains("Could not connect") ?? true)
            XCTAssertTrue(socket.closed, code)
            await settle(until: { harness.server.count(HintFoxFixtureServer.stopKey()) > 0 })
        }
        // The phone call case stays "audio busy", with its code.
        let harness = productionHarness()
        harness.audioStartError = .audio("AUDIO_PHONE_BUSY")
        let (box, _) = try await toReady(harness)
        XCTAssertEqual(box.statuses.last ?? nil, coded("audioBusy", "AUDIO_PHONE_BUSY"))
        await settle(until: { harness.server.count(HintFoxFixtureServer.stopKey()) > 0 })
    }

    // MARK: Silent microphone / system events

    func testSilentMicrophoneAfterReadyStopsVisiblyInsteadOfIdling() async throws {
        let harness = productionHarness()
        harness.firstFrameTimeout = 0.2
        let (box, socket) = try await toReady(harness)
        let audio = try XCTUnwrap(harness.audios.first)
        XCTAssertTrue(box.voice.isRunning)
        await settle(until: { !box.ended.isEmpty }, timeout: 3)
        XCTAssertEqual(box.ended.first??.code, "MIC_NO_FRAMES")
        XCTAssertEqual(box.statuses.last ?? nil, coded("microphoneSilent", "MIC_NO_FRAMES"))
        XCTAssertTrue(audio.stopped)
        XCTAssertTrue(socket.closed)
        XCTAssertTrue(appends(socket).isEmpty)
        await settle(until: { harness.server.count(HintFoxFixtureServer.stopKey()) > 0 })
    }

    func testFramesBeforeTheWatchdogKeepTheSessionAlive() async throws {
        let harness = productionHarness()
        harness.firstFrameTimeout = 0.2
        harness.autoCaptureAfter = 0.01
        let (box, socket) = try await toReady(harness)
        await settle(until: { !self.appends(socket).isEmpty })
        try await Task.sleep(nanoseconds: 350_000_000)
        XCTAssertTrue(box.voice.isRunning, "\(box.ended)")
        XCTAssertTrue(box.ended.isEmpty)
        box.voice.stop(reason: "user")
        await settle(until: { harness.server.count(HintFoxFixtureServer.stopKey()) > 0 })
    }

    func testStaleSuspendedInterruptionDoesNotStopButARealOneDoes() async throws {
        let harness = productionHarness()
        harness.autoCaptureAfter = 0.01
        let (box, socket) = try await toReady(harness)
        NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil, userInfo: [
            AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue,
            AVAudioSessionInterruptionWasSuspendedKey: true])
        await HintFoxHarness.settle()
        XCTAssertTrue(box.voice.isRunning, "a stale suspended interruption is not a real one")
        XCTAssertFalse(socket.closed)
        NotificationCenter.default.post(name: AVAudioSession.interruptionNotification, object: nil, userInfo: [
            AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue])
        await HintFoxHarness.settle()
        XCTAssertFalse(box.voice.isRunning)
        XCTAssertEqual(socket.sent.last?["reason"] as? String, "audio_interruption")
        await settle(until: { harness.server.count(HintFoxFixtureServer.stopKey()) > 0 })
    }

    func testAudioLayerFailureKeepsItsCode() async throws {
        let harness = productionHarness()
        let (box, _) = try await toReady(harness)
        let audio = try XCTUnwrap(harness.audios.first)
        audio.onFailure?("AUDIO_ENGINE_RESTART")
        XCTAssertEqual(box.ended.first??.code, "AUDIO_ENGINE_RESTART")
        XCTAssertEqual(box.statuses.last ?? nil, coded("audioInterrupted", "AUDIO_ENGINE_RESTART"))
        await settle(until: { harness.server.count(HintFoxFixtureServer.stopKey()) > 0 })
    }

    // MARK: Status text and log hygiene

    func testOwnerStopHasNoCodeAndHistoryRefreshCannotHideTheReason() throws {
        XCTAssertEqual(ChatHintFoxText.ended(nil), text("ended"))
        XCTAssertEqual(ChatHintFoxText.ended(.cancelled), text("ended"))
        XCTAssertEqual(ChatHintFoxText.ended(.transportLost), coded("transportLost", "TRANSPORT_LOST"))
        XCTAssertEqual(hintFoxPlain(coded("transportLost", "TRANSPORT_LOST")), text("transportLost"))
        // After a HintFox end the history refresh is silent on failure: the coded reason stays.
        let source = try String(contentsOfFile: sourcePath("TalkHint/Chat/ChatViewController.swift"), encoding: .utf8)
        let ended = try XCTUnwrap(source.components(separatedBy: "voice.onEnded = { [weak self] error in").last)
            .components(separatedBy: "return voice").first ?? ""
        XCTAssertTrue(ended.contains("refreshVisibleConversation(reportFailure: false)"))
    }

    func testStageLogIsBoundedAndKeepsOnlySafeCharacters() {
        let log = ChatHintFoxStageLog(capacity: 3, clock: { 1000 }, mirror: false)
        for index in 0..<5 { log.record("stage\(index)") }
        XCTAssertEqual(log.stages, ["stage2", "stage3", "stage4"])
        log.record("x", "a+b/c?d&e\"f\n" + String(repeating: "z", count: 300))
        let detail = log.entries.last?.detail ?? ""
        XCTAssertFalse(detail.contains("+") || detail.contains("/") || detail.contains("?") || detail.contains("\n"))
        XCTAssertLessThanOrEqual(detail.count, 120)
        log.clear()
        XCTAssertTrue(log.entries.isEmpty)
    }

    private func sourcePath(_ relative: String) -> String {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent(relative).path
    }
}
