import XCTest
@testable import TalkHint

/// 031: HintFox over Bluetooth — stricter barge-in with a hold-off, a sanitized reason for
/// every interrupt, and an 80 ms start jitter buffer. Fixtures only: no network, mic or speaker.
@MainActor
final class ChatHintFoxBluetoothTests: XCTestCase {
    private final class Box {
        let voice: ChatHintFoxInlineVoice
        init(_ voice: ChatHintFoxInlineVoice) { self.voice = voice }
    }

    override func tearDown() async throws {
        await HintFoxHarness.settle(3)
        XCTAssertNil(ChatAudioOwnership.shared.owner, "a fixture leaked an audio lease")
        try await super.tearDown()
    }

    private func delta(_ seq: Int, epoch: Int = 0) -> [String: Any] {
        ["type": "audio.delta", "seq": seq, "epoch": epoch, "audio": HintFoxFixture.pcm(1200).base64EncodedString()]
    }

    private func startToReady(_ harness: HintFoxHarness, route: String)
        async throws -> (Box, FakeHintFoxSocket, FakeHintFoxAudio) {
        let box = Box(ChatHintFoxInlineVoice(deps: harness.deps))
        box.voice.tap(conversationId: HintFoxFixture.conversation, valid: { true })
        let deadline = Date().addingTimeInterval(5)
        while harness.sockets.isEmpty, Date() < deadline { await HintFoxHarness.settle(1) }
        let socket = try XCTUnwrap(harness.sockets.last)
        socket.open()
        socket.server(HintFoxFixture.ready())
        await HintFoxHarness.settle(3)
        let audio = try XCTUnwrap(harness.audios.last)
        audio.route = route
        return (box, socket, audio)
    }

    /// One 20 ms microphone frame per step, the session clock moving with it.
    private func speak(_ harness: HintFoxHarness, _ audio: FakeHintFoxAudio, frames: Int, level: Int16) {
        for _ in 0..<frames {
            harness.now += 20
            audio.capture(HintFoxFixture.pcm(level), end: harness.now)
        }
    }

    private func interrupts(_ socket: FakeHintFoxSocket) -> Int { socket.types.filter { $0 == "interrupt" }.count }

    // MARK: Barge-in policy

    func testBargeInPolicyPerRoute() {
        typealias P = ChatHintFoxBargeIn
        // Speaker / receiver / wired: unchanged 300 ms, no hold-off.
        for route in ["speaker", "receiver", "headphones", "unknown", nil] as [String?] {
            XCTAssertFalse(P.shouldInterrupt(route: route, voicedRunMs: 280, loudRunMs: 0, sincePlaybackStartMs: 0))
            XCTAssertTrue(P.shouldInterrupt(route: route, voicedRunMs: 300, loudRunMs: 0, sincePlaybackStartMs: 0))
        }
        // Bluetooth: 300–400 ms burst is not enough, 500 ms of loud voice is.
        XCTAssertFalse(P.shouldInterrupt(route: "bluetooth", voicedRunMs: 400, loudRunMs: 400, sincePlaybackStartMs: 5_000))
        XCTAssertFalse(P.shouldInterrupt(route: "bluetooth", voicedRunMs: 900, loudRunMs: 0, sincePlaybackStartMs: 5_000),
                       "long but quiet (below 0.045 RMS) voice")
        XCTAssertTrue(P.shouldInterrupt(route: "bluetooth", voicedRunMs: 500, loudRunMs: 500, sincePlaybackStartMs: 5_000))
        // Hold-off: loud frames within 400 ms of playback start / reset do not count.
        XCTAssertFalse(P.shouldInterrupt(route: "bluetooth", voicedRunMs: 600, loudRunMs: 600, sincePlaybackStartMs: 600))
        XCTAssertFalse(P.shouldInterrupt(route: "bluetooth", voicedRunMs: 900, loudRunMs: 900, sincePlaybackStartMs: 880))
        XCTAssertTrue(P.shouldInterrupt(route: "bluetooth", voicedRunMs: 900, loudRunMs: 900, sincePlaybackStartMs: 900))
        XCTAssertEqual(P.logRoute("headphones"), "wired")
        XCTAssertEqual(P.logRoute("bluetooth"), "bluetooth")
        XCTAssertEqual(P.logRoute("speaker"), "speaker")
        XCTAssertEqual(P.logRoute("receiver"), "receiver")
        XCTAssertEqual(P.logRoute(nil), "unknown")
        XCTAssertEqual(P.logRoute("carAudio"), "unknown")
    }

