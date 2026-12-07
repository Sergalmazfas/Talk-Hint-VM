import Foundation

enum TranslatorVoicePreference: String {
    case male
    case female
}

enum TranslatorPlaybackPreference: String {
    case voice
    case text
}

/// Which voice the chat header orb represents. Stored locally only; Agata is the default.
enum ChatVoicePersona: String, CaseIterable {
    case agata
    case hintFox

    /// Caption under the header orb (a name, not translated).
    var displayName: String { self == .agata ? "Agata" : "HintFox" }
}

enum VoiceProviderPreference: String, Codable {
    case elevenlabs
    case cartesia
}

/// Independent of the cloned-voice setting used by Translator and Copilot.
enum SecretaryVoiceProviderPreference: String, Codable, CaseIterable {
    case openai
    case retell
    case elevenlabs
    case cartesia

    var displayName: String {
        switch self {
        case .openai: return "OpenAI"
        case .retell: return "Retell + TalkHint Engine"
        case .elevenlabs: return "ElevenLabs"
        case .cartesia: return "Cartesia"
        }
    }
}

/// Holds the authenticated session (Bearer token + user id) used for all
/// backend calls. The token is stored in the Keychain; the user id (not
/// sensitive) in UserDefaults.
final class SessionStore {
    static let shared = SessionStore()
    private let credentials = SessionCredentials()

    // One-shot, memory-only Prepare handoff. Never reused for a later goal/call.
    struct HintOpening {
        let english: String
        let translation: String
        let goal: String
        let createdAt: Date
    }
    private var pendingHintOpening: HintOpening?

    func stageHintOpening(english: String, translation: String?, goal: String) {
        pendingHintOpening = HintOpening(english: english, translation: translation ?? "",
                                         goal: goal, createdAt: Date())
    }

    func takeHintOpening() -> HintOpening? {
        let opening = peekHintOpening()
        pendingHintOpening = nil
        return opening
    }

    func peekHintOpening() -> HintOpening? {
        let opening = pendingHintOpening
        guard let opening = opening, opening.goal == callGoal,
              Date().timeIntervalSince(opening.createdAt) < 15 * 60 else { return nil }
        return opening
    }

    /// 025: the saved Hint plan the owner chose, held in RAM until the ordinary call tap.
    /// Valid only while the live goal is still that plan's goal; never persisted, never dials.
    private var chosenHintPlan: SelectedHintPlan?
    /// 027: true when the live goal was set ONLY by the chosen plan (not an independent goal).
    private var chosenPlanOwnsGoal = false
    /// 027: the explicit "Use for the next call" asked the dialer to show the plan's own
    /// structured targetPhone. `serial` grows per pick so each call screen applies it once.
    struct HintDialRequest: Equatable { let serial: Int; let phone: String }
    private var hintDialRequest: HintDialRequest?
    private var hintDialSerial = 0
    /// 027: posted after an explicit pick; observers only refresh UI, never dial.
    static let chosenHintPlanDidChange = Notification.Name("talkhint.chosenHintPlanDidChange")

    func chooseHintPlan(_ plan: SelectedHintPlan?) {
        chosenHintPlan = plan
        hintDialRequest = nil
        chosenPlanOwnsGoal = false
        if let plan {
            chosenPlanOwnsGoal = callGoal != plan.goal
            callGoal = plan.goal
        }
    }

    /// 027: the owner's explicit "Use for the next call" from the saved-plans list. Holds the
    /// exact plan, sets its goal and asks the dialer to show ITS targetPhone (only the
    /// structured E.164 field; nothing from chat text, facts or the profile). Not a call.
    func useHintPlanForNextCall(_ plan: SelectedHintPlan) {
        chooseHintPlan(plan)
        if let phone = plan.targetPhone, PrepareHintPlanRef.isE164(phone) {
            hintDialSerial += 1
            hintDialRequest = HintDialRequest(serial: hintDialSerial, phone: phone)
        }
        NotificationCenter.default.post(name: Self.chosenHintPlanDidChange, object: self)
    }

    /// 027: the pending dialer number newer than `serial`, while that plan is still held.
    func pendingHintDial(after serial: Int) -> HintDialRequest? {
        guard let request = hintDialRequest, request.serial > serial,
              let plan = peekChosenHintPlan(), plan.targetPhone == request.phone else { return nil }
        return request
    }

