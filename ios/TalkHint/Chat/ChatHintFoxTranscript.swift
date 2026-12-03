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

    /// Note under a HintFox voice line, only for exceptional states (not saved / interrupted).
    /// Ordinary live and saved voice lines carry just the small waveform icon.
    static func noteKey(for message: ChatMessage) -> String? {
        guard isHintFoxVoice(message) else { return nil }
        if message.status == "voice_unsaved" { return "noteUnsaved" }
        if message.status == "voice_partial" { return nil }
        return message.voiceSource?.playback == "interrupted" ? "noteInterrupted" : nil
    }

    static func isHintFoxVoice(_ message: ChatMessage) -> Bool { message.voiceSource?.persona == "hintfox" }

    /// A bubble shown in the chat; `parts` > 1 when consecutive voice segments were joined.
    struct Bubble: Equatable {
        var message: ChatMessage
        var parts: Int
    }

    /// Consecutive HintFox voice segments of the same role (nothing from the other side
    /// in between) are shown as one bubble. Text messages are never joined.
    static func bubbles(_ messages: [ChatMessage]) -> [Bubble] {
        var result: [Bubble] = []
        for message in messages {
            if isHintFoxVoice(message), let last = result.last, isHintFoxVoice(last.message),
               last.message.role == message.role, last.message.conversationId == message.conversationId {
                var merged = last.message
                let parts = [merged.text, message.text]
                    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
                merged.text = parts.joined(separator: " ")
                if merged.status == "voice_unsaved" || message.status == "voice_unsaved" {
                    merged.status = "voice_unsaved"
                } else if merged.status == "voice_partial" || message.status == "voice_partial" {
                    merged.status = "voice_partial"
                }
                if message.voiceSource?.playback == "interrupted", let source = merged.voiceSource {
                    merged.voiceSource = ChatMessage.VoiceSource(persona: source.persona, sessionId: source.sessionId,
                        segmentId: source.segmentId, completeness: source.completeness, playback: "interrupted")
                }
                result[result.count - 1] = Bubble(message: merged, parts: last.parts + 1)
            } else {
                result.append(Bubble(message: message, parts: 1))
            }
        }
        return result
    }
}