    func testBluetoothShortBurstOrQuietVoiceDoesNotInterruptSustainedLoudVoiceDoes() async throws {
        let harness = HintFoxHarness()
        let (box, socket, audio) = try await startToReady(harness, route: "bluetooth")
        for seq in 0..<200 { socket.server(delta(seq)) } // 4 s of reply queued: playback active
        XCTAssertEqual(audio.queuedMs, 4_000)
        // 360 ms loud burst (typical Bluetooth echo / cough): no interrupt.
        speak(harness, audio, frames: 18, level: 9000)
        XCTAssertEqual(interrupts(socket), 0)
        speak(harness, audio, frames: 1, level: 0)
        // 800 ms of quiet voice (0.037 RMS: above the base VAD, below the Bluetooth threshold).
        speak(harness, audio, frames: 40, level: 1200)
        XCTAssertEqual(interrupts(socket), 0)
        XCTAssertEqual(audio.flushes, 0)
        speak(harness, audio, frames: 1, level: 0)
        // Sustained loud voice: 480 ms is not yet enough, 500 ms is.
        speak(harness, audio, frames: 24, level: 9000)
        XCTAssertEqual(interrupts(socket), 0)
        speak(harness, audio, frames: 1, level: 9000)
        XCTAssertEqual(interrupts(socket), 1)
        XCTAssertEqual(audio.queuedMs, 0)
        let entry = try XCTUnwrap(harness.stageLog.entries.last { $0.stage == "interrupt" })
        XCTAssertEqual(entry.detail,
                       "trigger=barge_in route=bluetooth voicedRunMs=500 inputRms=0.2747 outputLevel=0.0000 queuedMs=4000")

        // After playback.reset the 400 ms hold-off starts again: loud echo of the first
        // frames of the new epoch does not count.
        socket.server(["type": "playback.reset", "epoch": 1])
        for seq in 200..<300 { socket.server(delta(seq, epoch: 1)) }
        speak(harness, audio, frames: 44, level: 9000) // 880 ms loud, only 480 ms after hold-off
        XCTAssertEqual(interrupts(socket), 1)
        speak(harness, audio, frames: 1, level: 9000)
        XCTAssertEqual(interrupts(socket), 2)
        XCTAssertTrue(box.voice.isRunning)
        box.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    func testSpeakerKeepsThreeHundredMsBargeInAndLogsReason() async throws {
        let harness = HintFoxHarness()
        let (box, socket, audio) = try await startToReady(harness, route: "speaker")
        for seq in 0..<50 { socket.server(delta(seq)) }
        // The same quiet voice that Bluetooth ignores interrupts at 300 ms on the speaker.
        speak(harness, audio, frames: 14, level: 1200)
        XCTAssertEqual(interrupts(socket), 0)
        speak(harness, audio, frames: 1, level: 1200)
        XCTAssertEqual(interrupts(socket), 1)
        let entry = try XCTUnwrap(harness.stageLog.entries.last { $0.stage == "interrupt" })
        XCTAssertEqual(entry.detail,
                       "trigger=barge_in route=speaker voicedRunMs=300 inputRms=0.0366 outputLevel=0.0000 queuedMs=1000")
        box.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    func testManualInterruptLogsSanitizedReason() async throws {
        let harness = HintFoxHarness()
        let (box, socket, audio) = try await startToReady(harness, route: "headphones")
        for seq in 0..<10 { socket.server(delta(seq)) }
        audio.render(frames: 480, at: harness.now) // 200 ms queued ≥ 80 ms: plays at once
        speak(harness, audio, frames: 1, level: 300)
        box.voice.session?.interrupt()
        XCTAssertEqual(interrupts(socket), 1)
        let entry = try XCTUnwrap(harness.stageLog.entries.last { $0.stage == "interrupt" })
        for key in ["trigger=manual", "route=wired", "voicedRunMs=0", "inputRms=0.0092", "outputLevel=0.0366",
                    "queuedMs=180"] {
            XCTAssertTrue(entry.detail.contains(key), "\(key) in \(entry.detail)")
        }
        // Repeated interrupt while awaiting the reset: nothing sent, nothing logged.
        box.voice.session?.interrupt()
        XCTAssertEqual(harness.stageLog.entries.filter { $0.stage == "interrupt" }.count, 1)
        box.voice.stop(reason: "user")
        await HintFoxHarness.settle()
    }

    // MARK: Jitter buffer

    private func frame(_ value: Int16) -> Data { HintFoxFixture.pcm(value) }

    private func render(_ buffer: ChatHintFoxPlaybackBuffer, _ frames: Int) -> [Float] {
        var out = [Float](repeating: 1, count: frames)
        out.withUnsafeMutableBufferPointer { buffer.render(into: $0.baseAddress!, frames: frames, startMono: 1_000) }
        return out
    }

    func testJitterBufferHoldsEightyMsThenPlaysEverySample() {
        XCTAssertEqual(ChatHintFoxPlaybackBuffer.defaultPreRollSamples, 1_920)
        let buffer = ChatHintFoxPlaybackBuffer()
        XCTAssertTrue(buffer.isPreRolling)
        for value: Int16 in [1000, 2000, 3000] { XCTAssertTrue(buffer.enqueue(frame(value))) }
        // 60 ms queued: silence, the first frames are not eaten.
        XCTAssertTrue(render(buffer, 480).allSatisfy { $0 == 0 })
        XCTAssertEqual(buffer.queuedSamples, 1_440)
        XCTAssertNil(buffer.lastNonZeroRenderMs)
        XCTAssertTrue(buffer.isPreRolling)
        XCTAssertTrue(buffer.enqueue(frame(4000)))
        // 80 ms reached: all four frames play back to back, in order, without a gap.
        let out = render(buffer, 1_920)
        let expected = [Int16(1000), 2000, 3000, 4000].flatMap { [Float](repeating: Float($0) / 32767, count: 480) }
        XCTAssertEqual(out, expected)
        XCTAssertEqual(buffer.queuedSamples, 0)
        // Ran dry: the next reply waits for its own jitter buffer.
        XCTAssertTrue(buffer.isPreRolling)
        XCTAssertTrue(buffer.enqueue(frame(500)))
        XCTAssertTrue(render(buffer, 480).allSatisfy { $0 == 0 })
        XCTAssertEqual(buffer.queuedSamples, 480)
    }

    func testFlushReturnsToPreRoll() {
        let buffer = ChatHintFoxPlaybackBuffer()
        for _ in 0..<10 { XCTAssertTrue(buffer.enqueue(frame(1000))) }
        XCTAssertTrue(render(buffer, 480).allSatisfy { $0 > 0 })
        XCTAssertFalse(buffer.isPreRolling)
        buffer.flush()
        XCTAssertTrue(buffer.isPreRolling)
        XCTAssertEqual(buffer.queuedSamples, 0)
        for value: Int16 in [700, 800] { XCTAssertTrue(buffer.enqueue(frame(value))) }
        XCTAssertTrue(render(buffer, 960).allSatisfy { $0 == 0 }, "new epoch waits for 80 ms")
        XCTAssertEqual(buffer.queuedSamples, 960)
        for value: Int16 in [900, 1000] { XCTAssertTrue(buffer.enqueue(frame(value))) }
        let out = render(buffer, 1_920)
        XCTAssertEqual(Array(out.prefix(480)), [Float](repeating: Float(700) / 32767, count: 480), "first frame kept")
        XCTAssertEqual(out.last, Float(1000) / 32767)
        XCTAssertEqual(buffer.queuedSamples, 0)
    }

    func testShortReplyIsReleasedByTimeoutNotStuck() {
        XCTAssertEqual(ChatHintFoxPlaybackBuffer.defaultPreRollTimeoutSamples, 2_880)
        let buffer = ChatHintFoxPlaybackBuffer()
        // Silence without queued audio never burns the timeout.
        XCTAssertTrue(render(buffer, 4_800).allSatisfy { $0 == 0 })
        XCTAssertTrue(buffer.enqueue(frame(1500))) // 20 ms reply, shorter than 80 ms
        XCTAssertTrue(render(buffer, 2_880).allSatisfy { $0 == 0 }, "120 ms of waiting")
        XCTAssertEqual(buffer.queuedSamples, 480)
        let out = render(buffer, 960)
        XCTAssertEqual(Array(out.prefix(480)), [Float](repeating: Float(1500) / 32767, count: 480))
        XCTAssertTrue(out.suffix(480).allSatisfy { $0 == 0 })
        XCTAssertEqual(buffer.queuedSamples, 0)
        XCTAssertNotNil(buffer.lastNonZeroRenderMs)
    }
}
