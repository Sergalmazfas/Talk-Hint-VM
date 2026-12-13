import AVFoundation

/// 038: «Шепнуть Кате» press-and-hold clip. The microphone is opened ONLY while
/// the owner holds the button; the clip (AAC/M4A, ≤ 15 s) goes to the server's
/// STT and is never mixed into the phone call.
protocol SecretaryWhisperRecording: AnyObject {
    /// Starts a new clip. The audio session must already allow recording.
    func start() -> Bool
    /// Stops and returns the encoded clip (nil when too short/failed).
    func finish() -> Data?
    func cancel()
}

final class SecretaryWhisperRecorder: NSObject, SecretaryWhisperRecording {
    static let maxDuration: TimeInterval = 15
    static let mimeType = "audio/m4a"
    /// Shorter clips are almost always an accidental tap.
    static let minimumDuration: TimeInterval = 0.4
    /// 15 s of 32 kbps AAC is ~60 KB; anything far larger is not a whisper clip.
    static let maximumBytes = 1_000_000

    private var recorder: AVAudioRecorder?
    private var fileURL: URL?

    func start() -> Bool {
        cancel()
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("secretary-whisper-\(UUID().uuidString).m4a")
        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: 16_000,
            AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 32_000,
            AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
        ]
        do {
            let recorder = try AVAudioRecorder(url: url, settings: settings)
            guard recorder.prepareToRecord(), recorder.record(forDuration: Self.maxDuration) else {
                try? FileManager.default.removeItem(at: url)
                return false
            }
            self.recorder = recorder
            fileURL = url
            return true
        } catch {
            let failure = error as NSError
            NSLog("[SecretaryWhisper] recorder failed (%@)", SecretaryAudioPlayer.safeErrorCode(failure))
            try? FileManager.default.removeItem(at: url)
            return false
        }
    }

    func finish() -> Data? {
        guard let recorder, let fileURL else { return nil }
        let duration = recorder.currentTime
        recorder.stop()
        self.recorder = nil
        self.fileURL = nil
        defer { try? FileManager.default.removeItem(at: fileURL) }
        // currentTime is 0 after an auto-stop at maxDuration; keep that clip.
        guard duration == 0 || duration >= Self.minimumDuration,
              let data = try? Data(contentsOf: fileURL),
              !data.isEmpty, data.count <= Self.maximumBytes else { return nil }
        return data
    }

    func cancel() {
        recorder?.stop()
        recorder = nil
        if let fileURL { try? FileManager.default.removeItem(at: fileURL) }
        fileURL = nil
    }
}
