import Foundation
import UIKit

// Keep profile DTOs in this existing target source for compatibility with
// Mac projects generated before the personal/work files were introduced.
enum CallProfileScope: String, Codable, CaseIterable, Hashable {
    case personal, work, shared

    var localizedName: String {
        switch self {
        case .personal: return NSLocalizedString("profiles.personal", comment: "")
        case .work: return NSLocalizedString("profiles.work", comment: "")
        case .shared: return NSLocalizedString("profiles.shared", comment: "")
        }
    }
}

struct CallProfileNumber: Decodable {
    let id: String
    let phoneNumber: String
    let name: String
    let type: String
}

struct CallProfileItem: Decodable {
    let id: CallProfileScope
    let numbers: [CallProfileNumber]
    let secretaryOutboundReady: Bool
}

struct CallProfilesSnapshot: Decodable {
    struct RecommendedNumber: Decodable {
        let id: String
        let phoneNumber: String
        let available: Bool
        let existingBindingMove: Bool?
    }
    let profiles: [CallProfileItem]
    let recommendedWorkNumber: RecommendedNumber?
    let incomingAiEnabled: Bool
    let calendarConnected: Bool

    func profile(_ scope: CallProfileScope) -> CallProfileItem? {
        profiles.first { $0.id == scope }
    }
}

enum APIError: LocalizedError {
    case http(Int, String)
    case secretaryCooldown(Int)
    case secretaryConfirmationRequired
    /// 038: the server refused to let Katya say a password/PIN/OTP/CVV (HTTP 422).
    case secretarySensitiveSecretBlocked
    case decoding
    case notAuthenticated

    var errorDescription: String? {
        switch self {
        case .http(let code, let message):
            return "Server error \(code): \(message)"
        case .secretaryCooldown(let seconds):
            return "Wait \(seconds) seconds before starting another Secretary call."
        case .secretaryConfirmationRequired:
            return NSLocalizedString("secretary.prepare.confirmation_required", comment: "")
        case .secretarySensitiveSecretBlocked:
            return NSLocalizedString("secretary.live.whisper.blocked", comment: "")
        case .decoding:
            return "Unexpected server response."
        case .notAuthenticated:
            return "You are not logged in."
        }
    }
}

/// Thin HTTP client for the TalkHint backend. All authenticated routes use the
/// session Bearer token (the same token returned by /api/auth/login).
final class APIClient {
    static let shared = APIClient()
    private init() {}

    private let session = URLSession(configuration: .default)
    typealias Transport = (URLRequest) async throws -> (Data, URLResponse)
    private var transport: Transport?
    private var tokenProvider: () -> String? = { SessionStore.shared.token }

    /// Isolated clients exercise the real request/response logic without reading
    /// Keychain or opening a connection. The production singleton is unchanged.
    init(transport: @escaping Transport, tokenProvider: @escaping () -> String?) {
        self.transport = transport
        self.tokenProvider = tokenProvider
    }

    /// The same owner-scoped app session token, read at request time for HintFox's
    /// separate no-redirect client. RAM only; never logged or persisted by callers.
    func currentBearerToken() -> String? { tokenProvider() }

    /// Read-only preview; no goal activation, TTL extension or call reservation.
    func preparedHintPlans() async throws -> PreparedHintPlansResponse {
        let data = try await request("/api/prepare/hint-plans", method: "GET", json: nil, authenticated: true,
                                     timeout: 1)
        return try JSONDecoder().decode(PreparedHintPlansResponse.self, from: data)
    }

    /// 025: `chosen` is the saved plan the owner picked (questionnaire / saved-plans list).
    /// A failed list read, an expired/cancelled/unknown plan or another number only falls
    /// back to the ordinary selection: the owner's call is never blocked here.
    func prepareHintCall(number: String, goal: String,
                         localOpening: PreparedHintPlan.Opening? = nil,
                         chosen: SelectedHintPlan? = nil) async -> HintCallPreparation {
        var listFailed = false
        let response: PreparedHintPlansResponse
        do { response = try await preparedHintPlans() } catch { listFailed = true; response = .init() }
        let preparation = HintCallPreparation(number: number, goal: goal, response: response,
                                              localOpening: localOpening, chosen: chosen)
        if listFailed {
            HintCallLaunch.logPlan("plan.listUnavailable")
        } else if chosen != nil, let skipped = preparation.chosenPlanSkipped {
            HintCallLaunch.logPlan(skipped)
        }
        return preparation
    }