    /// 027: the call's To is (now) `number` (E.164, nil while incomplete). A plan bound to
    /// another number is released, and a goal that came only from it goes with it — it never
    /// moves to a foreign number. An independent goal and an unbound (no targetPhone) plan stay.
    func releaseChosenHintPlan(unlessBoundTo number: String?) {
        guard let plan = chosenHintPlan, let phone = plan.targetPhone, phone != number else { return }
        let ownsGoal = chosenPlanOwnsGoal
        chosenHintPlan = nil
        hintDialRequest = nil
        chosenPlanOwnsGoal = false
        if ownsGoal && callGoal == plan.goal { callGoal = "" }
        HintCallLaunch.logPlan("plan.targetMismatch")
    }

    func peekChosenHintPlan() -> SelectedHintPlan? {
        guard let plan = chosenHintPlan, plan.goal == callGoal else { return nil }
        return plan
    }

    private let tokenKey = "talkhint.session.token"
    private let legacyPendingSecretaryCallKey = "talkhint.secretary.pending.call"
    private let userIdKey = "talkhint.user.id"
    private let emailKey = "talkhint.user.email"
    private let activeNumberIdKey = "talkhint.active.number.id"
    private let activeModeKey = "talkhint.assistant.mode"
    private let languageKey = "talkhint.assistant.language"
    private let secretaryTranslationLanguageKey = "talkhint.secretary.translation.language"
    private let copilotLanguageKey = "talkhint.copilot.language"
    private let callModeKey = "talkhint.user.call.mode"
    private let callGoalKey = "talkhint.assistant.goal"
    private let activePromptIdKey = "talkhint.assistant.prompt.id"
    private let userContextKey = "talkhint.user.context"
    private let translatorVoiceKey = "talkhint.translator.voice"
    private let translatorPlaybackKey = "talkhint.translator.playback"
    private let voiceProviderKey = "talkhint.voice.provider"
    private let secretaryVoiceProviderKey = "talkhint.secretary.voice.provider.v2"
    private let chatVoicePersonaKey = "talkhint.chat.voice.persona"

    /// Built-in assistant modes mirrored from the backend (`BUILTIN_MODES` in
    /// server/websocket.ts). Selecting one sends `set_mode` over the /ui socket.
    static let availableModes: [(id: String, name: String)] = [
        ("universal", NSLocalizedString("mode.universal", comment: "")),
        ("massage", NSLocalizedString("mode.massage", comment: "")),
        ("dispatcher", NSLocalizedString("mode.dispatcher", comment: "")),
    ]

    /// Languages the live assistant accepts for translations (server only honors
    /// "ru" / "es" on `set_language`).
    static let availableLanguages: [(code: String, name: String)] = [
        ("ru", "Русский"),
        ("es", "Español"),
    ]

    private init() {}

    struct SecretaryCallDraft: Codable {
        let instruction: String
        let confirmationToken: String
        let clientRequestId: UUID
        var voiceProvider: SecretaryVoiceProviderPreference
        var phoneNumber: String?
        var requestAttempted: Bool
        // Optional for backward-compatible Keychain decoding.
        var confirmationRejected: Bool? = nil
        var secretaryNumberId: String? = nil
        var secretaryBackendOrigin: String? = nil
        // Added for owner/environment isolation. Optional for legacy Keychain
        // decoding; unscoped legacy storage is discarded rather than replayed.
        var ownerId: String? = nil
        var environmentOrigin: String? = nil

        var needsPreparation: Bool {
            // Never discard an ambiguous attempt merely because its token
            // expired: the same request ID must first recover the server task.
            confirmationRejected == true || (!requestAttempted && !hasFreshConfirmation)
        }

        var hasFreshConfirmation: Bool {
            // UI freshness only, NOT authorization. The server still verifies
            // the signature, owner and exact instruction before any dial.
            let parts = confirmationToken.split(separator: ".", omittingEmptySubsequences: false)
            guard parts.count == 2 else { return false }
            var payload = String(parts[0]).replacingOccurrences(of: "-", with: "+")
                .replacingOccurrences(of: "_", with: "/")
            payload += String(repeating: "=", count: (4 - payload.count % 4) % 4)
            guard let data = Data(base64Encoded: payload),
                  let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let issuedAt = body["issuedAt"] as? Double,
                  body["instruction"] as? String == instruction.trimmingCharacters(in: .whitespacesAndNewlines)
            else { return false }
            let age = Date().timeIntervalSince1970 * 1000 - issuedAt
            return age >= 0 && age <= 15 * 60_000
        }
    }

