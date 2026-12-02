import Foundation

/// HintFox voice v1 (docs/hintfox-voice-v1.md) and the 009 owner-only production
/// pilot v2 (docs/hintfox-production-pilot.md). Pure values and validation only:
/// nothing here opens a network connection, the microphone or the speaker.
enum ChatHintFoxContract {
    /// 008 Dev values (v1). Production v2 lives in `ChatHintFoxSessionContract.production`.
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

/// 009: exactly two allowed contracts. Everything a session sends or checks
/// (header, prepare body, start, prepare/ready identity) comes from ONE frozen value
/// taken at tap time — never from the current, possibly refreshed, capability.
struct ChatHintFoxSessionContract: Equatable {
    let environment: String
    let contractVersion: Int
    let ownerPilot: Bool
    /// Value of `X-TalkHint-Voice-Revision` and the capability's `clientRevisionRequired`.
    let clientRevision: Int

    /// 008 Dev: v1 / development / revision 8 / never a pilot.
    static let development = ChatHintFoxSessionContract(environment: "development", contractVersion: 1,
                                                        ownerPilot: false, clientRevision: 8)
    /// 009 production owner pilot: v2 / production / ownerPilot / revision 9.
    static let production = ChatHintFoxSessionContract(environment: "production", contractVersion: 2,
                                                       ownerPilot: true, clientRevision: 9)

    var isProduction: Bool { self == .production }

    /// The app build/origin that may run this contract. Dev never runs in the release
    /// app on talkhint.app; the production pilot never runs on a Dev origin.
    var clientBuild: ChatVoiceClientPolicy.Build { isProduction ? .productionOwnerPilot : .development }

    func allowsClient(build: ChatVoiceClientPolicy.Build, origin: URL) -> Bool {
        build == clientBuild && ChatVoiceClientPolicy.allows(origin: origin, build: build)
    }

    /// The three identity fields of a 201 prepare or a WS `ready` (raw JSON values).
    /// Production: all three present and exact. Dev (008 compatibility): each may be absent,
    /// but when present it must not contradict v1 / development / no pilot.
    func matches(contractVersion version: Any?, environment env: Any?, ownerPilot pilot: Any?) -> Bool {
        if isProduction {
            return ChatHintFoxStrict.int(version) == contractVersion
                && env as? String == environment
                && ChatHintFoxStrict.bool(pilot) == true
        }
        return (version == nil || ChatHintFoxStrict.int(version) == contractVersion)
            && (env == nil || env as? String == environment)
            && (pilot == nil || ChatHintFoxStrict.bool(pilot) == false)
    }
}

/// JSONSerialization turns both `true` and `1` into NSNumber; `as? Int` / `as? Bool`
/// would accept either. The 009 identity fields are checked by their real JSON type.
enum ChatHintFoxStrict {
    static func bool(_ value: Any?) -> Bool? {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
        return number.boolValue
    }
    static func int(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              !CFNumberIsFloatType(number) else { return nil }
        return number.intValue
    }
}

extension ChatCapabilities.HintFoxVoice {
    /// 009: the single supported contract this announcement grants, or nil.
    /// Missing fields, false, an unknown environment/version/transport/voice, a newer
    /// required revision, production v1, production v2 without a real `ownerPilot:true`,
    /// development v2 → nil: no HintFox API, WS, permission prompt or microphone.
    var sessionContract: ChatHintFoxSessionContract? {
        guard available, transport == ChatHintFoxContract.transport,
              (maxSeconds ?? 300) > 0, (maxSeconds ?? 300) <= 300,
              (idleTimeoutSeconds ?? 30) > 0 else { return nil }
        let dev = ChatHintFoxSessionContract.development, pilot = ChatHintFoxSessionContract.production
        if environment == dev.environment, contractVersion == dev.contractVersion {
            // 008 Dev, unchanged: optional model/voice/scope must match when present.
            // ownerPilot is new: absent or false is fine; true or a non-bool contradicts Dev.
            guard (model == nil || model == ChatHintFoxContract.model)
                    && (voice == nil || voice == ChatHintFoxContract.voice)
                    && (budgetScope == nil || budgetScope == ChatHintFoxContract.budgetScope)
                    && (clientRevisionRequired ?? dev.clientRevision) <= dev.clientRevision
                    && !ownerPilotMalformed && ownerPilot != true else { return nil }
            return dev
        }
        if environment == pilot.environment, contractVersion == pilot.contractVersion {
            // Production pilot: every field present and exact. Server-issued, never a local switch.
            guard ownerPilot == true, !ownerPilotMalformed,
                  clientRevisionRequired == pilot.clientRevision,
                  model == ChatHintFoxContract.model, voice == ChatHintFoxContract.voice,
                  budgetScope == ChatHintFoxContract.budgetScope,
                  maxSeconds != nil, idleTimeoutSeconds != nil else { return nil }
            return pilot
        }
        return nil
    }

