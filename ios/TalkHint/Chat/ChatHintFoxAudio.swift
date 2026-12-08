import AVFoundation
import Foundation
import os

/// PCM helpers for HintFox: PCM16LE mono 24 kHz, 20 ms / 960-byte frames. Memory only.
enum ChatHintFoxPCM {
    static func int16(_ sample: Float) -> Int16 {
        guard sample.isFinite else { return 0 }
        return Int16((min(1, max(-1, sample)) * 32767).rounded())
    }
    static func data(_ samples: [Int16]) -> Data {
        var bytes = Data(capacity: samples.count * 2)
        for value in samples {
            let le = UInt16(bitPattern: value).littleEndian
            bytes.append(UInt8(le & 0xff)); bytes.append(UInt8(le >> 8))
        }
        return bytes
    }
    static func samples(_ data: Data) -> [Int16] {
        var out = [Int16](); out.reserveCapacity(data.count / 2)
        var index = data.startIndex
        while index + 1 < data.endIndex {
            out.append(Int16(bitPattern: UInt16(data[index]) | UInt16(data[index + 1]) << 8))
            index += 2
        }
        return out
    }
    /// Server output chunk: base64, even, 2…960 bytes.
    static func decodeDelta(_ base64: String) -> Data? {
        guard base64.count <= 1_400, let data = Data(base64Encoded: base64),
              data.count >= 2, data.count <= ChatHintFoxContract.frameBytes, data.count % 2 == 0 else { return nil }
        return data
    }
    /// Normalized RMS 0…1.
    static func rms(_ data: Data) -> Double {
        let values = samples(data)
        guard !values.isEmpty else { return 0 }
        let sum = values.reduce(0.0) { $0 + Double($1) * Double($1) }
        return min(1, (sum / Double(values.count)).squareRoot() / 32767)
    }
}

/// Stateful linear resampler from the real device input rate to 24 kHz.
struct ChatHintFoxResampler {
    let inputRate: Double
    private var position: Double = 0
    private var last: Float?

    init(inputRate: Double) { self.inputRate = inputRate }

    mutating func process(_ input: [Float]) -> [Int16] {
        guard inputRate.isFinite, inputRate > 0, !input.isEmpty else { return [] }
        let x = (last.map { [$0] } ?? []) + input
        let step = inputRate / Double(ChatHintFoxContract.sampleRate)
        var out = [Int16]()
        out.reserveCapacity(Int(Double(input.count) / step) + 2)
        while position + 1 < Double(x.count) {
            let i = Int(position)
            let fraction = Float(position - Double(i))
            let a = x[i].isFinite ? x[i] : 0, b = x[i + 1].isFinite ? x[i + 1] : 0
            out.append(ChatHintFoxPCM.int16(a + (b - a) * fraction))
            position += step
        }
        position -= Double(x.count - 1)
        last = x.last
        return out
    }
}

/// Splits a continuous PCM16 stream into exact 960-byte frames.
struct ChatHintFoxFramer {
    private var pending = Data()
    mutating func append(_ samples: [Int16]) -> [Data] {
        pending.append(ChatHintFoxPCM.data(samples))
        var frames: [Data] = []
        while pending.count >= ChatHintFoxContract.frameBytes {
            frames.append(Data(pending.prefix(ChatHintFoxContract.frameBytes)))
            pending.removeFirst(ChatHintFoxContract.frameBytes)
        }
        return frames
    }
}

/// Local energy VAD on the captured 24 kHz frames. Speech end = end of the last voiced frame.
struct ChatHintFoxVAD {
    enum Event: Equatable { case speechStarted, speechEnded(Int64) }
    var threshold = 0.02
    var hangoverMs: Int64 = 600
    var minVoicedMs: Int64 = 100
    /// 031: stricter energy for barge-in over Bluetooth playback (echo leaks through HFP).
    var loudThreshold = ChatHintFoxBargeIn.bluetoothThreshold
    private(set) var voicedRunMs: Int64 = 0
    /// 031: continuous run of frames at or above `loudThreshold`.
    private(set) var loudRunMs: Int64 = 0
    private(set) var inSpeech = false
    private(set) var lastLevel = 0.0
    private var lastVoicedEnd: Int64?

