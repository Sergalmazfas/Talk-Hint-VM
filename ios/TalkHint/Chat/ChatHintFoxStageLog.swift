import Foundation
import os

/// 012: local technical log of HintFox stages (permission → prepare → WS → ready →
/// audio session → engine → first tap buffer → first audio.append → stop/fail code).
/// Stage names, codes and numbers only: never audio, captions, tokens, headers or URLs.
/// Kept in memory (bounded) and mirrored to the unified system log (Console.app,
/// subsystem `app.talkhint`, category `HintFoxStages`) for diagnosing a real iPhone.
final class ChatHintFoxStageLog: @unchecked Sendable {
    struct Entry: Equatable {
        let atMs: Int64
        let stage: String
        let detail: String
    }

    static let shared = ChatHintFoxStageLog()

    private let lock = NSLock()
    private var items: [Entry] = []
    private let capacity: Int
    private let clock: () -> Int64
    private let mirror: Bool
    private static let logger = Logger(subsystem: "app.talkhint", category: "HintFoxStages")
    /// Only these characters survive: a detail can never carry base64 audio or a ticket.
    private static let allowed = CharacterSet(charactersIn:
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.=:-, ")

    init(capacity: Int = 300, clock: @escaping () -> Int64 = ChatVoiceMonoClock.nowMs, mirror: Bool = true) {
        self.capacity = capacity; self.clock = clock; self.mirror = mirror
    }

    static func sanitize(_ value: String) -> String {
        let filtered = String(String.UnicodeScalarView(value.unicodeScalars.filter { allowed.contains($0) }))
        return String(filtered.prefix(120))
    }

    func record(_ stage: String, _ detail: String = "") {
        let entry = Entry(atMs: clock(), stage: Self.sanitize(stage), detail: Self.sanitize(detail))
        lock.lock()
        items.append(entry)
        if items.count > capacity { items.removeFirst(items.count - capacity) }
        lock.unlock()
        if mirror {
            Self.logger.info("\(entry.stage, privacy: .public) \(entry.detail, privacy: .public)")
        }
    }

    var entries: [Entry] { lock.lock(); defer { lock.unlock() }; return items }
    var stages: [String] { entries.map(\.stage) }
    func clear() { lock.lock(); items = []; lock.unlock() }

    /// Plain text for a support report: one `+ms stage detail` line per entry.
    var report: String {
        let list = entries
        guard let first = list.first?.atMs else { return "" }
        return list.map { "+\($0.atMs - first)ms \($0.stage)\($0.detail.isEmpty ? "" : " " + $0.detail)" }
            .joined(separator: "\n")
    }
}