    /// 008 name kept: exact v1 Dev announcement.
    var supportsV1: Bool { sessionContract == .development }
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
    /// 009: frozen at tap time, before the first await. Header, body, start and
    /// prepare/ready checks all come from here.
    var contract: ChatHintFoxSessionContract = .development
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
    /// 009 identity, raw JSON values (checked strictly by type in `validate`).
    var contractVersion: Any? = nil
    var environment: Any? = nil
    var ownerPilot: Any? = nil

    private enum CodingKeys: String, CodingKey {
        case sessionId, conversationId, state, model, voice, transport, socketPath, connectToken, expiresAt,
             maxSeconds, idleTimeoutSeconds, audio, budget
    }

    /// The 008 fields via JSONDecoder, the 009 identity via JSONSerialization
    /// (so `true` is never read as `1` and vice versa).
    static func decode(_ data: Data) -> ChatHintFoxPrepared? {
        guard var prepared = try? JSONDecoder().decode(ChatHintFoxPrepared.self, from: data),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        prepared.contractVersion = object["contractVersion"]
        prepared.environment = object["environment"]
        prepared.ownerPilot = object["ownerPilot"]
        return prepared
    }

    /// Only the session id of a 201 body, so a rejected prepare can still be stopped.
    static func sessionId(in data: Data) -> String? {
        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        return (object?["sessionId"] as? String).flatMap { ChatHintFoxContract.isUUID($0) ? $0.lowercased() : nil }
    }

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
              budget.scope == consent.budgetScope, budget.isValid,
              consent.contract.matches(contractVersion: contractVersion, environment: environment,
                                       ownerPilot: ownerPilot) else {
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

    /// 009: the server withdrew the voice permission (flag off, owner removed, contract
    /// changed). The fox goes inactive until capabilities are loaded again; never a restart.
    var revokesAccess: Bool {
        ["HINTFOX_ACCESS_REVOKED", "HINTFOX_DISABLED", "OWNER_ONLY", "DEV_ONLY", "CLIENT_UPGRADE_REQUIRED"]
            .contains(code)
    }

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
            case "AUDIO_INTERRUPTED", "AUDIO_ROUTE_CHANGED", "AUDIO_MEDIA_RESET", "AUDIO_ENGINE_RESTART":
                return "audioInterrupted"
            case "MICROPHONE_DENIED": return "microphoneRevoked"
            case "MIC_NO_FRAMES": return "microphoneSilent"
            case "AUDIO_PHONE_BUSY": return "audioBusy"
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
            case "HINTFOX_ACCESS_REVOKED": return "accessRevoked"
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
    /// 012: end-of-session status. Every stop that is not the owner's own shows the
    /// explanation AND the technical code, so a real-device failure is never anonymous.
    static func ended(_ error: ChatHintFoxError?) -> String {
        guard let error, error != .cancelled else { return get("ended") }
        return String(format: get("errorCode"), get(error.messageKey), error.code)
    }
    static func budgetSummary(_ budget: ChatHintFoxBudget) -> String {
        String(format: get("budgetSummary"), ChatHintFoxBudget.dollars(budget.limitMicroUsd),
               ChatHintFoxBudget.dollars(budget.occupiedMicroUsd), ChatHintFoxBudget.dollars(budget.remainingMicroUsd))
    }
}