    mutating func process(frame: Data, endMono: Int64) -> Event? {
        let duration = Int64(frame.count / 2) * 1000 / Int64(ChatHintFoxContract.sampleRate)
        lastLevel = ChatHintFoxPCM.rms(frame)
        loudRunMs = lastLevel >= loudThreshold ? loudRunMs + duration : 0
        if lastLevel >= threshold {
            voicedRunMs += duration
            lastVoicedEnd = endMono
            if !inSpeech, voicedRunMs >= minVoicedMs { inSpeech = true; return .speechStarted }
            return nil
        }
        voicedRunMs = 0
        if inSpeech, let end = lastVoicedEnd, endMono - end >= hangoverMs {
            inSpeech = false
            return .speechEnded(end)
        }
        return nil
    }
}

/// 031: barge-in decision during active playback. Speaker / receiver / wired keep the
/// 300 ms responsiveness; Bluetooth needs louder (≥ 0.045 RMS) and longer (≥ 500 ms) voice,
/// and loud frames inside the 400 ms hold-off after playback start / the last
/// `playback.reset` do not count (echo of the first frames over Bluetooth).
enum ChatHintFoxBargeIn {
    static let baseRunMs: Int64 = 300
    static let bluetoothThreshold = 0.045
    static let bluetoothRunMs: Int64 = 500
    static let bluetoothHoldoffMs: Int64 = 400

    static func isBluetooth(_ route: String?) -> Bool { route == "bluetooth" }

    /// `sincePlaybackStartMs`: time since playback became active or since the last reset.
    static func shouldInterrupt(route: String?, voicedRunMs: Int64, loudRunMs: Int64,
                                sincePlaybackStartMs: Int64) -> Bool {
        guard isBluetooth(route) else { return voicedRunMs >= baseRunMs }
        let afterHoldoff = max(0, sincePlaybackStartMs - bluetoothHoldoffMs)
        return min(loudRunMs, afterHoldoff) >= bluetoothRunMs
    }

    /// Stage-log route name: bluetooth / speaker / receiver / wired / unknown.
    static func logRoute(_ route: String?) -> String {
        switch route {
        case "bluetooth", "speaker", "receiver": return route!
        case "headphones", "wired": return "wired"
        default: return "unknown"
        }
    }
}

/// Lock-protected flag read on the audio thread: capture frames leave the tap only
/// while the session that issued the permit is alive and `ready`.
final class ChatHintFoxCapturePermit: @unchecked Sendable {
    private let lock = NSLock()
    private var valid = true
    var isValid: Bool { lock.lock(); defer { lock.unlock() }; return valid }
    func revoke() { lock.lock(); valid = false; lock.unlock() }
}

/// Bounded (≤ 60 s) playback queue pulled by the real render callback.
/// Records the first non-zero rendered sample after `arm()` on the monotonic clock.
///
/// 031: start jitter buffer. After `flush()` or once the queue ran dry, rendering stays
/// silent (without consuming anything) until `preRollSamples` (80 ms) are queued, or until
/// queued audio has waited `preRollTimeoutSamples` (120 ms of rendered time) so a short
/// reply never hangs. Then everything queued plays back to back.
final class ChatHintFoxPlaybackBuffer: @unchecked Sendable {
    static let defaultPreRollSamples = ChatHintFoxContract.sampleRate * 80 / 1000      // 1920
    static let defaultPreRollTimeoutSamples = ChatHintFoxContract.sampleRate * 120 / 1000 // 2880
    let capacity: Int
    let preRollSamples: Int
    let preRollTimeoutSamples: Int
    private let lock = NSLock()
    private var ring: [Int16]
    private var head = 0
    private var count = 0
    private var armed = false
    private var firstRender: Int64?
    private var lastNonZero: Int64?
    private var level: Float = 0
    private var preRolling = true
    private var preRollWaited = 0

