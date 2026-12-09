import Foundation
import os

/// Hint-call suggestion engine.
///
/// 018: DeepHint (Deepgram + server model) is the default and keeps the old
/// call path untouched; LiveHint was a separate Dev-only server branch.
/// 019: both engines may run through ONE shared server pipeline (contract v2)
/// that differs only in the model. The wire id `liveHint` stays for 018
/// compatibility; the user-facing name is "RealHint". The phone never holds
/// provider keys and never opens a new audio/network path for either engine.
/// 033: KatHint (`katHint`) is a third engine of the same contract v2 shared
/// pipeline; it is offered only when a v2 server lists it.
enum HintProvider: String, CaseIterable {
    case deepHint
    case liveHint
    case katHint

    var displayName: String {
        switch self {
        case .deepHint: return "DeepHint"
        case .liveHint: return "RealHint"
        case .katHint: return "KatHint"
        }
    }
}

/// How an outgoing Hint call is started for the confirmed selection.
/// `contractVersion == nil` is the untouched legacy DeepHint path (no /start);
/// `1` is the 018 Dev LiveHint start; `2` is the 019 shared pipeline start
/// that is required before EVERY call, DeepHint included.
struct HintLaunchPlan: Equatable {
    let provider: HintProvider
    let contractVersion: Int?

    static let legacyDeepHint = HintLaunchPlan(provider: .deepHint, contractVersion: nil)

    /// Whether the tap must be accepted by `/start` before the ordinary call.
    var requiresStart: Bool { contractVersion == 2 || (contractVersion == 1 && provider == .liveHint) }
}

/// `GET /api/settings/hint-provider` — contract v1 (018) or v2 (019).
struct HintProviderSettings: Equatable {
    /// 018 contract (kept for an existing 018 Dev server).
    static let supportedContractVersion = 1
    static let supportedEnvironment = "development"
    /// 019 shared pipeline contract.
    static let sharedContractVersion = 2
    static let sharedEnvironments: Set<String> = ["development", "production"]
    static let sharedBudgetScopes: Set<String> = ["hint-eager-dev-15", "voiceMonthly"]

    let provider: HintProvider
    let providers: [HintProvider]
    let environment: String?
    let contractVersion: Int?
    let liveHintAvailable: Bool
    let unavailableReason: String?
    var ownerPilot: Bool = false
    var sharedHintAvailable: Bool = false
    var requiresHintRevisions: Bool = false
    var budgetScope: String? = nil
    /// 033: `katHintAvailable` from a v2 server (missing = false).
    var katHintAvailable: Bool = false
    /// The server answered with an unknown provider id (never trusted).
    var unknownProvider: Bool = false

    /// 018: only an exact Dev v1 server may expose LiveHint.
    var isSupportedContract: Bool {
        environment == Self.supportedEnvironment && contractVersion == Self.supportedContractVersion
    }

    /// 019: v2 on Dev, or on production ONLY with the owner pilot flag. The
    /// server checks the single owner and its own flags; the phone fails closed
    /// on anything it does not recognise. HintFox capability is never consulted.
    var isSharedContract: Bool {
        guard contractVersion == Self.sharedContractVersion, !unknownProvider,
              let environment, Self.sharedEnvironments.contains(environment),
              requiresHintRevisions,
              providers.contains(.deepHint), providers.contains(.liveHint),
              let budgetScope, Self.sharedBudgetScopes.contains(budgetScope) else { return false }
        return environment != "production" || ownerPilot
    }

    var canActivateLiveHint: Bool {
        if isSharedContract { return liveHintAvailable }
        return isSupportedContract && liveHintAvailable && providers.contains(.liveHint)
    }

    /// 033: KatHint exists only on the v2 shared pipeline, when the server
    /// lists it and says it is available.
    var canActivateKatHint: Bool {
        isSharedContract && katHintAvailable && providers.contains(.katHint)
    }

    /// 033: a stored KatHint is honoured only by a v2 server that lists it;
    /// otherwise the phone falls back to DeepHint.
    var offersKatHint: Bool { isSharedContract && providers.contains(.katHint) }