    var token: String? { credentials.token }
    var userId: String? { credentials.userId }
    var email: String? { credentials.email }
    var isLoggedIn: Bool { token != nil }

    var pendingSecretaryCall: SecretaryCallDraft? {
        guard let stored = Keychain.get(pendingSecretaryCallKey),
              let data = Data(base64Encoded: stored),
              let draft = try? JSONDecoder().decode(SecretaryCallDraft.self, from: data) else {
            // Legacy global drafts have no trustworthy owner/environment scope.
            // Discard rather than risk replaying a task into another account.
            Keychain.delete(legacyPendingSecretaryCallKey)
            return nil
        }
        guard draft.ownerId == userId,
              draft.environmentOrigin == AppConfig.baseURL.absoluteString else {
            Keychain.delete(pendingSecretaryCallKey)
            return nil
        }
        return draft
    }

    @discardableResult
    func savePendingSecretaryCall(_ draft: SecretaryCallDraft) -> Bool {
        guard draft.ownerId == userId,
              draft.environmentOrigin == AppConfig.baseURL.absoluteString,
              let data = try? JSONEncoder().encode(draft) else { return false }
        return Keychain.set(data.base64EncodedString(), for: pendingSecretaryCallKey)
    }

    func clearPendingSecretaryCall() {
        Keychain.delete(pendingSecretaryCallKey)
        Keychain.delete(legacyPendingSecretaryCallKey)
    }

    private var pendingSecretaryCallKey: String {
        Self.pendingSecretaryCallStorageKey(
            ownerId: userId,
            backendOrigin: AppConfig.baseURL.absoluteString)
    }

    static func pendingSecretaryCallStorageKey(ownerId: String?, backendOrigin: String) -> String {
        let owner = ownerId ?? "signed-out"
        let origin = backendOrigin
            .replacingOccurrences(of: ":", with: "_")
            .replacingOccurrences(of: "/", with: "_")
        return "talkhint.secretary.pending.call.\(owner).\(origin)"
    }

    /// The phone number the user has chosen as their active line. The backend has
    /// no per-user "active number" field, so this selection is stored locally and
    /// shared between the Numbers and Account tabs.
    var activeNumberId: String? {
        get { UserDefaults.standard.string(forKey: activeNumberIdKey) }
        set {
            if let value = newValue {
                UserDefaults.standard.set(value, forKey: activeNumberIdKey)
            } else {
                UserDefaults.standard.removeObject(forKey: activeNumberIdKey)
            }
        }
    }

    /// The built-in assistant mode applied to live calls (`set_mode`). Defaults
    /// to "universal" to match the backend default.
    var activeMode: String {
        get { UserDefaults.standard.string(forKey: activeModeKey) ?? "universal" }
        set { UserDefaults.standard.set(newValue, forKey: activeModeKey) }
    }

    /// The native language used for translations/hints (`set_language`). Server
    /// only honors "ru" / "es"; defaults to "ru".
    var language: String {
        get { UserDefaults.standard.string(forKey: languageKey) ?? "ru" }
        set { UserDefaults.standard.set(newValue, forKey: languageKey) }
    }

    /// Subtitle target language for Secretary calls. Kept separate from Hint's
    /// existing language setting so Secretary defaults and selections cannot
    /// change Hint behavior.
    var secretaryTranslationLanguage: String {
        get {
            if let stored = UserDefaults.standard.string(forKey: secretaryTranslationLanguageKey),
               ["ru", "es"].contains(stored) {
                return stored
            }
            let appLanguage = Bundle.main.preferredLocalizations.first
                ?? Locale.preferredLanguages.first
                ?? "ru"
            let code = appLanguage.lowercased()
            return code.hasPrefix("es") ? "es" : "ru"
        }
        set {
            UserDefaults.standard.set(newValue == "es" ? "es" : "ru",
                                      forKey: secretaryTranslationLanguageKey)
        }
    }