    init(capacitySamples: Int = ChatHintFoxContract.playbackLimitBytes / 2,
         preRollSamples: Int = ChatHintFoxPlaybackBuffer.defaultPreRollSamples,
         preRollTimeoutSamples: Int = ChatHintFoxPlaybackBuffer.defaultPreRollTimeoutSamples) {
        capacity = capacitySamples
        self.preRollSamples = max(0, preRollSamples)
        self.preRollTimeoutSamples = max(0, preRollTimeoutSamples)
        ring = [Int16](repeating: 0, count: capacitySamples)
    }

    /// true while the start jitter buffer is still filling (render outputs silence).
    var isPreRolling: Bool { lock.lock(); defer { lock.unlock() }; return preRolling }

    /// false = overflow; nothing is silently dropped, the caller must stop visibly.
    func enqueue(_ data: Data) -> Bool {
        let samples = ChatHintFoxPCM.samples(data)
        lock.lock(); defer { lock.unlock() }
        guard count + samples.count <= capacity else { return false }
        for value in samples {
            ring[(head + count) % capacity] = value
            count += 1
        }
        return true
    }
    func flush() {
        lock.lock(); head = 0; count = 0; level = 0; preRolling = true; preRollWaited = 0; lock.unlock()
    }
    var queuedSamples: Int { lock.lock(); defer { lock.unlock() }; return count }
    func arm() { lock.lock(); armed = true; firstRender = nil; lock.unlock() }
    func takeFirstRender() -> Int64? {
        lock.lock(); defer { lock.unlock() }
        let value = firstRender
        if value != nil { firstRender = nil }
        return value
    }
    var lastNonZeroRenderMs: Int64? { lock.lock(); defer { lock.unlock() }; return lastNonZero }
    var outputLevel: Double { lock.lock(); defer { lock.unlock() }; return Double(level) }

    /// Render callback body: `frames` samples at 24 kHz starting at `startMono`.
    func render(into out: UnsafeMutablePointer<Float>, frames: Int, startMono: Int64) {
        lock.lock(); defer { lock.unlock() }
        var peak: Float = 0
        var firstNonZero: Int?
        var lastIndex: Int?
        for i in 0..<frames {
            if preRolling {
                if count > 0, count >= preRollSamples || preRollWaited >= preRollTimeoutSamples {
                    preRolling = false; preRollWaited = 0
                } else {
                    // Jitter buffer still filling: silence, nothing consumed.
                    if count > 0 { preRollWaited += 1 }
                    out[i] = 0
                    continue
                }
            }
            if count > 0 {
                let value = ring[head]
                head = (head + 1) % capacity; count -= 1
                // Ran dry: the next reply starts with a fresh jitter buffer.
                if count == 0 { preRolling = true; preRollWaited = 0 }
                let sample = Float(value) / 32767
                out[i] = sample
                if value != 0 {
                    if firstNonZero == nil { firstNonZero = i }
                    lastIndex = i
                    peak = max(peak, abs(sample))
                }
            } else {
                out[i] = 0
            }
        }
        level = peak
        let rate = Int64(ChatHintFoxContract.sampleRate)
        if let firstNonZero {
            let at = startMono + Int64(firstNonZero) * 1000 / rate
            if armed { firstRender = at; armed = false }
        }
        if let lastIndex { lastNonZero = startMono + Int64(lastIndex) * 1000 / rate }
    }
}

