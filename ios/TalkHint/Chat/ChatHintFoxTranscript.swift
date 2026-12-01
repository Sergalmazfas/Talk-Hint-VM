import Foundation

/// Live HintFox captions over the open chat. `transcript.partial` REPLACES its segment's
/// text; `message.saved` turns it into the standard history message (same id/sequence,
/// no duplicate). Nothing here sends a chat message or asks for a reply.
struct ChatHintFoxTranscript: Equatable {
    struct Line: Equatable {
        let segmentId: String
        var role: String
        var text: String
        var unsaved = false
    }
    private(set) var lines: [Line] = []
    private var savedSegments: Set<String> = []

    /// Returns true if something visible changed.
    @discardableResult
    mutating func partial(segmentId: String, role: String, text: String) -> Bool {
        let id = segmentId.lowercased()
        guard !savedSegments.contains(id) else { return false }
        if let index = lines.firstIndex(where: { $0.segmentId == id }) {
            guard lines[index].text != text || lines[index].role != role else { return false }
            lines[index].text = text; lines[index].role = role
        } else {
            lines.append(Line(segmentId: id, role: role, text: text))
        }
        return true
    }

    /// The saved line as a standard chat message; its live caption disappears.
    mutating func saved(_ line: ChatHintFoxSavedLine, conversationId: String, sessionId: String?) -> ChatMessage {
        savedSegments.insert(line.segmentId)
        lines.removeAll { $0.segmentId == line.segmentId }
        var message = ChatMessage(id: line.messageId, conversationId: conversationId, sequence: line.sequence,
            role: line.role, text: line.text, status: "complete", clientRequestId: nil, attachmentIds: [],
            createdAt: ISO8601DateFormatter().string(from: Date()), errorCode: nil)
        message.voiceSource = ChatMessage.VoiceSource(persona: "hintfox", sessionId: sessionId,
            segmentId: line.segmentId, completeness: line.completeness, playback: line.playback)
        return message
    }

    /// After a normal history GET: server rows (with voiceSource) replace local captions.
    mutating func reconcile(with messages: [ChatMessage]) {
        let known = Set(messages.compactMap { $0.voiceSource?.segmentId?.lowercased() })
        savedSegments.formUnion(known)
        lines.removeAll { known.contains($0.segmentId) }
    }

    /// Storage failed or the session ended before saving: never claim "saved".
    mutating func markUnsaved() {
        for index in lines.indices { lines[index].unsaved = true }
    }

    mutating func clear() { lines = []; savedSegments = [] }

    static let livePrefix = "hintfox-live-"

    func liveMessages(conversationId: String, after sequence: Int) -> [ChatMessage] {
        lines.enumerated().compactMap { index, line in
            guard !line.text.isEmpty else { return nil }
            var message = ChatMessage(id: Self.livePrefix + line.segmentId, conversationId: conversationId,
                sequence: sequence + index + 1, role: line.role, text: line.text,
                status: line.unsaved ? "voice_unsaved" : "voice_partial", clientRequestId: nil,
                attachmentIds: [], createdAt: "", errorCode: nil)
            message.voiceSource = ChatMessage.VoiceSource(persona: "hintfox", sessionId: nil,
                segmentId: line.segmentId, completeness: "uncertain", playback: "unverified")
            return message
        }
    }

    /// Caption under a HintFox voice line. Text is a model caption, not proof of heard audio.
    static func noteKey(for message: ChatMessage) -> String? {
        guard message.voiceSource?.persona == "hintfox" else { return nil }
        switch message.status {
        case "voice_partial": return "notePartial"
        case "voice_unsaved": return "noteUnsaved"
        default: return message.voiceSource?.playback == "interrupted" ? "noteInterrupted" : "noteSaved"
        }
    }
}
