import Foundation

struct ChatCapabilities: Decodable {
    let voiceRevision: Int?
    struct AI: Decodable { let available: Bool; let model: String? }
    struct Attachments: Decodable { let available: Bool; let mimeTypes: [String]; let maxBytes: Int }
    struct Voice: Decodable { let available: Bool }
    struct VoiceMode: Decodable {
        struct Speech: Decodable { let available: Bool; let model: String?; let reason: String? }
        let available: Bool
        let speech: Speech
    }
    let ai: AI
    let attachments: Attachments
    let voice: Voice
    let voiceMode: VoiceMode?
    struct ReadAloud: Decodable {
        let available: Bool
        let reason: String?
    }
    struct Tables: Decodable {
        struct Limits: Decodable { let bytes: Int; let sheets: Int; let columns: Int; let rows: Int }
        let available: Bool
        let limits: Limits
    }
    var readAloud: ReadAloud? = nil
    var tables: Tables? = nil
    struct AnswerRetry: Decodable { let revision: Int; let responseOnly: Bool }
    var answerRetry: AnswerRetry? = nil
    /// Server-announced HintFox (GPT Live) chat voice. Absent on current servers:
    /// until it is `available`, the HintFox orb stays inactive (no network, no microphone).
    /// 008: a voice session also needs the exact v1 contract fields (see `supportsV1`).
    struct HintFoxVoice: Decodable {
        let available: Bool
        var reason: String? = nil
        var contractVersion: Int? = nil
        var transport: String? = nil
        var model: String? = nil
        var voice: String? = nil
        var maxSeconds: Int? = nil
        var idleTimeoutSeconds: Int? = nil
        var environment: String? = nil
        var budgetScope: String? = nil
        var clientRevisionRequired: Int? = nil
        /// 009: server-issued owner pilot flag; a real JSON bool only.
        var ownerPilot: Bool? = nil
        /// Present but not a bool (e.g. "true" or 1): never a permission.
        var ownerPilotMalformed = false
        /// 014: `false` = the explicit tap starts the voice directly (no spend dialog).
        var consentRequired: Bool? = nil
        /// 014: "monthly-postpaid-v1" — shared Agata+HintFox monthly admission on the server.
        var budgetPolicy: String? = nil
        init(available: Bool) { self.available = available }
        init(from decoder: Decoder) throws {
            if let flag = try? decoder.singleValueContainer().decode(Bool.self) {
                available = flag
                return
            }
            let c = try decoder.container(keyedBy: Keys.self)
            available = try c.decode(Bool.self, forKey: .available)
            // Optional, type-tolerant: a malformed field only makes the contract unsupported.
            reason = try? c.decodeIfPresent(String.self, forKey: .reason)
            contractVersion = try? c.decodeIfPresent(Int.self, forKey: .contractVersion)
            transport = try? c.decodeIfPresent(String.self, forKey: .transport)
            model = try? c.decodeIfPresent(String.self, forKey: .model)
            voice = try? c.decodeIfPresent(String.self, forKey: .voice)
            maxSeconds = try? c.decodeIfPresent(Int.self, forKey: .maxSeconds)
            idleTimeoutSeconds = try? c.decodeIfPresent(Int.self, forKey: .idleTimeoutSeconds)
            environment = try? c.decodeIfPresent(String.self, forKey: .environment)
            budgetScope = try? c.decodeIfPresent(String.self, forKey: .budgetScope)
            clientRevisionRequired = try? c.decodeIfPresent(Int.self, forKey: .clientRevisionRequired)
            consentRequired = try? c.decodeIfPresent(Bool.self, forKey: .consentRequired)
            budgetPolicy = try? c.decodeIfPresent(String.self, forKey: .budgetPolicy)
            if c.contains(.ownerPilot), !((try? c.decodeNil(forKey: .ownerPilot)) ?? false) {
                ownerPilot = try? c.decode(Bool.self, forKey: .ownerPilot)
                ownerPilotMalformed = ownerPilot == nil
            }
        }
        private enum Keys: String, CodingKey {
            case available, reason, contractVersion, transport, model, voice, maxSeconds,
                 idleTimeoutSeconds, environment, budgetScope, clientRevisionRequired, ownerPilot,
                 consentRequired, budgetPolicy
        }
    }
    var hintFoxVoice: HintFoxVoice? = nil
}