/// Independent audio layer for HintFox (no CallKit, no WebRTC, no Agata settings).
@MainActor
protocol ChatHintFoxAudioIO: AnyObject {
    /// One 960-byte PCM16LE 24 kHz frame and the monotonic ms at its end.
    var onFrame: ((Data, Int64) -> Void)? { get set }
    var onFailure: ((String) -> Void)? { get set }
    func start(permit: ChatHintFoxCapturePermit) throws
    func enqueue(_ pcm: Data) -> Bool
    func flush()
    func stop()
    func armFirstRender()
    func takeFirstRender() -> Int64?
    var lastNonZeroRenderMs: Int64? { get }
    var queuedMs: Int { get }
    var outputLevel: Double { get }
    var outputLatencyMs: Double { get }
    var route: String { get }
}

/// AVAudioEngine with voice processing (echo cancellation) on the input, a tap that
/// resamples the actual device rate to 24 kHz, and an AVAudioSourceNode render callback
/// for playback. Nothing is written to disk.
///
/// 012: every start step throws its own code (no anonymous "could not start"), the input
/// node is wired into the graph through a muted mixer so the engine always pulls the
/// microphone, and an `AVAudioEngineConfigurationChange` (posted on real iPhones when
/// voice processing / the speaker route settles right after start) re-wires and restarts
/// the engine instead of killing the session before the first frame.
@MainActor
final class ChatHintFoxAudioEngine: ChatHintFoxAudioIO {
    var onFrame: ((Data, Int64) -> Void)?
    var onFailure: ((String) -> Void)?
    private var engine: AVAudioEngine?
    private var source: AVAudioSourceNode?
    private var sink: AVAudioMixerNode?
    private let buffer = ChatHintFoxPlaybackBuffer()
    private var permit: ChatHintFoxCapturePermit?
    private var previous: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    private var observers: [NSObjectProtocol] = []
    private var activated = false
    private var restarts = 0
    private var deliveredFrames = 0
    private let log: ChatHintFoxStageLog
    /// Configuration changes tolerated per session before it stops visibly.
    static let maxRestarts = 5

    init(log: ChatHintFoxStageLog = .shared) { self.log = log }

    /// Current system microphone permission (no prompt).
    static var recordPermissionGranted: Bool {
        if #available(iOS 17.0, *) { return AVAudioApplication.shared.recordPermission == .granted }
        return AVAudioSession.sharedInstance().recordPermission == .granted
    }