    /// Copilot's owner-facing translation language. Kept separate from the
    /// Hint language so selecting Copilot never changes live Hint behavior.
    var copilotLanguage: String {
        get {
            let value = UserDefaults.standard.string(forKey: copilotLanguageKey) ?? "ru"
            return ["ru", "es", "uk", "kk"].contains(value) ? value : "ru"
        }
        set {
            let value = ["ru", "es", "uk", "kk"].contains(newValue) ? newValue : "ru"
            UserDefaults.standard.set(value, forKey: copilotLanguageKey)
        }
    }

    /// Voice representing the Owner in Translator calls. Invalid or missing
    /// persisted values fail safely to the existing production voice.
    var translatorVoice: TranslatorVoicePreference {
        get {
            guard let raw = UserDefaults.standard.string(forKey: translatorVoiceKey),
                  let value = TranslatorVoicePreference(rawValue: raw) else { return .female }
            return value
        }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: translatorVoiceKey) }
    }

    /// Chat header voice. Invalid or missing values fall back to Agata.
    var chatVoicePersona: ChatVoicePersona {
        get {
            guard let raw = UserDefaults.standard.string(forKey: chatVoicePersonaKey),
                  let value = ChatVoicePersona(rawValue: raw) else { return .agata }
            return value
        }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: chatVoicePersonaKey) }
    }

    /// How Guest translations are delivered to the Owner. Invalid or missing
    /// persisted values preserve the existing voice playback behavior.
    var translatorPlayback: TranslatorPlaybackPreference {
        get {
            guard let raw = UserDefaults.standard.string(forKey: translatorPlaybackKey),
                  let value = TranslatorPlaybackPreference(rawValue: raw) else { return .voice }
            return value
        }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: translatorPlaybackKey) }
    }

    /// Provider used only for the owner's cloned English speech in Translator
    /// and on deliberate Copilot card taps. Keep existing ElevenLabs behavior
    /// when the setting is missing or corrupt.
    var voiceProvider: VoiceProviderPreference {
        get {
            guard let raw = UserDefaults.standard.string(forKey: voiceProviderKey),
                  let value = VoiceProviderPreference(rawValue: raw) else { return .elevenlabs }
            return value
        }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: voiceProviderKey) }
    }

    /// No migration from the shared clone preference: new Secretary calls default
    /// to OpenAI, while Codable preserves providers on already persisted drafts.
    /// Owner + backend scoped: a Dev selection must never leak into a production build.
    private var secretaryNumberKey: String {
        "talkhint.secretary.number.\(userId ?? "signed-out").\(AppConfig.baseURL.absoluteString)"
    }
    var secretaryOutgoingNumberId: String? {
        get { UserDefaults.standard.string(forKey: secretaryNumberKey) }
        set {
            if let newValue { UserDefaults.standard.set(newValue, forKey: secretaryNumberKey) }
            else { UserDefaults.standard.removeObject(forKey: secretaryNumberKey) }
        }
    }
    /// 018: last hint provider the SERVER confirmed for this owner + backend.
    /// Written only after a successful GET/POST; missing = DeepHint (old path).
    /// Never written for a signed-out session, never shared across backends.
    private var hintProviderKey: String? {
        guard let userId, !userId.isEmpty else { return nil }
        return "talkhint.hint.provider.\(userId).\(AppConfig.baseURL.absoluteString)"
    }
    var confirmedHintProvider: HintProvider {
        get {
            guard let key = hintProviderKey,
                  let raw = UserDefaults.standard.string(forKey: key) else { return .deepHint }
            return HintProvider(rawValue: raw) ?? .deepHint
        }
        set {
            guard let key = hintProviderKey else { return }
            if newValue == .deepHint { UserDefaults.standard.removeObject(forKey: key) }
            else { UserDefaults.standard.set(newValue.rawValue, forKey: key) }
        }
    }
    /// 019: how the confirmed selection is started (nil = legacy DeepHint path,
    /// 1 = 018 LiveHint start, 2 = shared pipeline start). Same per-user,
    /// per-backend key space as `confirmedHintProvider`.
    var confirmedHintLaunchPlan: HintLaunchPlan {
        get {
            let provider = confirmedHintProvider
            guard let key = hintProviderKey.map({ $0 + ".contract" }) else { return .legacyDeepHint }
            let stored = UserDefaults.standard.object(forKey: key) as? Int
            let version: Int? = stored == 2 ? 2 : (provider == .liveHint ? 1 : nil)
            let plan = HintLaunchPlan(provider: provider, contractVersion: version)
            return plan.requiresStart ? plan : .legacyDeepHint
        }
        set {
            confirmedHintProvider = newValue.provider
            guard let key = hintProviderKey.map({ $0 + ".contract" }) else { return }
            if newValue.contractVersion == 2 { UserDefaults.standard.set(2, forKey: key) }
            else { UserDefaults.standard.removeObject(forKey: key) }
        }
    }
    var secretaryVoiceProvider: SecretaryVoiceProviderPreference {
        get {
            // Versioned preference intentionally migrates the former GPT-only default.
            if let raw = UserDefaults.standard.string(forKey: secretaryVoiceProviderKey),
               let value = SecretaryVoiceProviderPreference(rawValue: raw),
               value == .openai || value == .retell { return value }
            return .retell
        }
        set {
            guard newValue == .openai || newValue == .retell else { return }
            UserDefaults.standard.set(newValue.rawValue, forKey: secretaryVoiceProviderKey)
        }
    }

    /// How incoming calls are handled, persisted to the backend via
    /// `POST /api/user/call-mode` (enum live / forwarding / training). The
    /// backend exposes no GET for it, so this local copy is the display source
    /// of truth and is kept in sync on every successful update. Defaults to
    /// "live" to match the backend default.
    var callMode: String {
        get { UserDefaults.standard.string(forKey: callModeKey) ?? "live" }
        set { UserDefaults.standard.set(newValue, forKey: callModeKey) }
    }

    /// The call goal sent to the live assistant (`set_goal`). Empty string means
    /// no goal is set.
    var callGoal: String {
        get { UserDefaults.standard.string(forKey: callGoalKey) ?? "" }
        set {
            if newValue != callGoal || newValue.isEmpty { pendingHintOpening = nil }
            UserDefaults.standard.set(newValue, forKey: callGoalKey)
        }
    }

    /// The user's "My Context" free-text block, persisted on the backend
    /// (`/api/user/context`) and injected into every live hint. This local copy
    /// is the display source of truth and is refreshed from the backend when the
    /// Assistant tab appears. Empty string means no context is set.
    var userContext: String {
        get { UserDefaults.standard.string(forKey: userContextKey) ?? "" }
        set { UserDefaults.standard.set(newValue, forKey: userContextKey) }
    }

    /// The user prompt the user marked active. Tracked locally so the Assistant
    /// tab can show a checkmark; the backend persists `isActive` per prompt.
    var activePromptId: String? {
        get { UserDefaults.standard.string(forKey: activePromptIdKey) }
        set {
            if let value = newValue {
                UserDefaults.standard.set(value, forKey: activePromptIdKey)
            } else {
                UserDefaults.standard.removeObject(forKey: activePromptIdKey)
            }
        }
    }

    @discardableResult
    func save(token: String, userId: String, email: String) -> Bool {
        credentials.save(token: token, userId: userId, email: email)
    }

    func clear() {
        pendingHintOpening = nil
        Keychain.delete(tokenKey)
        clearPendingSecretaryCall()
        UserDefaults.standard.removeObject(forKey: userIdKey)
        UserDefaults.standard.removeObject(forKey: emailKey)
        UserDefaults.standard.removeObject(forKey: activeNumberIdKey)
        UserDefaults.standard.removeObject(forKey: activeModeKey)
        UserDefaults.standard.removeObject(forKey: languageKey)
        UserDefaults.standard.removeObject(forKey: secretaryTranslationLanguageKey)
        UserDefaults.standard.removeObject(forKey: copilotLanguageKey)
        UserDefaults.standard.removeObject(forKey: callModeKey)
        UserDefaults.standard.removeObject(forKey: callGoalKey)
        UserDefaults.standard.removeObject(forKey: activePromptIdKey)
        UserDefaults.standard.removeObject(forKey: userContextKey)
        UserDefaults.standard.removeObject(forKey: translatorVoiceKey)
        UserDefaults.standard.removeObject(forKey: translatorPlaybackKey)
        UserDefaults.standard.removeObject(forKey: voiceProviderKey)
        UserDefaults.standard.removeObject(forKey: secretaryVoiceProviderKey)
        UserDefaults.standard.removeObject(forKey: chatVoicePersonaKey)
    }
}