struct ChatConversation: Codable, Identifiable, Equatable {
    let id: String
    var title: String
    let createdAt: String
    var updatedAt: String
}

struct CallPlanExpectedQuestion: Codable, Equatable {
    let q: String
    let answer: String?

    private enum CodingKeys: String, CodingKey { case q, answer }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        q = try container.decode(String.self, forKey: .q)
        answer = try container.decodeIfPresent(String.self, forKey: .answer)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(q, forKey: .q)
        try container.encode(answer, forKey: .answer)
    }
}

struct ChatCallPlan: Codable, Equatable {
    let goal: String
    let ownerFacts: [String]
    let sayAsk: [String]
    let expectedQuestions: [CallPlanExpectedQuestion]
    let unknowns: [String]
    let disclosurePolicy: DisclosurePolicy
    let language: String
    let executor: String
    let targetPhone: String?
    let voicemail: String?

    struct DisclosurePolicy: Codable, Equatable {
        let allowed: [String]
        let forbidden: [String]
    }
}

struct ChatMessageAction: Codable, Equatable {
    struct Warning: Codable, Equatable {
        let field: String
        let labels: [String: String]
        let reason: String
    }
    var warnings: [Warning]? = nil
    struct VoiceReadback: Codable, Equatable { let offset: Int; let length: Int }
    var voiceReadback: VoiceReadback? = nil
    struct Result: Codable, Equatable {
        let id: String?
        let status: String?
        let expiresAt: String?
        var taskId: String? = nil

        init(id: String? = nil, status: String? = nil, expiresAt: String? = nil) {
            self.id = id
            self.status = status
            self.expiresAt = expiresAt
        }
    }

    let plan: ChatCallPlan
    let planHash: String
    var status: String
    var result: Result?

    init(plan: ChatCallPlan, planHash: String, status: String, result: Result? = nil) {
        self.plan = plan
        self.planHash = planHash
        self.status = status
        self.result = result
    }
}

struct ChatMessage: Codable, Identifiable, Equatable {
    struct Event: Codable, Equatable {
        let kind: String
        let sourcePath: String
        let taskId: String
    }
    let id: String
    let conversationId: String
    let sequence: Int
    let role: String
    var text: String
    var status: String
    let clientRequestId: String?
    let attachmentIds: [String]
    let createdAt: String
    let errorCode: String?
    var action: ChatMessageAction?
    var memoryAction: ChatMemoryAction? = nil
    var event: Event? = nil
    var presentation: ChatMessagePresentation? = nil
    /// Server-saved HintFox voice line (008). Uncertain caption, not proof of heard audio.
    struct VoiceSource: Codable, Equatable {
        let persona: String?
        let sessionId: String?
        let segmentId: String?
        let completeness: String?
        let playback: String?
    }
    var voiceSource: VoiceSource? = nil
    /// 030: full file metadata (with `downloadUrl`) from the server; old servers send only `attachmentIds`.
    var attachments: [ChatAttachment]? = nil

    init(id: String, conversationId: String, sequence: Int, role: String, text: String, status: String,
         clientRequestId: String?, attachmentIds: [String], createdAt: String, errorCode: String?,
         action: ChatMessageAction? = nil, memoryAction: ChatMemoryAction? = nil,
         attachments: [ChatAttachment]? = nil) {
        self.id = id
        self.conversationId = conversationId
        self.sequence = sequence
        self.role = role
        self.text = text
        self.status = status
        self.clientRequestId = clientRequestId
        self.attachmentIds = attachmentIds
        self.createdAt = createdAt
        self.errorCode = errorCode
        self.action = action
        self.memoryAction = memoryAction
        self.attachments = attachments
    }

    /// Files shown as cards: the server list first, then any legacy id it did not describe.
    var displayedAttachmentIds: [String] {
        var ids = (attachments ?? []).map(\.id)
        for id in attachmentIds where !ids.contains(id) { ids.append(id) }
        return ids
    }
}