    func start(permit: ChatHintFoxCapturePermit) throws {
        guard permit.isValid, engine == nil else { throw ChatHintFoxError.audio("AUDIO_START_REFUSED") }
        guard !CallManager.shared.hasPhoneAudioSession else { throw ChatHintFoxError.audio("AUDIO_PHONE_BUSY") }
        guard Self.recordPermissionGranted else {
            log.record("audio.permission", "granted=false")
            throw ChatHintFoxError.audio("MICROPHONE_DENIED")
        }
        self.permit = permit
        let session = AVAudioSession.sharedInstance()
        previous = (session.category, session.mode, session.categoryOptions)
        do {
            var options: AVAudioSession.CategoryOptions = [.defaultToSpeaker]
            if #available(iOS 26.0, *) { options.insert(.allowBluetoothHFP) } else { options.insert(.allowBluetooth) }
            do { try session.setCategory(.playAndRecord, mode: .voiceChat, options: options) }
            catch { throw ChatHintFoxError.audio("AUDIO_SESSION_CATEGORY") }
            do { try session.setActive(true) } catch { throw ChatHintFoxError.audio("AUDIO_SESSION_ACTIVATE") }
            activated = true
            guard session.isInputAvailable else { throw ChatHintFoxError.audio("AUDIO_NO_INPUT") }
            log.record("audio.session.active", "route=\(route) rate=\(Int(session.sampleRate))")
            let audio = AVAudioEngine()
            // Fail closed: no echo protection, no voice.
            do { try audio.inputNode.setVoiceProcessingEnabled(true) }
            catch { throw ChatHintFoxError.audio("AUDIO_VOICE_PROCESSING") }
            let output = AVAudioFormat(standardFormatWithSampleRate: Double(ChatHintFoxContract.sampleRate), channels: 1)!
            let node = Self.sourceNode(buffer: buffer, format: output)
            audio.attach(node)
            audio.connect(node, to: audio.mainMixerNode, format: output)
            // Muted pull-through: the input node is part of the rendered graph, never audible.
            let sink = AVAudioMixerNode()
            audio.attach(sink)
            audio.connect(sink, to: audio.mainMixerNode, format: output)
            sink.outputVolume = 0
            engine = audio; source = node; self.sink = sink
            try wireInput(audio, permit: permit)
            observers.append(NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange,
                object: audio, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.configurationChanged() }
            })
            observers.append(NotificationCenter.default.addObserver(
                forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    self?.log.record("audio.media_reset")
                    self?.onFailure?("AUDIO_MEDIA_RESET")
                }
            })
            audio.prepare()
            do { try audio.start() } catch { throw ChatHintFoxError.audio("AUDIO_ENGINE_START") }
            log.record("audio.engine.started", "running=\(audio.isRunning)")
        } catch {
            let code = (error as? ChatHintFoxError)?.code ?? "AUDIO_START_FAILED"
            log.record("audio.start.failed", code)
            stop()
            throw (error as? ChatHintFoxError) ?? ChatHintFoxError.audio("AUDIO_START_FAILED")
        }
    }

    /// (Re)reads the real input format, connects the input into the muted sink and
    /// installs a fresh tap + resampler for that rate.
    private func wireInput(_ audio: AVAudioEngine, permit: ChatHintFoxCapturePermit) throws {
        let input = audio.inputNode.outputFormat(forBus: 0)
        guard input.sampleRate.isFinite, input.sampleRate > 0, input.channelCount > 0 else {
            throw ChatHintFoxError.audio("AUDIO_INPUT_INVALID")
        }
        // Mono/stereo only: the mixer never sees an exotic multi-channel VP layout.
        if let sink, input.channelCount <= 2 { audio.connect(audio.inputNode, to: sink, format: input) }
        let deliver: @Sendable ([Data], Int64) -> Void = { [weak self] frames, endMs in
            DispatchQueue.main.async {
                guard permit.isValid else { return }
                MainActor.assumeIsolated {
                    guard let self else { return }
                    if self.deliveredFrames == 0 { self.log.record("audio.first_frame", "frames=\(frames.count)") }
                    self.deliveredFrames += frames.count
                    for (index, frame) in frames.enumerated() {
                        self.onFrame?(frame, endMs - Int64(frames.count - 1 - index) * 20)
                    }
                }
            }
        }
        Self.installTap(on: audio.inputNode, format: input, permit: permit, deliver: deliver)
        log.record("audio.tap.installed", "rate=\(Int(input.sampleRate)) ch=\(input.channelCount)")
    }

    /// Re-wire and restart after a system configuration change; stop visibly only when
    /// that keeps failing.
    private func configurationChanged() {
        guard let engine, let permit, permit.isValid else { return }
        restarts += 1
        log.record("audio.config_change", "n=\(restarts) running=\(engine.isRunning) route=\(route)")
        guard restarts <= Self.maxRestarts else { onFailure?("AUDIO_ROUTE_CHANGED"); return }
        guard !CallManager.shared.hasPhoneAudioSession else { onFailure?("AUDIO_PHONE_BUSY"); return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        engine.disconnectNodeOutput(engine.inputNode)
        do {
            try wireInput(engine, permit: permit)
            engine.prepare()
            try engine.start()
            log.record("audio.engine.restarted", "n=\(restarts)")
        } catch {
            log.record("audio.restart.failed", (error as? ChatHintFoxError)?.code ?? "AUDIO_ENGINE_RESTART")
            onFailure?("AUDIO_ENGINE_RESTART")
        }
    }

    /// Built outside the main actor: the block runs on the real-time render thread.
    nonisolated private static func sourceNode(buffer: ChatHintFoxPlaybackBuffer, format: AVAudioFormat) -> AVAudioSourceNode {
        AVAudioSourceNode(format: format) { _, timestamp, frames, list in
            let buffers = UnsafeMutableAudioBufferListPointer(list)
            guard let first = buffers.first, let data = first.mData else { return noErr }
            let start: Int64 = timestamp.pointee.mFlags.contains(.hostTimeValid)
                ? Int64(AVAudioTime.seconds(forHostTime: timestamp.pointee.mHostTime) * 1000)
                : ChatVoiceMonoClock.nowMs()
            buffer.render(into: data.assumingMemoryBound(to: Float.self), frames: Int(frames), startMono: start)
            for extra in buffers.dropFirst() {
                if let target = extra.mData { memcpy(target, data, Int(min(extra.mDataByteSize, first.mDataByteSize))) }
            }
            return noErr
        }
    }

    nonisolated private static func installTap(on node: AVAudioInputNode, format: AVAudioFormat,
                                               permit: ChatHintFoxCapturePermit,
                                               deliver: @escaping @Sendable ([Data], Int64) -> Void) {
        let capture = CaptureState(rate: format.sampleRate)
        let rate = format.sampleRate
        node.installTap(onBus: 0, bufferSize: 960, format: format) { pcm, when in
            guard permit.isValid, let channel = pcm.floatChannelData?[0] else { return }
            let count = Int(pcm.frameLength)
            let startMs = when.isHostTimeValid ? Int64(AVAudioTime.seconds(forHostTime: when.hostTime) * 1000)
                : ChatVoiceMonoClock.nowMs()
            let frames = capture.process(Array(UnsafeBufferPointer(start: channel, count: count)))
            guard !frames.isEmpty else { return }
            deliver(frames, startMs + Int64(Double(count) / rate * 1000))
        }
    }

    /// Single-threaded tap state (the tap callback is serial).
    private final class CaptureState: @unchecked Sendable {
        var resampler: ChatHintFoxResampler
        var framer = ChatHintFoxFramer()
        init(rate: Double) { resampler = ChatHintFoxResampler(inputRate: rate) }
        func process(_ samples: [Float]) -> [Data] { framer.append(resampler.process(samples)) }
    }

    func enqueue(_ pcm: Data) -> Bool { engine != nil && buffer.enqueue(pcm) }
    func flush() { buffer.flush() }
    func armFirstRender() { buffer.arm() }
    func takeFirstRender() -> Int64? { buffer.takeFirstRender() }
    var lastNonZeroRenderMs: Int64? { buffer.lastNonZeroRenderMs }
    var queuedMs: Int { buffer.queuedSamples * 1000 / ChatHintFoxContract.sampleRate }
    var outputLevel: Double { buffer.outputLevel }
    var outputLatencyMs: Double { AVAudioSession.sharedInstance().outputLatency * 1000 }
    var route: String {
        switch AVAudioSession.sharedInstance().currentRoute.outputs.first?.portType {
        case .builtInSpeaker?: return "speaker"
        case .builtInReceiver?: return "receiver"
        case .headphones?, .usbAudio?, .lineOut?: return "headphones"
        case .bluetoothA2DP?, .bluetoothHFP?, .bluetoothLE?: return "bluetooth"
        default: return "unknown"
        }
    }

    /// Local stop first: microphone and speaker end here, before any network cleanup.
    func stop() {
        permit?.revoke(); permit = nil
        onFrame = nil
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        buffer.flush()
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            if let source { engine.detach(source) }
            if let sink { engine.detach(sink) }
        }
        engine = nil; source = nil; sink = nil
        let session = AVAudioSession.sharedInstance()
        // A phone call owns the session: never deactivate or reconfigure under CallKit.
        if activated, !CallManager.shared.hasPhoneAudioSession {
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            if let previous { try? session.setCategory(previous.0, mode: previous.1, options: previous.2) }
        }
        activated = false; previous = nil
    }
}
