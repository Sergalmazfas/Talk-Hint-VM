import Foundation

/// Hint-call suggestion engine (task 018). DeepHint (Deepgram + server model)
/// is the default and keeps the old call path untouched. LiveHint is a separate
/// server-side Dev-only branch for the single owner; the phone never holds
/// provider keys and never opens a new audio/network path for it.
enum HintProvider: String, CaseIterable {
    case deepHint
    case liveHint

    var displayName: String {
        switch self {
        case .deepHint: return "DeepHint"
        case .liveHint: return "LiveHint"
        }
    }
}

/// `GET /api/settings/hint-provider` (contract v1).
struct HintProviderSettings: Equatable {
    static let supportedContractVersion = 1
    static let supportedEnvironment = "development"

    let provider: HintProvider
    let providers: [HintProvider]
    let environment: String?
    let contractVersion: Int?
    let liveHintAvailable: Bool
    let unavailableReason: String?

    /// Only an exact Dev v1 server that explicitly reports LiveHint as available
    /// may let the owner select it. Unknown versions/environments fail closed.
    var isSupportedContract: Bool {
        environment == Self.supportedEnvironment && contractVersion == Self.supportedContractVersion
    }

    var canActivateLiveHint: Bool {
        isSupportedContract && liveHintAvailable && providers.contains(.liveHint)
    }

    /// The selection the phone may act on. A stored LiveHint on an unsupported
    /// server is never treated as active.
    var effectiveProvider: HintProvider {
        provider == .liveHint && isSupportedContract ? .liveHint : .deepHint
    }

    static func parse(_ data: Data) throws -> HintProviderSettings {
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw HintProviderError.decoding
        }
        let provider = (obj["provider"] as? String).flatMap(HintProvider.init(rawValue:)) ?? .deepHint
        let providers = ((obj["providers"] as? [String]) ?? []).compactMap(HintProvider.init(rawValue:))
        return HintProviderSettings(
            provider: provider,
            providers: providers.isEmpty ? [.deepHint] : providers,
            environment: obj["environment"] as? String,
            contractVersion: (obj["contractVersion"] as? NSNumber)?.intValue,
            liveHintAvailable: (obj["liveHintAvailable"] as? Bool) ?? false,
            unavailableReason: obj["unavailableReason"] as? String)
    }
}

/// Server refusals for the hint-provider routes, keyed by the JSON `code`.
enum HintProviderError: Error, Equatable {
    case signInRequired                 // 401
    case ownerOnly                      // 403 OWNER_ONLY
    case devOnly                        // 404 LIVEHINT_DEV_ONLY / old server
    case invalidProvider                // 400 INVALID_HINT_PROVIDER
    case storageUnavailable             // 503 HINT_PROVIDER_STORAGE_UNAVAILABLE
    case validationFailed               // 503 LIVEHINT_VALIDATION_FAILED
    case startPending                   // 409 HINT_PROVIDER_START_PENDING
    case unsupportedContract            // 200 with an unknown version/environment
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
        case (404, _): return .devOnly
        case (400, "INVALID_HINT_PROVIDER"): return .invalidProvider
        case (409, "HINT_PROVIDER_START_PENDING"): return .startPending
        case (_, "LIVEHINT_VALIDATION_FAILED"): return .validationFailed
        case (503, "HINT_PROVIDER_STORAGE_UNAVAILABLE"): return .storageUnavailable
        default: return .server(status, code)
        }
    }

    /// Short user-facing explanation (no secrets, no raw bodies).
    var localizedMessage: String {
        switch self {
        case .signInRequired: return NSLocalizedString("incall.status.sign_in", comment: "")
        case .ownerOnly, .devOnly, .unsupportedContract:
            return NSLocalizedString("settings.hint_provider.dev_only", comment: "")
        case .validationFailed:
            return NSLocalizedString("settings.hint_provider.unavailable", comment: "")
        case .startPending: return NSLocalizedString("home.livehint.pending", comment: "")
        case .invalidProvider, .storageUnavailable, .server, .transport, .decoding:
            return NSLocalizedString("settings.hint_provider.save_failed", comment: "")
        }
    }
}

/// `POST /api/settings/hint-provider/start` 200 body.
struct HintProviderStart: Equatable {
    let provider: HintProvider
    let expiresInSeconds: Int?
    let environment: String?

    static func parse(_ data: Data) throws -> HintProviderStart {
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let provider = (obj["provider"] as? String).flatMap(HintProvider.init(rawValue:)) else {
            throw HintProviderError.decoding
        }
        if let version = (obj["contractVersion"] as? NSNumber)?.intValue,
           version != HintProviderSettings.supportedContractVersion {
            throw HintProviderError.unsupportedContract
        }
        return HintProviderStart(provider: provider,
                                 expiresInSeconds: (obj["expiresInSeconds"] as? NSNumber)?.intValue,
                                 environment: obj["environment"] as? String)
    }
}

extension APIClient {
    static let hintProviderPath = "/api/settings/hint-provider"

    func hintProviderSettings() async throws -> HintProviderSettings {
        do {
            let data = try await request(Self.hintProviderPath, method: "GET", json: nil, authenticated: true,
                                         timeout: 15)
            return try HintProviderSettings.parse(data)
        } catch { throw HintProviderError.from(error) }
    }

    /// Returns the provider the server actually stored.
    func setHintProvider(_ provider: HintProvider) async throws -> HintProvider {
        do {
            let data = try await request(Self.hintProviderPath, method: "POST",
                                         json: ["provider": provider.rawValue], authenticated: true,
                                         timeout: 15)
            guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let raw = obj["provider"] as? String,
                  let stored = HintProvider(rawValue: raw) else { throw HintProviderError.decoding }
            return stored
        } catch { throw HintProviderError.from(error) }
    }

    /// One request per call tap. Never retried automatically.
    func startHintProvider(_ provider: HintProvider, clientRequestId: UUID) async throws -> HintProviderStart {
        do {
            let data = try await request(Self.hintProviderPath + "/start", method: "POST",
                                         json: ["provider": provider.rawValue,
                                                "clientRequestId": clientRequestId.uuidString.lowercased()],
                                         authenticated: true, timeout: 15)
            return try HintProviderStart.parse(data)
        } catch { throw HintProviderError.from(error) }
    }
}

/// Decides whether an ordinary outgoing Hint call may be placed. DeepHint (or
/// no confirmed LiveHint) proceeds immediately with no extra request — the old
/// path. A confirmed LiveHint selection must be accepted by `/start` first;
/// any refusal blocks the tap without a hidden DeepHint fallback or retry.
enum HintCallLaunch {
    enum Decision: Equatable {
        case proceed(HintProvider)
        case blocked(HintProviderError)
    }

    static func decide(selected: HintProvider,
                       start: (HintProvider, UUID) async throws -> HintProviderStart,
                       newRequestId: () -> UUID = { UUID() }) async -> Decision {
        guard selected == .liveHint else { return .proceed(.deepHint) }
        do {
            let result = try await start(.liveHint, newRequestId())
            guard result.provider == .liveHint,
                  result.environment == HintProviderSettings.supportedEnvironment else {
                return .blocked(.unsupportedContract)
            }
            return .proceed(.liveHint)
        } catch {
            return .blocked(HintProviderError.from(error))
        }
    }
}