    /// The selection the phone may act on. A stored LiveHint on an unsupported
    /// server is never treated as active.
    var effectiveProvider: HintProvider { launchPlan.provider }

    /// What a call tap does for this server answer.
    ///  - v2: a selected RealHint always goes through `/start` (a refusal is
    ///    shown, never swapped for DeepHint); DeepHint uses the shared
    ///    pipeline only when the server offers it, otherwise the legacy path.
    ///  - v1 (018 Dev): LiveHint needs its own start; DeepHint is legacy.
    ///  - anything else: legacy DeepHint, no paid trial start.
    var launchPlan: HintLaunchPlan {
        if isSharedContract {
            if provider == .liveHint { return HintLaunchPlan(provider: .liveHint, contractVersion: 2) }
            if provider == .katHint, offersKatHint { return HintLaunchPlan(provider: .katHint, contractVersion: 2) }
            return sharedHintAvailable ? HintLaunchPlan(provider: .deepHint, contractVersion: 2) : .legacyDeepHint
        }
        if isSupportedContract, provider == .liveHint, !unknownProvider {
            return HintLaunchPlan(provider: .liveHint, contractVersion: 1)
        }
        return .legacyDeepHint
    }

    static func parse(_ data: Data) throws -> HintProviderSettings {
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw HintProviderError.decoding
        }
        let rawProvider = obj["provider"] as? String
        let provider = rawProvider.flatMap(HintProvider.init(rawValue:)) ?? .deepHint
        let providers = ((obj["providers"] as? [String]) ?? []).compactMap(HintProvider.init(rawValue:))
        func bool(_ key: String) -> Bool {
            guard let n = obj[key] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return false }
            return n.boolValue
        }
        var settings = HintProviderSettings(
            provider: provider,
            providers: providers.isEmpty ? [.deepHint] : providers,
            environment: obj["environment"] as? String,
            contractVersion: (obj["contractVersion"] as? NSNumber)?.intValue,
            liveHintAvailable: bool("liveHintAvailable"),
            unavailableReason: obj["unavailableReason"] as? String)
        settings.ownerPilot = bool("ownerPilot")
        settings.sharedHintAvailable = bool("sharedHintAvailable")
        settings.requiresHintRevisions = bool("requiresHintRevisions")
        settings.budgetScope = obj["budgetScope"] as? String
        settings.katHintAvailable = bool("katHintAvailable")
        settings.unknownProvider = rawProvider != nil && HintProvider(rawValue: rawProvider!) == nil
        return settings
    }
}

/// Server refusals for the hint-provider routes, keyed by the JSON `code`.
enum HintProviderError: Error, Equatable {
    case signInRequired                 // 401
    case ownerOnly                      // 403 OWNER_ONLY
    case devOnly                        // 404 LIVEHINT_DEV_ONLY / old server
    case contractRequired               // 404 HINT_CONTRACT_REQUIRED
    case invalidProvider                // 400 INVALID_HINT_PROVIDER
    case storageUnavailable             // 503 HINT_PROVIDER_STORAGE_UNAVAILABLE
    case validationFailed               // 503 LIVEHINT_VALIDATION_FAILED
    case startPending                   // 409 HINT_PROVIDER_START_PENDING
    case eagerDisabled                  // 503 HINT_EAGER_DISABLED
    case testBudgetBlocked              // 503 HINT_TEST_BUDGET_BLOCKED / LIVEHINT_TEST_BUDGET_BLOCKED
    case voiceMonthlyLimit              // 429 VOICE_MONTHLY_LIMIT_REACHED
    case unsupportedContract            // 200 with an unknown version/environment/provider
    case server(Int, String)
    case transport
    case decoding

    static func from(_ error: Error) -> HintProviderError {
        if let own = error as? HintProviderError { return own }
        if let api = error as? APIError {
            switch api {
            case .notAuthenticated: return .signInRequired
            case .decoding: return .decoding
            case .http(let status, let code): return from(status: status, code: code)
            default: return .server(0, "")
            }
        }
        return .transport
    }

