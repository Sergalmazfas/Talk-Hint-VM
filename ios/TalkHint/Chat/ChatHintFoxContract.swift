import Foundation

/// HintFox voice v1 (docs/hintfox-voice-v1.md). Pure values and validation only:
/// nothing here opens a network connection, the microphone or the speaker.
enum ChatHintFoxContract {
    static let contractVersion = 1
    static let transport = "talkhint-live-ws"
    static let environment = "development"
    static let model = "gpt-live-1.1"
    static let voice = "marin"
    static let clientRevision = 8
    static let socketPath = "/chat-hintfox-stream"
    static let budgetScope = "chat-voice-shared"
    static let sampleRate = 24_000
    /// 20 ms of PCM16LE mono 24 kHz.
    static let frameBytes = 960
    static let maxTextFrameBytes = 65_536
    /// Bounded playback queue: never more than 500 ms of speech waiting.
    static let playbackLimitBytes = 24_000
    static let maxTranscriptCharacters = 6_000
    static let stopReasons: Set<String> = ["user", "background", "audio_interruption", "persona_changed"]

    static func isUUID(_ value: String?) -> Bool {
        guard let value, value.count == 36 else { return false }
        return UUID(uuidString: value) != nil
    }
    /// 43 base64url characters (32 random bytes, no padding).
    static func isConnectToken(_ value: String) -> Bool {
        value.count == 43 && value.unicodeScalars.allSatisfy {
            CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_").contains($0)
        }
    }
    static func isRevision(_ value: String) -> Bool {
        value.count == 64 && value.unicodeScalars.allSatisfy {
            CharacterSet(charactersIn: "0123456789abcdefABCDEF").contains($0)
        }
    }
    static func language(_ preferred: String) -> String {
        let code = preferred.components(separatedBy: "-")[0].lowercased()
        return ["ru", "en", "es"].contains(code) ? code : "en"
    }
}

extension ChatCapabilities.HintFoxVoice {
    /// 008: the client only acts on an exact, supported v1 Dev announcement.
    /// Missing fields, false, production, another transport or contract → nothing starts.
    var supportsV1: Bool {
        available
            && contractVersion == ChatHintFoxContract.contractVersion
            && transport == ChatHintFoxContract.transport
            && environment == ChatHintFoxContract.environment
            && (model == nil || model == ChatHintFoxContract.model)
            && (voice == nil || voice == ChatHintFoxContract.voice)
            && (budgetScope == nil || budgetScope == ChatHintFoxContract.budgetScope)
            && (clientRevisionRequired ?? ChatHintFoxContract.clientRevision) <= ChatHintFoxContract.clientRevision
            && (maxSeconds ?? 300) > 0 && (maxSeconds ?? 300) <= 300
    }
}

struct ChatHintFoxBudget: Decodable, Equatable {
    struct ActiveSession: Decodable, Equatable {
        enum Persona: String, Decodable { case agata, hintfox }
        let persona: Persona
        let sessionId: String
    }
    let scope: String
    let day: String
    let timeZone: String
    let limitMicroUsd: Int64
    let occupiedMicroUsd: Int64
    let remainingMicroUsd: Int64
    let revision: String
    let blockedByUnknown: Bool
    let activeSession: ActiveSession?
    var reservedSessionMicroUsd: Int64? = nil

    private enum CodingKeys: String, CodingKey {
        case scope, day, timeZone, limitMicroUsd, occupiedMicroUsd, remainingMicroUsd, revision,
             blockedByUnknown, activeSession, reservedSessionMicroUsd
    }

    var isValid: Bool {
        scope == ChatHintFoxContract.budgetScope && timeZone == "America/Chicago"
            && limitMicroUsd >= 0 && occupiedMicroUsd >= 0 && remainingMicroUsd >= 0
            && ChatHintFoxContract.isRevision(revision)
            && (activeSession.map { ChatHintFoxContract.isUUID($0.sessionId) } ?? true)
            && (reservedSessionMicroUsd ?? 0) >= 0
    }

    static func dollars(_ micro: Int64) -> String {
        String(format: "$%.2f", Double(micro) / 1_000_000)
    }
}

/// Snapshot taken synchronously when the owner accepts the spend, BEFORE any await.
struct ChatHintFoxConsent: Equatable {
    let persona: ChatVoicePersona
    let conversationId: String
    let budgetScope: String
    let budgetRevision: String
    let language: String
    let clientRequestId: UUID
    let generation: Int
}

struct ChatHintFoxPrepared: Decodable {
    struct Audio: Decodable, Equatable {
        let encoding: String
        let sampleRateHz: Int
        let channels: Int
        let frameMs: Int
    }
    let sessionId: String
    let conversationId: String
    let state: String
    let model: String
    let voice: String
    let transport: String
    let socketPath: String
    /// Single-use, RAM only. Never logged, persisted or shown.
    var connectToken: String
    let expiresAt: String
    let maxSeconds: Int
    let idleTimeoutSeconds: Int
    let audio: Audio
    let budget: ChatHintFoxBudget

