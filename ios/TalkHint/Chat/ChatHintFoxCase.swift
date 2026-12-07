import Foundation

/// 024: `assistant.case.updated` — a background assistant case changed. Only a signal to
/// re-read the open conversation through the normal authenticated history API; it is not a
/// card, not a permission and never a voice line. The conversation comes from the running
/// socket's own context, never from the payload (no userId / conversationId is read).
struct ChatHintFoxCaseUpdate: Equatable {
    let caseId: String
    let messageId: String
    let state: String
    let generation: Int
    /// Lowercased id of the conversation of the session whose socket delivered the frame.
    let conversationId: String
}

extension ChatHintFoxFrameCheck {
    static let caseStates: Set<String> = ["ready", "needs_input", "failed", "cancelled"]

    /// Name of the first failing rule of an `assistant.case.updated` frame, or nil.
    static func caseUpdated(_ object: [String: Any]) -> String? {
        guard ChatHintFoxContract.isUUID(object["caseId"] as? String) else { return "case.caseId" }
        guard ChatHintFoxContract.isUUID(object["messageId"] as? String) else { return "case.messageId" }
        guard let state = object["state"] as? String, caseStates.contains(state) else { return "case.state" }
        // A real JSON integer ≥ 1 — not a string, a bool or a fraction.
        guard let generation = ChatHintFoxStrict.int(object["generation"]), generation >= 1 else {
            return "case.generation"
        }
        return nil
    }

    /// The validated update bound to the socket's conversation; nil when the frame or the
    /// session context is invalid.
    static func caseUpdate(_ object: [String: Any], conversationId: String) -> ChatHintFoxCaseUpdate? {
        guard caseUpdated(object) == nil, ChatHintFoxContract.isUUID(conversationId),
              let caseId = object["caseId"] as? String, let messageId = object["messageId"] as? String,
              let state = object["state"] as? String,
              let generation = ChatHintFoxStrict.int(object["generation"]) else { return nil }
        return ChatHintFoxCaseUpdate(caseId: caseId.lowercased(), messageId: messageId.lowercased(),
                                     state: state, generation: generation,
                                     conversationId: conversationId.lowercased())
    }
}

/// 024: (caseId, generation) bookkeeping of the open conversation. A repeated generation is
/// a duplicate, an older one is stale; a failed refresh may be retried with the same
/// generation. Only the latest started refresh may change the screen.
struct ChatHintFoxCaseTracker {
    enum Decision: Equatable {
        case refresh(Int)
        case duplicate
        case stale
    }

    private var done: [String: Int] = [:]
    private var pending: [String: Int] = [:]
    private var latestToken = 0

    mutating func accept(_ update: ChatHintFoxCaseUpdate) -> Decision {
        let top = max(done[update.caseId] ?? 0, pending[update.caseId] ?? 0)
        if update.generation < top { return .stale }
        if update.generation == top { return .duplicate }
        pending[update.caseId] = update.generation
        latestToken += 1
        return .refresh(latestToken)
    }

    func isLatest(_ token: Int) -> Bool { token == latestToken }

    mutating func finished(_ update: ChatHintFoxCaseUpdate, success: Bool) {
        if pending[update.caseId] == update.generation { pending[update.caseId] = nil }
        if success { done[update.caseId] = max(done[update.caseId] ?? 0, update.generation) }
    }

    /// Another conversation was opened: nothing of the previous one is remembered.
    mutating func reset() {
        done = [:]; pending = [:]; latestToken += 1
    }
}