    static func from(status: Int, code: String) -> HintProviderError {
        switch (status, code) {
        case (401, _): return .signInRequired
        case (403, _): return .ownerOnly
        case (404, "HINT_CONTRACT_REQUIRED"): return .contractRequired
        case (404, _): return .devOnly
        case (400, "INVALID_HINT_PROVIDER"): return .invalidProvider
        case (409, "HINT_PROVIDER_START_PENDING"): return .startPending
        case (429, "VOICE_MONTHLY_LIMIT_REACHED"): return .voiceMonthlyLimit
        case (_, "LIVEHINT_VALIDATION_FAILED"): return .validationFailed
        case (_, "HINT_EAGER_DISABLED"): return .eagerDisabled
        case (_, "HINT_TEST_BUDGET_BLOCKED"), (_, "LIVEHINT_TEST_BUDGET_BLOCKED"): return .testBudgetBlocked
        case (503, "HINT_PROVIDER_STORAGE_UNAVAILABLE"): return .storageUnavailable
        default: return .server(status, code)
        }
    }

    /// Stable server code shown next to the description (never free text).
    var code: String {
        switch self {
        case .signInRequired: return "401"
        case .ownerOnly: return "OWNER_ONLY"
        case .devOnly: return "LIVEHINT_DEV_ONLY"
        case .contractRequired: return "HINT_CONTRACT_REQUIRED"
        case .invalidProvider: return "INVALID_HINT_PROVIDER"
        case .storageUnavailable: return "HINT_PROVIDER_STORAGE_UNAVAILABLE"
        case .validationFailed: return "LIVEHINT_VALIDATION_FAILED"
        case .startPending: return "HINT_PROVIDER_START_PENDING"
        case .eagerDisabled: return "HINT_EAGER_DISABLED"
        case .testBudgetBlocked: return "HINT_TEST_BUDGET_BLOCKED"
        case .voiceMonthlyLimit: return "VOICE_MONTHLY_LIMIT_REACHED"
        case .unsupportedContract: return "HINT_CONTRACT_UNSUPPORTED"
        case .server(let status, let code):
            let safe = String(code.filter { $0.isLetter || $0.isNumber || $0 == "_" }.prefix(64))
            return safe.isEmpty ? "HTTP_\(status)" : safe
        case .transport: return "NETWORK"
        case .decoding: return "DECODING"
        }
    }

    /// The server no longer offers the selection (settings-level meaning).
    /// 020/021: a failed call-time `/start` never resets the owner's selection;
    /// the fallback applies only to that one call.
    var resetsSelection: Bool {
        [.ownerOnly, .devOnly, .contractRequired, .validationFailed, .unsupportedContract].contains(self)
    }

    /// Short user-facing explanation (no secrets, no raw bodies).
    var userDescription: String {
        switch self {
        case .signInRequired: return NSLocalizedString("incall.status.sign_in", comment: "")
        case .ownerOnly, .devOnly, .unsupportedContract, .contractRequired:
            return NSLocalizedString("settings.hint_provider.dev_only", comment: "")
        case .validationFailed:
            return NSLocalizedString("settings.hint_provider.unavailable", comment: "")
        case .startPending: return NSLocalizedString("home.livehint.pending", comment: "")
        case .eagerDisabled: return NSLocalizedString("hint_provider.error.eager_disabled", comment: "")
        case .testBudgetBlocked: return NSLocalizedString("hint_provider.error.test_budget", comment: "")
        case .voiceMonthlyLimit: return NSLocalizedString("hint_provider.error.voice_monthly", comment: "")
        case .invalidProvider, .storageUnavailable, .server, .transport, .decoding:
            return NSLocalizedString("settings.hint_provider.save_failed", comment: "")
        }
    }

    /// Description + code, e.g. "Месячный лимит голоса исчерпан (VOICE_MONTHLY_LIMIT_REACHED)".
    var localizedMessage: String { "\(userDescription) (\(code))" }