    func validate(for consent: ChatHintFoxConsent) throws {
        let iso = ISO8601DateFormatter()
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard ChatHintFoxContract.isUUID(sessionId), conversationId == consent.conversationId,
              state == "prepared", model == ChatHintFoxContract.model, voice == ChatHintFoxContract.voice,
              transport == ChatHintFoxContract.transport, socketPath == ChatHintFoxContract.socketPath,
              ChatHintFoxContract.isConnectToken(connectToken),
              expiresAt.hasSuffix("Z"), (iso.date(from: expiresAt) ?? fractional.date(from: expiresAt)) != nil,
              (1...300).contains(maxSeconds), idleTimeoutSeconds > 0,
              audio == Audio(encoding: "pcm16le", sampleRateHz: ChatHintFoxContract.sampleRate, channels: 1, frameMs: 20),
              budget.scope == consent.budgetScope, budget.isValid else {
            throw ChatHintFoxError.protocolViolation("PREPARE_INVALID")
        }
    }
}

struct ChatHintFoxStatus: Decodable {
    struct Usage: Decodable { let providerSeconds: Double?; let costMicroUsd: Int64?; let kind: String? }
    let sessionId: String
    let conversationId: String
    let state: String
    let endReason: String?
    let errorCode: String?
    let usage: Usage?
}

enum ChatHintFoxError: Error, Equatable {
    /// HTTP or WS-upgrade refusal: `{"error":"CODE"}`.
    case http(Int, String)
    /// Server WS error frame or a client-side protocol check.
    case server(String)
    case protocolViolation(String)
    case permissionDenied
    case audioBusy
    case transportLost
    case audio(String)
    case cancelled

    var code: String {
        switch self {
        case .http(_, let code), .server(let code), .protocolViolation(let code), .audio(let code): return code
        case .permissionDenied: return "MICROPHONE_DENIED"
        case .audioBusy: return "AUDIO_BUSY"
        case .transportLost: return "TRANSPORT_LOST"
        case .cancelled: return "CANCELLED"
        }
    }

    /// Localized key in HintFox.strings. Every failure is explained; none retries.
    var messageKey: String {
        switch self {
        case .permissionDenied: return "microphoneDenied"
        case .audioBusy: return "audioBusy"
        case .transportLost: return "transportLost"
        case .cancelled: return "ended"
        case .audio(let code):
            switch code {
            case "PLAYBACK_OVERFLOW": return "playbackOverflow"
            case "AUDIO_INTERRUPTED": return "audioInterrupted"
            default: return "audioFailed"
            }
        case .protocolViolation: return "protocolError"
        case .http, .server:
            let http: Int
            if case .http(let status, _) = self { http = status } else { http = 0 }
            switch code {
            case "AUDIO_BUSY": return "audioBusy"
            case "BUDGET_REVISION_CHANGED": return "budgetChanged"
            case "USAGE_UNRECONCILED", "LIVE_START_UNKNOWN", "SETTLEMENT_UNAVAILABLE": return "unknownSpend"
            case "REQUEST_ALREADY_USED": return "requestUsed"
            case "SHARED_VOICE_BUDGET_REACHED": return "budgetReached"
            case "TOKEN_EXPIRED_OR_USED": return "tokenExpired"
            case "CLIENT_UPGRADE_REQUIRED": return "upgradeRequired"
            case "HINTFOX_DISABLED", "NOT_CONFIGURED", "OWNER_ONLY", "DEV_ONLY": return "disabled"
            case "CHAT_STORAGE_UNAVAILABLE", "HISTORY_UNAVAILABLE": return "historyUnavailable"
            case "INTERRUPTED_RESTART_REQUIRED": return "interruptedRestart"
            case "SESSION_NOT_ACTIVE": return "ended"
            case "PREPARE_LOST": return "prepareLost"
            default:
                switch http {
                case 426: return "upgradeRequired"
                case 410: return "tokenExpired"
                case 429: return "budgetReached"
                case 503: return "disabled"
                default: return "error"
                }
            }
        }
    }
}

enum ChatHintFoxText {
    static func get(_ key: String) -> String {
        NSLocalizedString(key, tableName: "HintFox", bundle: .main, comment: "")
    }
    static func budgetSummary(_ budget: ChatHintFoxBudget) -> String {
        String(format: get("budgetSummary"), ChatHintFoxBudget.dollars(budget.limitMicroUsd),
               ChatHintFoxBudget.dollars(budget.occupiedMicroUsd), ChatHintFoxBudget.dollars(budget.remainingMicroUsd))
    }
}
