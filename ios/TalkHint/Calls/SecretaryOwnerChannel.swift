import Foundation

/// 038: owner ↔ Katya events from the read-only `/secretary-feed`.
/// All texts arrive already masked by the server (`***4567`); the app never
/// echoes the owner's raw input, only the server's `maskedText`.
enum SecretaryOwnerEvent: Equatable {
    enum Outcome: String { case answered, skipped, timeout }
    enum DeliveryStatus: String { case queued, spoken }

    case question(id: String, text: String, context: String?, expiresAt: Date?)
    case resolved(questionID: String, outcome: Outcome, maskedText: String?)
    case whisperAck(id: String, maskedText: String, status: DeliveryStatus)

    static func decode(_ message: [String: Any]) -> SecretaryOwnerEvent? {
        func text(_ key: String) -> String? {
            guard let value = (message[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !value.isEmpty else { return nil }
            return value
        }
        switch message["type"] as? String {
        case "owner_question":
            guard let id = text("questionId"), let question = text("questionRu") else { return nil }
            let expires = (message["expiresAt"] as? NSNumber)
                .map { Date(timeIntervalSince1970: $0.doubleValue / 1000) }
            return .question(id: id, text: question, context: text("contextRu"), expiresAt: expires)
        case "owner_question_resolved":
            guard let id = text("questionId"),
                  let outcome = text("outcome").flatMap(Outcome.init(rawValue:)) else { return nil }
            return .resolved(questionID: id, outcome: outcome, maskedText: text("maskedText"))
        case "whisper_ack":
            guard let id = text("whisperId"), let masked = text("maskedText") else { return nil }
            let status = text("status").flatMap(DeliveryStatus.init(rawValue:)) ?? .queued
            return .whisperAck(id: id, maskedText: masked, status: status)
        default:
            return nil
        }
    }
}

/// State of the single «Вы и Катя» panel: masked whispers, Katya's open question
/// with its 30 s countdown, and how each question was closed.
struct SecretaryOwnerChannel: Equatable {
    static let answerWindow: TimeInterval = 30
    /// Without a server `owner_question_resolved`, a stale question disappears
    /// locally a little after its deadline (the server already timed it out).
    static let staleGrace: TimeInterval = 5
    static let maxEntries = 6

    enum Speaker: Equatable { case owner, katya, note }

    struct Entry: Equatable {
        let id: String
        let speaker: Speaker
        var text: String
        var queued: Bool
    }

    struct Question: Equatable {
        let id: String
        let text: String
        let context: String?
        let deadline: Date
    }

    private(set) var entries: [Entry] = []
    private(set) var question: Question?
    private var resolvedQuestionIDs: Set<String> = []

    var isEmpty: Bool { entries.isEmpty && question == nil }

    /// Applies a feed event; returns whether the visible state changed.
    @discardableResult
    mutating func apply(_ event: SecretaryOwnerEvent, now: Date = Date()) -> Bool {
        let before = self
        switch event {
        case let .question(id, text, context, expiresAt):
            guard !resolvedQuestionIDs.contains(id) else { return false }
            if let current = question, current.id != id { archive(current) }
            // The timer is 30 s. A server deadline inside that window is honoured;
            // anything else (clock skew) falls back to a local 30 s window.
            var window = Self.answerWindow
            if let expiresAt {
                let remaining = expiresAt.timeIntervalSince(now)
                if remaining > 0 && remaining <= Self.answerWindow { window = remaining }
            }
            if question?.id != id {
                question = Question(id: id, text: text, context: context,
                                    deadline: now.addingTimeInterval(window))
            }
        case let .resolved(questionID, outcome, maskedText):
            resolve(questionID: questionID, outcome: outcome, maskedText: maskedText)
        case let .whisperAck(id, maskedText, status):
            recordWhisper(id: id, maskedText: maskedText, queued: status == .queued)
        }
        return before != self
    }

    /// HTTP 200 for `/whisper` (the feed may also send `whisper_ack`; same id, one entry).
    mutating func recordWhisper(id: String, maskedText: String, queued: Bool) {
        let key = "whisper:\(id)"
        if let index = entries.firstIndex(where: { $0.id == key }) {
            entries[index].text = maskedText
            entries[index].queued = entries[index].queued && queued
        } else {
            append(Entry(id: key, speaker: .owner, text: maskedText, queued: queued))
        }
    }

    /// HTTP 200 for `/owner-reply` or the feed `owner_question_resolved`.
    mutating func resolve(questionID: String, outcome: SecretaryOwnerEvent.Outcome, maskedText: String?) {
        if let current = question, current.id == questionID {
            archive(current)
            question = nil
        }
        let key = "reply:\(questionID)"
        let entry: Entry
        switch outcome {
        case .answered:
            guard let maskedText, !maskedText.isEmpty else {
                resolvedQuestionIDs.insert(questionID)
                return
            }
            entry = Entry(id: key, speaker: .owner, text: maskedText, queued: false)
        case .skipped:
            entry = Entry(id: key, speaker: .note,
                          text: NSLocalizedString("secretary.live.owner.skipped", comment: ""), queued: false)
        case .timeout:
            entry = Entry(id: key, speaker: .note,
                          text: NSLocalizedString("secretary.live.owner.timeout", comment: ""), queued: false)
        }
        resolvedQuestionIDs.insert(questionID)
        if let index = entries.firstIndex(where: { $0.id == key }) {
            entries[index] = entry
        } else {
            append(entry)
        }
    }

    /// Whole seconds left to answer (never negative), or nil without a question.
    func secondsRemaining(now: Date = Date()) -> Int? {
        guard let question else { return nil }
        return max(0, Int(question.deadline.timeIntervalSince(now).rounded(.up)))
    }

    /// Drops a question the server never closed; returns whether it changed.
    @discardableResult
    mutating func expireIfStale(now: Date = Date()) -> Bool {
        guard let current = question,
              now.timeIntervalSince(current.deadline) > Self.staleGrace else { return false }
        resolve(questionID: current.id, outcome: .timeout, maskedText: nil)
        return true
    }

    private mutating func archive(_ question: Question) {
        let key = "question:\(question.id)"
        guard !entries.contains(where: { $0.id == key }) else { return }
        append(Entry(id: key, speaker: .katya, text: question.text, queued: false))
    }

    private mutating func append(_ entry: Entry) {
        entries.append(entry)
        if entries.count > Self.maxEntries { entries.removeFirst(entries.count - Self.maxEntries) }
    }
}