    /// Description for an in-call `hint_provider_error` code.
    static func inCallDescription(code: String) -> String? {
        switch code {
        case "VOICE_MONTHLY_LIMIT_REACHED": return NSLocalizedString("hint_provider.error.voice_monthly", comment: "")
        case "HINT_EAGER_REQUIRES_FLUX": return NSLocalizedString("hint_provider.error.requires_flux", comment: "")
        case "HINT_EAGER_DISABLED": return NSLocalizedString("hint_provider.error.eager_disabled", comment: "")
        case "HINT_TEST_BUDGET_BLOCKED", "LIVEHINT_TEST_BUDGET_BLOCKED":
            return NSLocalizedString("hint_provider.error.test_budget", comment: "")
        default: return nil
        }
    }
}

/// `POST /api/settings/hint-provider/start` 200 body.
struct HintProviderStart: Equatable {
    let provider: HintProvider
    let expiresInSeconds: Int?
    let environment: String?
    var contractVersion: Int? = nil
    var ownerPilot: Bool = false

    static func parse(_ data: Data, expectedContract: Int? = nil) throws -> HintProviderStart {
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let provider = (obj["provider"] as? String).flatMap(HintProvider.init(rawValue:)) else {
            throw HintProviderError.decoding
        }
        let version = (obj["contractVersion"] as? NSNumber)?.intValue
        if expectedContract == HintProviderSettings.sharedContractVersion {
            guard version == HintProviderSettings.sharedContractVersion else { throw HintProviderError.unsupportedContract }
        } else if let version, version != HintProviderSettings.supportedContractVersion {
            throw HintProviderError.unsupportedContract
        }
        var start = HintProviderStart(provider: provider,
                                      expiresInSeconds: (obj["expiresInSeconds"] as? NSNumber)?.intValue,
                                      environment: obj["environment"] as? String)
        // The 018 start keeps its original shape; only v2 records the version.
        if expectedContract == HintProviderSettings.sharedContractVersion { start.contractVersion = version }
        if let pilot = obj["ownerPilot"] as? NSNumber, CFGetTypeID(pilot) == CFBooleanGetTypeID() {
            start.ownerPilot = pilot.boolValue
        }
        return start
    }
}

extension APIClient {
    static let hintProviderPath = "/api/settings/hint-provider"

    /// 019 client asks for contract v2; an 018 Dev server still answers v1,
    /// any other server is treated as legacy DeepHint.
    func hintProviderSettings() async throws -> HintProviderSettings {
        do {
            let data = try await request(Self.hintProviderPath, method: "GET", json: nil, authenticated: true,
                                         queryItems: [URLQueryItem(name: "contractVersion", value: "2")],
                                         timeout: 15)
            return try HintProviderSettings.parse(data)
        } catch { throw HintProviderError.from(error) }
    }

    /// Returns the provider the server actually stored. `contractVersion: 2`
    /// is sent only to a server that answered v2.
    func setHintProvider(_ provider: HintProvider, contractVersion: Int? = nil) async throws -> HintProvider {
        do {
            var body: [String: Any] = ["provider": provider.rawValue]
            if contractVersion == HintProviderSettings.sharedContractVersion { body["contractVersion"] = 2 }
            let data = try await request(Self.hintProviderPath, method: "POST",
                                         json: body, authenticated: true, timeout: 15)
            guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let raw = obj["provider"] as? String,
                  let stored = HintProvider(rawValue: raw) else { throw HintProviderError.decoding }
            return stored
        } catch { throw HintProviderError.from(error) }
    }

    /// One request per call tap. Never retried automatically.
    func startHintProvider(_ provider: HintProvider, clientRequestId: UUID,
                           contractVersion: Int? = nil) async throws -> HintProviderStart {
        do {
            var body: [String: Any] = ["provider": provider.rawValue,
                                       "clientRequestId": clientRequestId.uuidString.lowercased()]
            if contractVersion == HintProviderSettings.sharedContractVersion {
                body["contractVersion"] = 2
                body["supportsHintRevisions"] = true
            }
            let data = try await request(Self.hintProviderPath + "/start", method: "POST",
                                         json: body, authenticated: true, timeout: 15)
            return try HintProviderStart.parse(data, expectedContract: contractVersion)
        } catch { throw HintProviderError.from(error) }
    }
}