    /// Private binary routes only: prohibit redirects (including same-origin
    /// redirects) so a Bearer token can never follow a provider/storage URL.
    func chatBinary(_ path: String, method: String = "GET", body: [String: Any]? = nil,
                    audio: Bool = false) async throws -> Data {
        let url = try Self.chatPrivateURL(path, origin: AppConfig.baseURL)
        guard let token = tokenProvider() else { throw APIError.notAuthenticated }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response): (Data, URLResponse)
        if let transport { (data, response) = try await transport(req) }
        else {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.httpCookieStorage = nil
            let client = URLSession(configuration: configuration, delegate: ChatNoRedirect(), delegateQueue: nil)
            defer { client.finishTasksAndInvalidate() }
            (data, response) = try await client.data(for: req)
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.decoding }
        guard (200..<300).contains(http.statusCode) else {
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let code = (json?["code"] as? String) ?? (json?["error"] as? String)
            throw APIError.http(http.statusCode, code ?? "CHAT_BINARY_REQUEST_FAILED")
        }
        let mime = http.mimeType?.lowercased() ?? ""
        if audio {
            guard ["audio/pcm", "audio/x-pcm", "application/octet-stream"].contains(mime) else { throw APIError.decoding }
        } else {
            // 030: chat file cards. Explicit safe allowlist; HTML/SVG/scripts stay rejected.
            guard ChatFileType.downloadableMimeTypes.contains(mime) else { throw APIError.decoding }
        }
        return data
    }
    static func chatPrivateURL(_ path: String, origin: URL) throws -> URL {
        guard let url = URL(string: path, relativeTo: origin)?.absoluteURL,
              url.scheme == origin.scheme, url.host == origin.host, url.port == origin.port,
              url.user == nil, url.password == nil, url.fragment == nil,
              !url.path.contains(".."), url.path.hasPrefix("/api/chat-v1/"),
              !path.contains("%"), !path.contains("\\") else { throw APIError.decoding }
        return url
    }

    // MARK: - Auth

    struct LoginResult { let token: String; let userId: String; let email: String }

    func login(email: String, password: String) async throws -> LoginResult {
        let body = ["email": email, "password": password]
        let data = try await request("/api/auth/login", method: "POST", json: body, authenticated: false)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let token = obj["token"] as? String,
              let user = obj["user"] as? [String: Any],
              let userId = user["id"] as? String else {
            throw APIError.decoding
        }
        let emailOut = (user["email"] as? String) ?? email
        return LoginResult(token: token, userId: userId, email: emailOut)
    }

    /// URL that starts the Replit OIDC ("Continue with Google") flow for the
    /// native app. /api/callback returns to the `talkhint://` scheme.
    var googleLoginURL: URL? {
        #if TALKHINT_CHAT_LIVE_DEV
        var components = URLComponents(url: AppConfig.baseURL.appendingPathComponent("/api/login/ios"),
                                       resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "client", value: "chatdev")]
        return components?.url
        #else
        return AppConfig.baseURL.appendingPathComponent("/api/login/ios")
        #endif
    }

    struct MeResult { let userId: String; let email: String }

    /// Fetches the current user using an explicit Bearer token (used right
    /// after the OAuth callback, before the token is saved to SessionStore).
    func me(token: String) async throws -> MeResult {
        var req = URLRequest(url: AppConfig.baseURL.appendingPathComponent("/api/auth/me"))
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")

        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw APIError.decoding }
        guard (200..<300).contains(http.statusCode) else {
            var message = ""
            if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                message = (obj["error"] as? String) ?? ""
            }
            throw APIError.http(http.statusCode, message)
        }
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let user = obj["user"] as? [String: Any],
              let userId = user["id"] as? String else {
            throw APIError.decoding
        }
        let email = (user["email"] as? String) ?? ""
        return MeResult(userId: userId, email: email)
    }

    func logout() async {
        _ = try? await request("/api/auth/logout", method: "POST", json: [:], authenticated: true)
    }

    // MARK: - Device tokens (VoIP push registration)

    func registerDevice(voipToken: String) async throws {
        let deviceModel = await MainActor.run { UIDevice.current.model }
        let body: [String: Any] = [
            "platform": "ios",
            "token": voipToken,
            "bundleId": AppConfig.bundleId,
            "appVersion": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0",
            "deviceModel": deviceModel,
            "environment": AppConfig.apnsEnvironment,
        ]
        _ = try await request("/api/devices/register", method: "POST", json: body, authenticated: true)
    }

    func unregisterDevice(voipToken: String) async throws {
        let body: [String: Any] = ["token": voipToken, "platform": "ios"]
        _ = try await request("/api/devices/unregister", method: "POST", json: body, authenticated: true)
    }

    /// Registers a standard alert APNs token separately from the PushKit VoIP
    /// token so Secretary reports never enter the incoming-call push channel.
    func registerAlertDevice(token: String) async throws {
        let body: [String: Any] = [
            "platform": "ios_alert",
            "token": token,
            "bundleId": AppConfig.bundleId,
            "environment": AppConfig.apnsEnvironment,
        ]
        _ = try await request("/api/devices/register", method: "POST", json: body, authenticated: true)
    }

    func unregisterAlertDevice(token: String) async throws {
        _ = try await request("/api/devices/unregister", method: "POST", json: [
            "token": token, "platform": "ios_alert",
        ], authenticated: true)
    }

    // MARK: - Call control

    /// Accepts a pending call as an iOS client. Returns the conference room name
    /// (e.g. "call-{callSid}") that the outbound Twilio connect() must join.
    func acceptCall(callSid: String, copilot: Bool = false) async throws -> String {
        guard !copilot || CallManager.copilotAvailable else {
            throw NSError(domain: "Copilot", code: 410,
                          userInfo: [NSLocalizedDescriptionKey: NSLocalizedString("copilot.disabled", comment: "")])
        }
        let body: [String: Any] = [
            "callSid": callSid,
            "clientType": copilot ? "ios_copilot" : "ios"
        ]
        let data = try await request("/api/call/accept", method: "POST", json: body, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let conference = obj["conference"] as? String else {
            throw APIError.decoding
        }
        return conference
    }

    func rejectCall(callSid: String) async throws {
        let body: [String: Any] = ["callSid": callSid]
        _ = try await request("/api/call/reject", method: "POST", json: body, authenticated: true)
    }

    /// 036: Translator calls run through the server bridge, so a local
    /// `call.sendDigits` never reaches the guest. The server injects the DTMF
    /// tones into the guest leg; `callSid` is checked against the owner's call.
    func sendTranslatorDtmf(digits: String, callSid: String?) async throws {
        var body: [String: Any] = ["digits": digits]
        if let callSid, !callSid.isEmpty { body["callSid"] = callSid }
        _ = try await request("/api/translator/dtmf", method: "POST", json: body, authenticated: true,
                              timeout: 10)
    }

    /// 039: «Говорю сам» push-to-talk. While `on` is true the server forwards the
    /// owner's live voice straight to the guest (no model, no clone); `false`
    /// returns the call to normal translation. Non-2xx throws `APIError.http`.
    func setTranslatorPassthrough(on: Bool, callSid: String) async throws {
        guard !callSid.isEmpty, !callSid.contains("/") else { throw APIError.decoding }
        _ = try await request("/api/translator/\(callSid)/passthrough", method: "POST", json: ["on": on],
                              authenticated: true, timeout: 10)
    }

    /// 040: «Продиктовать номер» — the server speaks `digits` to the guest with
    /// the owner's voice clone, digit by digit in groups. The reply then shows
    /// up in the call feed over the existing WS. Non-2xx throws `APIError.http`
    /// (400 `invalid_digits`, 404 `call_not_found`, 409 `guest_not_connected` /
    /// `clone_not_configured`).
    func speakTranslatorDigits(digits: String, callSid: String) async throws {
        guard !callSid.isEmpty, !callSid.contains("/") else { throw APIError.decoding }
        _ = try await request("/api/translator/\(callSid)/speak-digits", method: "POST", json: ["digits": digits],
                              authenticated: true, timeout: 20)
    }

    /// Fetches a Twilio Voice access token (identity user-{userId},
    /// outgoingApplicationSid = TWILIO_TWIML_APP_SID) used for the outbound
    /// connect() into the conference.
    func fetchTwilioAccessToken() async throws -> String {
        let data = try await request("/api/token", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let token = obj["token"] as? String else {
            throw APIError.decoding
        }
        return token
    }

    // MARK: - Account & subscription

    struct SubscriptionInfo { let plan: String; let hasStripeCustomer: Bool }

    /// Fetches the current plan / subscription status (read-only).
    func subscription() async throws -> SubscriptionInfo {
        let data = try await request("/api/subscription", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let plan = obj["plan"] as? String else {
            throw APIError.decoding
        }
        let hasCustomer = (obj["stripeCustomerId"] as? String) != nil
        return SubscriptionInfo(plan: plan, hasStripeCustomer: hasCustomer)
    }

    struct PhoneNumberItem { let id: String; let number: String; let name: String }

    /// Fetches the phone numbers assigned to the signed-in user.
    func numbers() async throws -> [PhoneNumberItem] {
        let data = try await request("/api/numbers", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let arr = obj["numbers"] as? [[String: Any]] else {
            throw APIError.decoding
        }
        return arr.compactMap { item in
            guard let id = item["id"] as? String,
                  let number = item["twilioNumber"] as? String else { return nil }
            let name = (item["name"] as? String) ?? ""
            return PhoneNumberItem(id: id, number: number, name: name)
        }
    }

    struct AvailablePhoneNumber { let id: String; let number: String; let country: String }

    /// Fetches numbers from the unassigned pool the user can claim.
    func availableNumbers() async throws -> [AvailablePhoneNumber] {
        let data = try await request("/api/numbers/available", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let arr = obj["numbers"] as? [[String: Any]] else {
            throw APIError.decoding
        }
        return arr.compactMap { item in
            guard let id = item["id"] as? String,
                  let number = item["twilioNumber"] as? String else { return nil }
            let country = (item["country"] as? String) ?? ""
            return AvailablePhoneNumber(id: id, number: number, country: country)
        }
    }

    /// Claims a pool number for the signed-in user with a friendly name.
    /// Returns the id of the newly assigned phone number.
    @discardableResult
    func assignNumber(numberId: String, name: String) async throws -> String {
        let body: [String: Any] = ["numberId": numberId, "name": name, "type": "personal"]
        let data = try await request("/api/numbers", method: "POST", json: body, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let phoneNumber = obj["phoneNumber"] as? [String: Any],
              let id = phoneNumber["id"] as? String else {
            throw APIError.decoding
        }
        return id
    }

    // MARK: - Prompts & templates

    struct UserPrompt {
        let id: String
        let name: String
        let content: String
        var isActive: Bool
    }

    /// Fetches the signed-in user's saved prompts.
    func prompts() async throws -> [UserPrompt] {
        let data = try await request("/api/prompts", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let arr = obj["prompts"] as? [[String: Any]] else {
            throw APIError.decoding
        }
        return arr.compactMap { Self.parsePrompt($0) }
    }

    /// Creates a new prompt and returns it.
    @discardableResult
    func createPrompt(name: String, content: String) async throws -> UserPrompt {
        let body: [String: Any] = ["name": name, "content": content]
        let data = try await request("/api/prompts", method: "POST", json: body, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let promptObj = obj["prompt"] as? [String: Any],
              let prompt = Self.parsePrompt(promptObj) else {
            throw APIError.decoding
        }
        return prompt
    }

    /// Updates a prompt's name/content and/or active flag. Only the provided
    /// fields are sent.
    func updatePrompt(id: String, name: String? = nil, content: String? = nil, isActive: Bool? = nil) async throws {
        var body: [String: Any] = [:]
        if let name = name { body["name"] = name }
        if let content = content { body["content"] = content }
        if let isActive = isActive { body["isActive"] = isActive }
        _ = try await request("/api/prompts/\(id)", method: "PUT", json: body, authenticated: true)
    }

    func deletePrompt(id: String) async throws {
        _ = try await request("/api/prompts/\(id)", method: "DELETE", json: nil, authenticated: true)
    }

    struct PromptTemplate {
        let id: String
        let name: String
        let category: String
        let contentRu: String
        let contentEn: String
        let contentEs: String

        /// Returns the template body for the given language code, falling back to
        /// English.
        func content(for language: String) -> String {
            switch language {
            case "ru": return contentRu.isEmpty ? contentEn : contentRu
            case "es": return contentEs.isEmpty ? contentEn : contentEs
            default: return contentEn
            }
        }
    }

    /// Fetches the built-in prompt templates (public endpoint).
    func templates() async throws -> [PromptTemplate] {
        let data = try await request("/api/templates", method: "GET", json: nil, authenticated: false)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let arr = obj["templates"] as? [[String: Any]] else {
            throw APIError.decoding
        }
        return arr.compactMap { item in
            guard let id = item["id"] as? String,
                  let name = item["name"] as? String else { return nil }
            return PromptTemplate(
                id: id,
                name: name,
                category: (item["category"] as? String) ?? "",
                contentRu: (item["contentRu"] as? String) ?? "",
                contentEn: (item["contentEn"] as? String) ?? "",
                contentEs: (item["contentEs"] as? String) ?? ""
            )
        }
    }

    private static func parsePrompt(_ item: [String: Any]) -> UserPrompt? {
        guard let id = item["id"] as? String,
              let name = item["name"] as? String else { return nil }
        let content = (item["content"] as? String) ?? ""
        let isActive = (item["isActive"] as? Bool) ?? false
        return UserPrompt(id: id, name: name, content: content, isActive: isActive)
    }

    // MARK: - Call history

    /// A finished/recorded call as stored in the backend `calls` table.
    struct CallRecord {
        struct TranslationTurn: Equatable {
            let original: String
            let translation: String
        }
        let id: String
        let userId: String?
        let callSid: String
        let fromNumber: String
        let toNumber: String
        let status: String
        let direction: String?
        let startedAt: Date?
        let endedAt: Date?
        let transcript: String?
        /// Saved friendly name for the other party (from contact memory), when set.
        let contactName: String?
        /// The server marks translator calls in call metadata. Keep this
        /// optional-compatible with historical Hint call records.
        let mode: CallManager.CallMode
        let translationTurns: [TranslationTurn]
    }

    /// Fetches the signed-in user's past calls, newest first. The backend
    /// `/api/calls` route is now user-scoped server-side; this client-side
    /// filter is kept as defense in depth. It fails CLOSED: if the current user
    /// id is unknown we refuse rather than risk exposing other users' history.
    func calls() async throws -> [CallRecord] {
        guard let mine = SessionStore.shared.userId else { throw APIError.notAuthenticated }
        let data = try await request("/api/calls", method: "GET", json: nil, authenticated: true)
        guard let arr = try JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            throw APIError.decoding
        }
        return arr
            .compactMap { Self.parseCall($0) }
            .filter { $0.userId == mine }
            .sorted { ($0.startedAt ?? .distantPast) > ($1.startedAt ?? .distantPast) }
    }

    /// Fetches a single call (including its full transcript) by id. The backend
    /// now enforces ownership server-side (404 for another user's call); this
    /// client-side ownership check is kept as defense in depth.
    func call(id: String) async throws -> CallRecord {
        guard let mine = SessionStore.shared.userId else { throw APIError.notAuthenticated }
        let data = try await request("/api/calls/\(id)", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let call = Self.parseCall(obj) else {
            throw APIError.decoding
        }
        guard call.userId == mine else { throw APIError.notAuthenticated }
        return call
    }

    static func parseCall(_ item: [String: Any]) -> CallRecord? {
        guard let id = item["id"] as? String,
              let callSid = item["callSid"] as? String else { return nil }
        let metadata = item["metadata"] as? [String: Any]
        let rawMode = (item["mode"] as? String) ?? (item["callMode"] as? String)
            ?? (metadata?["mode"] as? String) ?? (metadata?["callMode"] as? String)
        let mode = CallManager.CallMode(rawValue: rawMode ?? "") ?? .hint
        return CallRecord(
            id: id,
            userId: item["userId"] as? String,
            callSid: callSid,
            fromNumber: (item["fromNumber"] as? String) ?? "",
            toNumber: (item["toNumber"] as? String) ?? "",
            status: (item["status"] as? String) ?? "",
            direction: item["direction"] as? String,
            startedAt: parseDate(item["startedAt"]),
            endedAt: parseDate(item["endedAt"]),
            transcript: item["transcript"] as? String,
            contactName: item["contactName"] as? String,
            mode: mode,
            translationTurns: parseTranslationTurns(metadata)
        )
    }

    /// Parses the persisted structured translator conversation without
    /// imposing it on legacy transcript-only Hint records.
    private static func parseTranslationTurns(_ metadata: [String: Any]?) -> [CallRecord.TranslationTurn] {
        let turns = (metadata?["translationTurns"] as? [[String: Any]])
            ?? (metadata?["translations"] as? [[String: Any]]) ?? []
        return turns.compactMap { turn in
            let original = (turn["original"] as? String) ?? (turn["sourceTranscript"] as? String)
                ?? (turn["source"] as? String)
                ?? (turn["text"] as? String) ?? ""
            let translation = (turn["translation"] as? String)
                ?? (turn["translatedTranscript"] as? String)
                ?? (turn["translated"] as? String) ?? ""
            guard !original.isEmpty || !translation.isEmpty else { return nil }
            return CallRecord.TranslationTurn(original: original, translation: translation)
        }
    }

    private static let isoFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private static let isoFormatterNoFraction: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    private static func parseDate(_ value: Any?) -> Date? {
        guard let s = value as? String else { return nil }
        return isoFormatter.date(from: s) ?? isoFormatterNoFraction.date(from: s)
    }

    // MARK: - Settings

    /// Fetches the user's current SMS/voice forwarding number (nil if unset).
    func forwardingPhone() async throws -> String? {
        let data = try await request("/api/settings/forwarding", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIError.decoding
        }
        return obj["forwardingPhone"] as? String
    }

    /// Sets (or clears, when `phone` is nil/empty) the forwarding number. Returns
    /// the normalized value the backend stored.
    @discardableResult
    func setForwardingPhone(_ phone: String?) async throws -> String? {
        let body: [String: Any] = ["forwardingPhone": phone ?? ""]
        let data = try await request("/api/settings/forwarding", method: "POST", json: body, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIError.decoding
        }
        return obj["forwardingPhone"] as? String
    }

    /// Updates how incoming calls are handled. Accepts "live", "forwarding" or
    /// "training" (the backend `callMode` enum).
    func setCallMode(_ mode: String) async throws {
        _ = try await request("/api/user/call-mode", method: "POST", json: ["callMode": mode], authenticated: true)
    }

    /// Per-user live-call feature toggles (both default ON).
    struct CallFeatureSettings { let liveHintsEnabled: Bool; let translationEnabled: Bool }

    /// Fetches the user's Live Hints / Translation toggles. Missing fields
    /// default to ON to match the backend defaults.
    func callFeatureSettings() async throws -> CallFeatureSettings {
        let data = try await request("/api/settings/hints", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIError.decoding
        }
        return CallFeatureSettings(
            liveHintsEnabled: (obj["liveHintsEnabled"] as? Bool) ?? true,
            translationEnabled: (obj["translationEnabled"] as? Bool) ?? true
        )
    }

    /// Updates the Live Hints / Translation toggles. Only the provided fields are
    /// sent; returns the stored values.
    @discardableResult
    func setCallFeatureSettings(liveHintsEnabled: Bool? = nil, translationEnabled: Bool? = nil) async throws -> CallFeatureSettings {
        var body: [String: Any] = [:]
        if let liveHintsEnabled = liveHintsEnabled { body["liveHintsEnabled"] = liveHintsEnabled }
        if let translationEnabled = translationEnabled { body["translationEnabled"] = translationEnabled }
        let data = try await request("/api/settings/hints", method: "POST", json: body, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIError.decoding
        }
        return CallFeatureSettings(
            liveHintsEnabled: (obj["liveHintsEnabled"] as? Bool) ?? true,
            translationEnabled: (obj["translationEnabled"] as? Bool) ?? true
        )
    }

    /// Fetches the user's saved "My Context" free-text block (empty string if
    /// unset). This context is auto-injected into every live hint.
    func userContext() async throws -> String {
        let data = try await request("/api/user/context", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIError.decoding
        }
        return (obj["context"] as? String) ?? ""
    }

    /// Saves (or clears, when empty) the user's "My Context". Returns the value
    /// the backend stored.
    @discardableResult
    func setUserContext(_ context: String) async throws -> String {
        let body: [String: Any] = ["context": context]
        let data = try await request("/api/user/context", method: "POST", json: body, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIError.decoding
        }
        return (obj["context"] as? String) ?? context
    }

    // MARK: - Contacts (Contact Memory)

    struct ContactMemoryItem {
        let id: String
        let phoneNumber: String
        let name: String?
        let summary: String?
        let notes: String?
        let importance: String?
        let lastCallAt: Date?
    }

    /// Fetches the per-caller memories the assistant has saved for the signed-in
    /// user (newest call first). Server route `/api/contacts` is user-scoped.
    func contacts() async throws -> [ContactMemoryItem] {
        let data = try await request("/api/contacts", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let arr = obj["contacts"] as? [[String: Any]] else {
            throw APIError.decoding
        }
        return arr.compactMap { Self.parseContact($0) }
    }

    /// Updates the editable fields of one contact memory. Returns the stored row.
    @discardableResult
    func updateContact(id: String, name: String, summary: String, notes: String, importance: String) async throws -> ContactMemoryItem {
        let body: [String: Any] = ["name": name, "summary": summary, "notes": notes, "importance": importance]
        let data = try await request("/api/contacts/\(id)", method: "PUT", json: body, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let contact = obj["contact"] as? [String: Any],
              let parsed = Self.parseContact(contact) else {
            throw APIError.decoding
        }
        return parsed
    }

    /// Deletes everything the assistant remembers about one caller.
    func deleteContact(id: String) async throws {
        _ = try await request("/api/contacts/\(id)", method: "DELETE", json: nil, authenticated: true)
    }

    private static func parseContact(_ item: [String: Any]) -> ContactMemoryItem? {
        guard let id = item["id"] as? String,
              let phone = item["phoneNumber"] as? String else { return nil }
        return ContactMemoryItem(
            id: id,
            phoneNumber: phone,
            name: item["name"] as? String,
            summary: item["summary"] as? String,
            notes: item["notes"] as? String,
            importance: item["importance"] as? String,
            lastCallAt: Self.parseDate(item["lastCallAt"]))
    }

    // MARK: - Knowledge Cards (Static Context)

    func callProfiles() async throws -> CallProfilesSnapshot {
        let data = try await request("/api/call-profiles", method: "GET", json: nil, authenticated: true)
        let result = try JSONDecoder().decode(CallProfilesSnapshot.self, from: data)
        guard result.profiles.count == 2,
              Set(result.profiles.map(\.id)) == Set([CallProfileScope.personal, .work]) else {
            throw APIError.decoding
        }
        return result
    }

    struct IncomingSettings: Codable {
        struct Business: Codable {
            var days: [Int]
            var opens: String
            var closes: String
            var travelMinutes: Int
        }
        var numberId: String
        var enabled: Bool
        var timeZone: String
        var cardIds: [String]
        var business: Business
    }
    struct IncomingSnapshot: Decodable {
        struct Number: Decodable { let id: String; let phoneNumber: String; let name: String }
        struct Card: Decodable { let id: String; let title: String; let body: String }
        struct Intake: Decodable {
            struct Fields: Decodable {
                let name: String?
                let phone: String?
                let callbackConfirmed: Bool?
                let address: String?
                let localDate: String?
                let localTime: String?
                let durationMinutes: Int?
                let language: String?
                let notes: String?
                let reviewed: Bool?
            }
            struct Turn: Decodable { let role: String; let text: String; let language: String? }
            let id: String
            let numberId: String
            let status: String
            let fields: Fields
            let missing: [String]
            let turns: [Turn]
            let outcome: String
            let updatedAt: String
            let notificationStatus: String?
            let timeZone: String?
        }
        let settings: [IncomingSettings]
        let numbers: [Number]
        let cards: [Card]
        let requests: [Intake]
        let runtimeEnabled: Bool
        let calendarConnected: Bool
        let templateText: String
        let model: String
        let voice: String
    }
    func incomingSecretary() async throws -> IncomingSnapshot {
        let data = try await request("/api/incoming-secretary", method: "GET", json: nil, authenticated: true)
        return try JSONDecoder().decode(IncomingSnapshot.self, from: data)
    }
    struct WorkCalendarStatus: Decodable {
        struct Calendar: Decodable { let id: String; let summary: String; let timeZone: String }
        let state: String
        let calendar: Calendar?
    }
    func workCalendarStatus(numberId: String) async throws -> WorkCalendarStatus {
        guard let id = numberId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) else { throw APIError.decoding }
        let data = try await request("/api/incoming-secretary/calendar/\(id)", method: "GET", json: nil, authenticated: true)
        return try JSONDecoder().decode(WorkCalendarStatus.self, from: data)
    }
    func saveIncomingSettings(_ settings: IncomingSettings) async throws {
        guard var payload = try JSONSerialization.jsonObject(with: JSONEncoder().encode(settings)) as? [String: Any] else {
            throw APIError.decoding
        }
        payload.removeValue(forKey: "numberId")
        _ = try await request("/api/incoming-secretary/settings/\(settings.numberId)", method: "PUT",
                              json: payload, authenticated: true)
    }

    /// Explicit owner action only; never called from a page load or retry.
    func connectProfileNumbers(choice: String) async throws {
        guard ["frames", "work", "both"].contains(choice) else { throw APIError.decoding }
        _ = try await request("/api/call-profiles/connect", method: "POST",
                              json: ["choice": choice], authenticated: true)
    }

    /// Compatibility for previously installed clients.
    func connectWorkNumber(numberId: String) async throws -> CallProfileNumber {
        struct Response: Decodable { let phoneNumber: CallProfileNumber }
        let data = try await request("/api/call-profiles/work-number", method: "POST",
                                     json: ["numberId": numberId], authenticated: true)
        let response = try JSONDecoder().decode(Response.self, from: data)
        guard response.phoneNumber.type == "work" else { throw APIError.decoding }
        return response.phoneNumber
    }

    struct KnowledgeCardItem {
        let id: String
        let cardType: String   // "project" | "company"
        let title: String
        let body: String
        let sortOrder: Int
        let profileScope: CallProfileScope
    }

    /// Fetches the signed-in user's static-context cards (projects + company /
    /// services). Server route `/api/cards` is user-scoped and returns them in
    /// priority order (sortOrder asc, then most recently updated).
    func knowledgeCards(profileScope: CallProfileScope = .personal) async throws -> [KnowledgeCardItem] {
        let data = try await request("/api/cards", method: "GET", json: nil, authenticated: true,
                                     queryItems: [URLQueryItem(name: "profile", value: profileScope.rawValue)])
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let arr = obj["cards"] as? [[String: Any]] else {
            throw APIError.decoding
        }
        let cards = arr.compactMap { Self.parseCard($0) }
        guard cards.count == arr.count, cards.allSatisfy({ $0.profileScope == profileScope }) else {
            throw APIError.decoding
        }
        return cards
    }

    /// Creates a new card. Returns the stored row.
    @discardableResult
    func createCard(cardType: String, title: String, body: String, sortOrder: Int, profileScope: CallProfileScope = .personal) async throws -> KnowledgeCardItem {
        let payload: [String: Any] = ["cardType": cardType, "title": title, "body": body, "sortOrder": sortOrder, "profileScope": profileScope.rawValue]
        let data = try await request("/api/cards", method: "POST", json: payload, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let card = obj["card"] as? [String: Any],
              let parsed = Self.parseCard(card) else {
            throw APIError.decoding
        }
        guard parsed.profileScope == profileScope else { throw APIError.decoding }
        return parsed
    }

    /// Updates one card. Returns the stored row.
    @discardableResult
    func updateCard(id: String, cardType: String, title: String, body: String, sortOrder: Int, profileScope: CallProfileScope? = nil) async throws -> KnowledgeCardItem {
        var payload: [String: Any] = ["cardType": cardType, "title": title, "body": body, "sortOrder": sortOrder]
        if let profileScope = profileScope { payload["profileScope"] = profileScope.rawValue }
        let data = try await request("/api/cards/\(id)", method: "PUT", json: payload, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let card = obj["card"] as? [String: Any],
              let parsed = Self.parseCard(card) else {
            throw APIError.decoding
        }
        if let profileScope = profileScope, parsed.profileScope != profileScope { throw APIError.decoding }
        return parsed
    }

    /// Deletes one card.
    func deleteCard(id: String) async throws {
        _ = try await request("/api/cards/\(id)", method: "DELETE", json: nil, authenticated: true)
    }

    private static func parseCard(_ item: [String: Any]) -> KnowledgeCardItem? {
        guard let id = item["id"] as? String,
              let cardType = item["cardType"] as? String,
              let title = item["title"] as? String,
              let body = item["body"] as? String else { return nil }
        let sortOrder = (item["sortOrder"] as? Int) ?? 0
        guard let scope = CallProfileScope(rawValue: item["profileScope"] as? String ?? "personal") else { return nil }
        return KnowledgeCardItem(id: id, cardType: cardType, title: title, body: body, sortOrder: sortOrder, profileScope: scope)
    }

    // MARK: - PREPARE stage (pre-call voice input)

    /// Transcribes one complete PREPARE utterance via the backend
    /// `/api/prepare/stt` (OpenAI gpt-4o-transcribe; auto language RU/EN/ES).
    /// Returns the recognized text (possibly empty when nothing was heard).
    /// Errors are honest server messages — no silent fallback to another STT.
    func prepareTranscribe(audio: Data, mimeType: String, language: String? = nil) async throws -> String {
        var body: [String: Any] = [
            "audio": audio.base64EncodedString(),
            "mimeType": mimeType,
        ]
        if let language { body["language"] = language }
        let data = try await request("/api/prepare/stt", method: "POST", json: body, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIError.decoding
        }
        return ((obj["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Extracts the user's instruction from a photo for the PREPARE conversation.
    func prepareImage(image: Data, mimeType: String = "image/jpeg") async throws -> String {
        let body: [String: Any] = [
            "image": image.base64EncodedString(),
            "mimeType": mimeType,
        ]
        let data = try await request("/api/prepare/image", method: "POST", json: body, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let text = obj["text"] as? String else {
            throw APIError.decoding
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: - Secretary tasks

    struct SecretaryTask: Equatable {
        struct TranscriptTurn: Equatable {
            let id: String
            let role: String
            let text: String
            let translation: String?
            let language: String?
        }

        let id: String
        let clientRequestId: String?
        let phoneNumber: String
        let instruction: String
        let status: String
        let mode: String?
        let outcome: String?
        let summary: String?
        let verifiedFacts: [String]
        let nextStep: String?
        let transcript: String?
        let transcriptTurns: [TranscriptTurn]
        let translationLanguage: String?
        let callId: String?
        let createdAt: Date?
        let updatedAt: Date?

        var isTerminal: Bool {
            ["completed", "failed", "cancelled", "canceled", "no_answer", "busy", "needs_action",
             "unknown", "ended", "hangup", "hung_up", "disconnected"]
                .contains(status.lowercased().replacingOccurrences(of: "-", with: "_"))
        }

        var isActiveLive: Bool { mode?.lowercased() == "live" && !isTerminal }
    }

    /// Loads only the signed-in user's Secretary tasks.
    func secretaryTasks() async throws -> [SecretaryTask] {
        let data = try await request("/api/secretary/tasks", method: "GET", json: nil, authenticated: true)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let items = obj["tasks"] as? [[String: Any]] else {
            throw APIError.decoding
        }
        var tasks: [SecretaryTask] = []
        for item in items {
            guard let task = Self.parseSecretaryTask(item) else { throw APIError.decoding }
            tasks.append(task)
        }
        return tasks
    }

    /// Explicitly creates/starts a task after the user reviews its confirmed goal.
    func createSecretaryTask(phoneNumber: String, instruction: String, confirmationToken: String,
                             voiceProvider: SecretaryVoiceProviderPreference, live: Bool = false,
                             clientRequestId: UUID? = nil,
                             translationLanguage: String? = nil,
                             secretaryNumberId: String? = nil,
                             secretaryBackendOrigin: String? = nil) async throws -> SecretaryTask {
        if let origin = secretaryBackendOrigin, origin != AppConfig.baseURL.absoluteString { throw SecretaryBackendMismatch() }
        var body: [String: Any] = [
            "phoneNumber": phoneNumber,
            "instruction": instruction,
            "confirmationToken": confirmationToken,
            "voiceProvider": voiceProvider.rawValue,
        ]
        if let secretaryNumberId { body["secretaryNumberId"] = secretaryNumberId }
        if live {
            guard let clientRequestId else { throw APIError.decoding }
            body["live"] = true
            body["clientRequestId"] = clientRequestId.uuidString
            if let translationLanguage, ["ru", "es"].contains(translationLanguage) {
                body["translationLanguage"] = translationLanguage
            }
        }
        let data = try await request("/api/secretary/tasks", method: "POST", json: body, authenticated: true)
        return try Self.secretaryTaskFromResponse(data)
    }

    func hangupSecretaryTask(id: String) async throws -> SecretaryTask {
        let pathId = try Self.secretaryTaskPathComponent(id)
        let data = try await request("/api/secretary/tasks/\(pathId)/hangup",
                                     method: "POST", json: [:], authenticated: true)
        return try Self.secretaryTaskFromResponse(data)
    }

    func cancelSecretaryTask(id: String) async throws -> SecretaryTask {
        let pathId = try Self.secretaryTaskPathComponent(id)
        let data = try await request("/api/secretary/tasks/\(pathId)/cancel",
                                     method: "POST", json: [:], authenticated: true)
        return try Self.secretaryTaskFromResponse(data)
    }

    func retrySecretaryTask(id: String) async throws -> SecretaryTask {
        let pathId = try Self.secretaryTaskPathComponent(id)
        let data = try await request("/api/secretary/tasks/\(pathId)/retry",
                                     method: "POST", json: [:], authenticated: true)
        return try Self.secretaryTaskFromResponse(data)
    }

    // MARK: - 038: owner whispers / answers to Katya

    /// What the owner sends to Katya. Audio is a short AAC/M4A clip that only the
    /// server's STT hears; it is never played to the other party.
    enum SecretaryOwnerInput: Equatable {
        case text(String)
        case audio(Data, mimeType: String)
        case skip
    }

    struct SecretaryOwnerDelivery: Equatable {
        let whisperId: String?
        let questionId: String?
        let outcome: String?
        let maskedText: String?
        let status: String?
    }

    /// `POST /api/secretary/tasks/:id/whisper` — a hint Katya uses in the call.
    func sendSecretaryWhisper(taskID: String, input: SecretaryOwnerInput) async throws -> SecretaryOwnerDelivery {
        guard input != .skip, let body = Self.ownerInputBody(input) else { throw APIError.decoding }
        let pathId = try Self.secretaryTaskPathComponent(taskID)
        let data = try await request("/api/secretary/tasks/\(pathId)/whisper", method: "POST",
                                     json: body, authenticated: true, timeout: 30)
        return try Self.ownerDelivery(data)
    }

    /// `POST /api/secretary/tasks/:id/owner-reply` — the answer to Katya's open question.
    func sendSecretaryOwnerReply(taskID: String, questionID: String,
                                 input: SecretaryOwnerInput) async throws -> SecretaryOwnerDelivery {
        guard !questionID.isEmpty, var body = Self.ownerInputBody(input) else { throw APIError.decoding }
        body["questionId"] = questionID
        let pathId = try Self.secretaryTaskPathComponent(taskID)
        let data = try await request("/api/secretary/tasks/\(pathId)/owner-reply", method: "POST",
                                     json: body, authenticated: true, timeout: 30)
        return try Self.ownerDelivery(data)
    }

    private static func ownerInputBody(_ input: SecretaryOwnerInput) -> [String: Any]? {
        switch input {
        case .text(let text):
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : ["text": trimmed]
        case .audio(let data, let mimeType):
            return data.isEmpty ? nil : ["audioBase64": data.base64EncodedString(), "mimeType": mimeType]
        case .skip:
            return ["action": "skip"]
        }
    }

    private static func ownerDelivery(_ data: Data) throws -> SecretaryOwnerDelivery {
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              obj["ok"] as? Bool == true else { throw APIError.decoding }
        return SecretaryOwnerDelivery(
            whisperId: obj["whisperId"] as? String,
            questionId: obj["questionId"] as? String,
            outcome: obj["outcome"] as? String,
            maskedText: obj["maskedText"] as? String,
            status: obj["status"] as? String)
    }

    private static func secretaryTaskPathComponent(_ id: String) throws -> String {
        let pathCharacters = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        guard let encoded = id.addingPercentEncoding(withAllowedCharacters: pathCharacters),
              !encoded.isEmpty else { throw APIError.decoding }
        return encoded
    }

    private static func secretaryTaskFromResponse(_ data: Data) throws -> SecretaryTask {
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let task = obj["task"] as? [String: Any],
              let parsed = parseSecretaryTask(task) else {
            throw APIError.decoding
        }
        return parsed
    }

    private static func parseSecretaryTask(_ item: [String: Any]) -> SecretaryTask? {
        guard let id = item["id"] as? String,
              let phoneNumber = item["phoneNumber"] as? String,
              let instruction = item["instruction"] as? String,
              let status = item["status"] as? String else { return nil }
        return SecretaryTask(
            id: id,
            clientRequestId: (item["clientRequestId"] as? String) ?? (item["client_request_id"] as? String),
            phoneNumber: phoneNumber,
            instruction: instruction,
            status: status,
            mode: item["mode"] as? String,
            outcome: item["outcome"] as? String,
            summary: item["summary"] as? String,
            verifiedFacts: (item["verifiedFacts"] as? [String]) ?? [],
            nextStep: item["nextStep"] as? String,
            transcript: item["transcript"] as? String,
            transcriptTurns: ((item["transcriptTurns"] as? [[String: Any]]) ?? []).compactMap { turn in
                guard let id = turn["id"] as? String,
                      let role = turn["role"] as? String,
                      let text = turn["text"] as? String else { return nil }
                return SecretaryTask.TranscriptTurn(
                    id: id, role: role, text: text,
                    translation: turn["translation"] as? String,
                    language: turn["language"] as? String)
            },
            translationLanguage: item["translationLanguage"] as? String,
            callId: item["callId"] as? String,
            createdAt: parseDate(item["createdAt"]),
            updatedAt: parseDate(item["updatedAt"])
        )
    }

    /// Requests cloned speech for one verified Copilot reply. Success is
    /// bounded MP3; failures are explicit JSON errors from the service.
    func copilotCloneSpeech(callSid: String, holdId: String, responseId: String,
                            text: String, provider: VoiceProviderPreference = .elevenlabs) async throws -> Data {
        let maxAudioBytes = 8 * 1024 * 1024
        guard let token = SessionStore.shared.token else { throw APIError.notAuthenticated }
        guard CallManager.copilotAvailable else {
            throw NSError(domain: "Copilot", code: 410,
                          userInfo: [NSLocalizedDescriptionKey: NSLocalizedString("copilot.disabled", comment: "")])
        }
        var req = URLRequest(url: AppConfig.baseURL.appendingPathComponent("/api/copilot/clone-speech"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "callSid": callSid, "holdId": holdId, "responseId": responseId, "text": text,
            "provider": provider.rawValue,
        ])

        let (bytes, response) = try await session.bytes(for: req)
        guard let http = response as? HTTPURLResponse else { throw APIError.decoding }
        if !(200..<300).contains(http.statusCode) {
            var body = Data()
            for try await byte in bytes {
                guard body.count < 16 * 1024 else { break }
                body.append(byte)
            }
            let message = ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any])?["error"] as? String ?? ""
            throw APIError.http(http.statusCode, message)
        }
        guard http.mimeType?.lowercased() == "audio/mpeg",
              http.expectedContentLength < 0 || http.expectedContentLength <= Int64(maxAudioBytes) else {
            throw APIError.decoding
        }
        var audio = Data()
        if http.expectedContentLength > 0 {
            audio.reserveCapacity(Int(http.expectedContentLength))
        }
        for try await byte in bytes {
            guard audio.count < maxAudioBytes else { throw APIError.decoding }
            audio.append(byte)
        }
        guard !audio.isEmpty else { throw APIError.decoding }
        return audio
    }

    // MARK: - Core request

    /// A URL path and its query must stay separate: appendingPathComponent
    /// encodes "?" as %3F instead of creating a query, which produces a 404.
    /// Internal visibility lets XCTest verify actual Foundation URL behavior.
    static func requestURL(_ path: String, queryItems: [URLQueryItem] = []) throws -> URL {
        guard !path.contains("?"), !path.contains("#"),
              var components = URLComponents(url: AppConfig.baseURL.appendingPathComponent(path),
                                             resolvingAgainstBaseURL: false) else {
            throw APIError.decoding
        }
        components.queryItems = queryItems.isEmpty ? nil : queryItems
        guard let url = components.url else { throw APIError.decoding }
        return url
    }

    /// PCM arrives incrementally; no buffering of a whole sentence/audio file here.
    /// The ElevenLabs key is NEVER sent to or stored on the phone.
    func streamChatSpeech(conversationId: String, messageId: String, requestId: UUID,
                          offset: Int, length: Int,
                          chunk: @escaping (Data) async throws -> Void) async throws {
        var req = URLRequest(url: try Self.requestURL("/api/chat-v1/conversations/\(conversationId)/messages/\(messageId)/speech"))
        req.httpMethod = "POST"; req.timeoutInterval = 35
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/octet-stream", forHTTPHeaderField: "Accept")
        guard let token = tokenProvider() else { throw APIError.notAuthenticated }
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "requestId": requestId.uuidString, "offset": offset, "length": length,
        ])
        func check(_ response: URLResponse, data: Data = Data()) throws {
            guard let http = response as? HTTPURLResponse else { throw APIError.decoding }
            guard (200..<300).contains(http.statusCode) else {
                let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
                throw APIError.http(http.statusCode, value?["error"] as? String ?? "CHAT_SPEECH_UNAVAILABLE")
            }
            guard http.value(forHTTPHeaderField: "X-Voice-Format") == "pcm_s16le_24000_mono" else { throw APIError.decoding }
        }
        if let transport {
            let (data, response) = try await transport(req)
            try check(response, data: data); try Task.checkCancellation()
            try await chunk(data)
            return
        }
        let (bytes, response) = try await session.bytes(for: req)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            var errorData = Data()
            for try await byte in bytes {
                errorData.append(byte)
                if errorData.count >= 2048 { break }
            }
            try check(response, data: errorData); return
        }
        try check(response)
        var block = Data()
        for try await byte in bytes {
            try Task.checkCancellation()
            block.append(byte)
            if block.count >= 1024 { try await chunk(block); block.removeAll(keepingCapacity: true) }
        }
        try Task.checkCancellation()
        if !block.isEmpty { try await chunk(block) }
    }

    func request(_ path: String, method: String, json: [String: Any]?, authenticated: Bool,
                         queryItems: [URLQueryItem] = [], timeout: TimeInterval = 60) async throws -> Data {
        var req = URLRequest(url: try Self.requestURL(path, queryItems: queryItems))
        req.timeoutInterval = timeout
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")

        if let json = json {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            // Base64 spreadsheet uploads must fit the dedicated 14 MiB parser:
            // escaping "/" can otherwise double an adversarial 10 MiB payload.
            req.httpBody = try JSONSerialization.data(withJSONObject: json, options: [.withoutEscapingSlashes])
        }

        if authenticated {
            guard let token = tokenProvider() else { throw APIError.notAuthenticated }
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        let (data, response): (Data, URLResponse)
        if let transport = transport {
            (data, response) = try await transport(req)
        } else {
            (data, response) = try await session.data(for: req)
        }
        guard let http = response as? HTTPURLResponse else { throw APIError.decoding }
        guard (200..<300).contains(http.statusCode) else {
            var message = ""
            if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if path == "/api/secretary/tasks", method == "POST", http.statusCode == 403,
                   (obj["code"] as? String == "SECRETARY_CONFIRMATION_REQUIRED" ||
                    obj["error"] as? String == "Confirm this Secretary assignment in Prepare before starting the call.") {
                    // The exact legacy response supports older servers. Other
                    // 403s must never unlock a possibly-started request.
                    throw APIError.secretaryConfirmationRequired
                }
                if path.hasPrefix("/api/secretary/tasks/"), http.statusCode == 422,
                   obj["code"] as? String == "SENSITIVE_SECRET_BLOCKED" {
                    throw APIError.secretarySensitiveSecretBlocked
                }
                if path == "/api/secretary/tasks", http.statusCode == 429,
                   obj["code"] as? String == "SECRETARY_COOLDOWN" {
                    throw APIError.secretaryCooldown(max(1, obj["retryAfterSeconds"] as? Int ?? 1))
                }
                if path.hasSuffix("/confirm-plan"),
                   let code = obj["code"] as? String,
                   ["PLAN_STALE", "PLAN_CHANGED"].contains(code) {
                    message = code
                } else if path.hasPrefix("/api/settings/hint-provider") {
                    // 018: refusals are keyed by `code`; never surface free text.
                    message = (obj["code"] as? String) ?? (obj["error"] as? String) ?? ""
                } else {
                    message = (obj["error"] as? String) ?? ""
                }
            }
            throw APIError.http(http.statusCode, message)
        }
        return data
    }
}