struct ChatPlanConfirmation: Decodable {
    struct Review: Decodable {
        let phoneNumber: String
        let instruction: String
        let confirmationToken: String
    }
    let message: ChatMessage
    let dialed: Bool
    let review: Review?
}

struct ChatAttachment: Codable, Identifiable, Equatable {
    let id: String
    let name: String
    let mimeType: String
    let size: Int
    var status: String
    /// 030: authenticated same-origin path (`/api/chat-v1/attachments/<id>` or a table export).
    var downloadUrl: String? = nil

    /// Same-origin Bearer download path; falls back to the attachment route on old servers.
    var downloadPath: String { downloadUrl ?? "/api/chat-v1/attachments/\(id)" }
}

extension ChatAttachment {
    private enum CodingKeys: String, CodingKey { case id, name, mimeType, size, status, downloadUrl }
    /// Tolerant: one odd attachment must not hide the whole chat message.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = (try? c.decodeIfPresent(String.self, forKey: .name)) ?? ""
        mimeType = (try? c.decodeIfPresent(String.self, forKey: .mimeType)) ?? "application/octet-stream"
        size = (try? c.decodeIfPresent(Int.self, forKey: .size)) ?? 0
        status = (try? c.decodeIfPresent(String.self, forKey: .status)) ?? "ready"
        downloadUrl = (try? c.decodeIfPresent(String.self, forKey: .downloadUrl)) ?? nil
    }
}

struct ChatMessagePair: Decodable {
    let message: ChatMessage
    let reply: ChatMessage?
}

extension APIClient {
    func chatCapabilities() async throws -> ChatCapabilities {
        let data = try await request("/api/chat-v1/capabilities", method: "GET", json: nil, authenticated: true)
        return try JSONDecoder().decode(ChatCapabilities.self, from: data)
    }

    func chatConversations() async throws -> [ChatConversation] {
        let data = try await request("/api/chat-v1/conversations", method: "GET", json: nil, authenticated: true)
        return try JSONDecoder().decode(ConversationPage.self, from: data).conversations
    }

    func createChatConversation(requestId: UUID, title: String? = nil) async throws -> ChatConversation {
        var body: [String: Any] = ["clientRequestId": requestId.uuidString.lowercased()]
        if let title, !title.isEmpty { body["title"] = title }
        let data = try await request("/api/chat-v1/conversations", method: "POST", json: body, authenticated: true)
        let result = try JSONDecoder().decode([String: ChatConversation].self, from: data)
        guard let conversation = result["conversation"] else { throw APIError.decoding }
        return conversation
    }

    func chatMessages(conversationId: String, beforeSequence: Int? = nil) async throws -> (messages: [ChatMessage], hasMore: Bool) {
        var query: [URLQueryItem] = []
        if let beforeSequence { query.append(URLQueryItem(name: "beforeSequence", value: String(beforeSequence))) }
        let data = try await request("/api/chat-v1/conversations/\(conversationId)/messages",
                                     method: "GET", json: nil, authenticated: true, queryItems: query)
        let result = try JSONDecoder().decode(MessagePage.self, from: data)
        return (result.messages, result.hasMore)
    }

    func sendChatMessage(conversationId: String, requestId: UUID, text: String,
                         attachmentIds: [String], language: String, context: ChatPhoneContext? = nil,
                         mode: String? = nil) async throws -> ChatMessagePair {
        var body: [String: Any] = ["clientRequestId": requestId.uuidString.lowercased(), "text": text,
                                   "attachmentIds": attachmentIds, "language": language]
        if let context {
            body["context"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(context))
        }
        if let mode { body["mode"] = mode }
        let data = try await request("/api/chat-v1/conversations/\(conversationId)/messages",
                                     method: "POST", json: body, authenticated: true)
        return try JSONDecoder().decode(ChatMessagePair.self, from: data)
    }
    func cancelChatVoice(conversationId: String, messageId: String) async throws {
        _ = try await request("/api/chat-v1/conversations/\(conversationId)/messages/\(messageId)/cancel-voice",
                              method: "POST", json: [:], authenticated: true)
    }
    func chatResultDetails(path: String) async throws -> String {
        // Only same-origin authenticated endpoints built by this server.
        guard path.hasPrefix("/api/secretary/tasks/") || path.hasPrefix("/api/chat-v1/conversations/"),
              !path.contains(".."), !path.contains("://") else { throw APIError.decoding }
        let data = try await request(path, method: "GET", json: nil, authenticated: true)
        guard let json = try? JSONSerialization.jsonObject(with: data),
              let formatted = try? JSONSerialization.data(withJSONObject: json, options: [.prettyPrinted, .sortedKeys]),
              let text = String(data: formatted, encoding: .utf8) else { throw APIError.decoding }
        return text
    }
    func saveChatFollowup(conversationId: String, taskId: String, text: String) async throws {
        _ = try await request("/api/chat-v1/conversations/\(conversationId)/followups", method: "POST",
                              json: ["taskId": taskId, "text": text], authenticated: true)
    }