/// Prepares the hint engine before an ordinary outgoing Hint call.
///  - legacy DeepHint: proceeds immediately with no extra request (old path);
///  - 018 LiveHint / 019 shared pipeline: exactly one `/start` per tap, never
///    retried automatically.
/// 020/021: a failed `/start` (refusal, network, timeout, any HTTP code,
/// mismatched answer) never blocks the phone call. The result is `.fallback`:
/// the call is still placed exactly once, the server returns to the previous
/// DeepHint (or the call continues without hints). The owner's selection is kept.
enum HintCallLaunch {
    enum Decision: Equatable {
        /// `/start` confirmed (or legacy path): place the call.
        case proceed(HintProvider)
        /// `/start` failed: still place the call; the error goes only to the
        /// technical log.
        case fallback(HintProviderError)
    }

    private static let logger = Logger(subsystem: "app.talkhint", category: "HintLaunch")

    /// Technical log only: provider, contract and error code. Never the phone
    /// number, tokens, conversation text or the raw server answer.
    static func logFallback(provider: HintProvider, contractVersion: Int?, error: HintProviderError) {
        logger.error("hint start failed, call continues: provider=\(provider.rawValue, privacy: .public) contract=\(contractVersion ?? 0, privacy: .public) code=\(error.code, privacy: .public)")
    }

    /// 025: a saved Hint plan rule (chosen plan skipped, broken `hintPlan`, …). Rule name
    /// only — never the plan id/hash, phone number, goal text or tokens.
    static func logPlan(_ check: String) {
        let safe = String(check.prefix(48)).filter { $0.isLetter || $0.isNumber || $0 == "." || $0 == "_" }
        logger.error("hint plan skipped, call continues: check=\(safe, privacy: .public)")
    }

    /// 018 entry point (kept for the existing call sites/tests).
    static func decide(selected: HintProvider,
                       start: (HintProvider, UUID) async throws -> HintProviderStart,
                       newRequestId: () -> UUID = { UUID() }) async -> Decision {
        let plan = selected == .liveHint ? HintLaunchPlan(provider: .liveHint, contractVersion: 1) : .legacyDeepHint
        return await decide(plan: plan, start: { provider, id, _ in try await start(provider, id) },
                            newRequestId: newRequestId)
    }

    static func decide(plan: HintLaunchPlan,
                       start: (HintProvider, UUID, Int?) async throws -> HintProviderStart,
                       newRequestId: () -> UUID = { UUID() }) async -> Decision {
        guard plan.requiresStart else { return .proceed(.deepHint) }
        let decision = await startDecision(plan: plan, start: start, newRequestId: newRequestId)
        if case .fallback(let error) = decision {
            logFallback(provider: plan.provider, contractVersion: plan.contractVersion, error: error)
        }
        return decision
    }

    private static func startDecision(plan: HintLaunchPlan,
                                      start: (HintProvider, UUID, Int?) async throws -> HintProviderStart,
                                      newRequestId: () -> UUID) async -> Decision {
        do {
            let result = try await start(plan.provider, newRequestId(), plan.contractVersion)
            guard result.provider == plan.provider else { return .fallback(.unsupportedContract) }
            if plan.contractVersion == HintProviderSettings.sharedContractVersion {
                guard result.contractVersion == HintProviderSettings.sharedContractVersion,
                      let environment = result.environment,
                      HintProviderSettings.sharedEnvironments.contains(environment),
                      environment != "production" || result.ownerPilot else {
                    return .fallback(.unsupportedContract)
                }
            } else {
                guard result.environment == HintProviderSettings.supportedEnvironment else {
                    return .fallback(.unsupportedContract)
                }
            }
            return .proceed(plan.provider)
        } catch {
            return .fallback(HintProviderError.from(error))
        }
    }
}