    func chatMessage(conversationId: String, messageId: String) async throws -> ChatMessage {
        let data = try await request("/api/chat-v1/conversations/\(conversationId)/messages/\(messageId)",
                                     method: "GET", json: nil, authenticated: true)
        let result = try JSONDecoder().decode([String: ChatMessage].self, from: data)
        guard let message = result["message"] else { throw APIError.decoding }
        return message
    }
    func retryChatAnswer(conversationId: String, messageId: String, requestId: UUID) async throws -> ChatMessage {
        let data = try await request("/api/chat-v1/conversations/\(conversationId)/messages/\(messageId)/retry-answer",
            method: "POST", json: ["clientRequestId": requestId.uuidString.lowercased(),
                                  "language": Bundle.main.preferredLocalizations.first ?? "en"], authenticated: true)
        struct Reply: Decodable { let reply: ChatMessage }
        return try JSONDecoder().decode(Reply.self, from: data).reply
    }

    func confirmChatPlan(conversationId: String, messageId: String, planHash: String,
                         approvalText: String? = nil) async throws -> ChatPlanConfirmation {
        var body: [String: Any] = ["planHash": planHash]
        if let approvalText { body["approvalText"] = approvalText }
        let data = try await request("/api/chat-v1/conversations/\(conversationId)/messages/\(messageId)/confirm-plan",
                                     method: "POST", json: body, authenticated: true)
        return try JSONDecoder().decode(ChatPlanConfirmation.self, from: data)
    }

    func uploadChatAttachment(requestId: UUID, name: String, mimeType: String, data fileData: Data) async throws -> ChatAttachment {
        let caps = try await chatCapabilities()
        guard fileData.count <= ChatTableAttachmentPolicy.limit(mime: mimeType, capabilities: caps),
              !ChatTableAttachmentPolicy.isTable(mimeType) || caps.tables?.available == true else {
            throw APIError.http(413, "ATTACHMENT_TOO_LARGE_OR_UNAVAILABLE")
        }
        let body: [String: Any] = ["clientRequestId": requestId.uuidString.lowercased(), "name": name,
                                   "mimeType": mimeType, "dataBase64": fileData.base64EncodedString()]
        let data = try await request("/api/chat-v1/attachments", method: "POST", json: body, authenticated: true)
        let result = try JSONDecoder().decode([String: ChatAttachment].self, from: data)
        guard let attachment = result["attachment"] else { throw APIError.decoding }
        return attachment
    }

    func downloadChatAttachment(id: String) async throws -> Data {
        try await request("/api/chat-v1/attachments/\(id)", method: "GET", json: nil, authenticated: true)
    }

    func chatAttachmentInfo(id: String) async throws -> ChatAttachment {
        let data = try await request("/api/chat-v1/attachments/\(id)/info", method: "GET", json: nil, authenticated: true)
        return try JSONDecoder().decode(ChatAttachmentEnvelope.self, from: data).attachment
    }
}

private struct MessagePage: Decodable {
    let messages: [ChatMessage]
    let hasMore: Bool
}

private struct ConversationPage: Decodable {
    let conversations: [ChatConversation]
    let nextCursor: String?
}

private struct ChatAttachmentEnvelope: Decodable {
    let attachment: ChatAttachment
}
