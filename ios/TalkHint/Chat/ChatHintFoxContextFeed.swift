import CoreLocation
import Foundation
import os

/// 026: where the HintFox phone context gets its position. Never asks the system for
/// permission (the chat keeps its existing explicit request UX), never tracks in the
/// background, never "Always".
@MainActor
protocol ChatHintFoxLocationSource: AnyObject {
    /// Only an OS grant (When In Use / Always already granted) counts.
    var isAuthorized: Bool { get }
    /// The OS permission changed (granted after the existing prompt, revoked in Settings).
    var onAuthorizationChange: (() -> Void)? { get set }
    /// One actual fix, or nil. Never prompts; bounded by its own timeout.
    func currentFix() async -> ChatPhoneLocationFix?
    func stop()
}

/// Foreground one-shot CoreLocation reads (`requestLocation`), never continuous updates.
@MainActor
final class ChatHintFoxCoreLocationSource: NSObject, ChatHintFoxLocationSource, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var waiters: [CheckedContinuation<ChatPhoneLocationFix?, Never>] = []
    private var deadline: Task<Void, Never>?
    private let timeoutSeconds: Double
    var onAuthorizationChange: (() -> Void)?

    init(timeoutSeconds: Double = 10) {
        self.timeoutSeconds = timeoutSeconds
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    var isAuthorized: Bool {
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways: return true
        default: return false
        }
    }

    func currentFix() async -> ChatPhoneLocationFix? {
        guard isAuthorized else { return nil }
        if let cached = manager.location, abs(cached.timestamp.timeIntervalSinceNow) <= ChatHintFoxContextFeed.maxFixAgeSeconds {
            return ChatPhoneLocationFix(cached)
        }
        return await withCheckedContinuation { continuation in
            waiters.append(continuation)
            guard waiters.count == 1 else { return }
            manager.requestLocation()
            let timeout = timeoutSeconds
            deadline = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                guard !Task.isCancelled else { return }
                self?.resolve(nil)
            }
        }
    }

    func stop() {
        onAuthorizationChange = nil
        resolve(nil)
    }

    private func resolve(_ fix: ChatPhoneLocationFix?) {
        deadline?.cancel(); deadline = nil
        let pending = waiters
        waiters = []
        pending.forEach { $0.resume(returning: fix) }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor [weak self] in self?.onAuthorizationChange?() }
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let fix = locations.last.map(ChatPhoneLocationFix.init)
        Task { @MainActor [weak self] in self?.resolve(fix) }
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor [weak self] in self?.resolve(nil) }
    }
}

/// 026: sends the fresh foreground PhoneContext of the running HintFox session to
/// `POST /api/chat-v1/hintfox/sessions/:id/context` — bound to ONE session id.
/// Never blocks the voice: no awaiting before prepare/WS, errors are logged as a code only
/// (never coordinates or tokens), no alert, no retry storm. `200 {received:true}` means
/// only that the server accepted the context, not that any route was confirmed.
@MainActor
final class ChatHintFoxContextFeed {
    static let maxFixAgeSeconds: TimeInterval = 120
    private static let logger = Logger(subsystem: "app.talkhint", category: "HintFoxContext")

    let sessionId: String
    private let http: ChatHintFoxHTTP
    private let source: ChatHintFoxLocationSource
    private let intervalSeconds: Double
    private let now: () -> Date
    private let timeZone: () -> TimeZone
    private var loop: Task<Void, Never>?
    private var sending = false
    private var queued = false
    private var lastAuthorized: Bool?
    private(set) var stopped = false
    /// Diagnostics for tests: accepted posts and the last failure code.
    private(set) var acceptedCount = 0
    private(set) var lastErrorCode: String?

    init(sessionId: String, http: ChatHintFoxHTTP, source: ChatHintFoxLocationSource,
         intervalSeconds: Double = 60, now: @escaping () -> Date = Date.init,
         timeZone: @escaping () -> TimeZone = { TimeZone.current }) {
        self.sessionId = sessionId.lowercased()
        self.http = http
        self.source = source
        self.intervalSeconds = max(0.05, intervalSeconds) // the app passes 60 (deps default)
        self.now = now
        self.timeZone = timeZone
    }

    var isScheduled: Bool { loop != nil && !stopped }

    /// Immediately (in the background) and then no more often than every `intervalSeconds`.
    func start() {
        guard !stopped, loop == nil else { return }
        source.onAuthorizationChange = { [weak self] in self?.authorizationChanged() }
        restartLoop()
    }

    /// Explicit owner location update: one send now, the periodic timer restarts from here.
    func refreshNow() {
        guard !stopped, loop != nil else { return }
        restartLoop()
    }

    func stop() {
        guard !stopped else { return }
        stopped = true
        loop?.cancel(); loop = nil
        source.stop()
    }

    private func authorizationChanged() {
        guard !stopped, loop != nil else { return }
        // CoreLocation also reports the unchanged state when the manager is created.
        guard source.isAuthorized != lastAuthorized else { return }
        restartLoop()
    }

    private func restartLoop() {
        loop?.cancel()
        let interval = intervalSeconds
        loop = Task { [weak self] in
            while !Task.isCancelled {
                self?.trigger()
                try? await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000))
            }
        }
    }

    private func trigger() {
        guard !stopped else { return }
        if sending { queued = true; return }
        sending = true
        Task { [weak self] in
            await self?.pushOnce()
            self?.sent()
        }
    }

    private func sent() {
        sending = false
        if queued, !stopped { queued = false; trigger() }
    }

    private func pushOnce() async {
        lastAuthorized = source.isAuthorized
        let fix = lastAuthorized == true ? await source.currentFix() : nil
        guard !stopped else { return }
        // Revoked while waiting: time/timezone only, so the server clears the old position.
        let authorized = source.isAuthorized
        lastAuthorized = authorized
        let context = Self.context(fix: authorized ? fix : nil, now: now(), timeZone: timeZone())
        do {
            try await http.phoneContext(sessionId, context)
            acceptedCount += 1
        } catch {
            let code = (error as? ChatHintFoxError)?.code ?? ((error as? URLError).map { "URL_\($0.code.rawValue)" } ?? "CONTEXT_FAILED")
            lastErrorCode = code
            Self.logger.error("context.post.failed code=\(code, privacy: .public)")
        }
    }

    /// Only an actual fix not older than 120 s with a valid accuracy becomes `location`.
    static func context(fix: ChatPhoneLocationFix?, now: Date, timeZone: TimeZone) -> ChatPhoneContext {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = timeZone
        formatter.formatOptions = [.withInternetDateTime]
        let location = fix.flatMap { fix -> ChatPhoneContext.Location? in
            let age = now.timeIntervalSince1970 - fix.timestamp
            guard (-5...maxFixAgeSeconds).contains(age), fix.horizontalAccuracy >= 0, fix.horizontalAccuracy.isFinite,
                  (-90...90).contains(fix.latitude), (-180...180).contains(fix.longitude),
                  !(fix.latitude == 0 && fix.longitude == 0) else { return nil }
            return .init(latitude: fix.latitude, longitude: fix.longitude, accuracyMeters: fix.horizontalAccuracy,
                         capturedAt: formatter.string(from: Date(timeIntervalSince1970: fix.timestamp)), label: nil)
        }
        return ChatPhoneContext(localTime: formatter.string(from: now), timeZone: timeZone.identifier, location: location)
    }

    /// The body IS the PhoneContext (no wrapper); absent location = key omitted.
    static func body(_ context: ChatPhoneContext) -> [String: Any] {
        var body: [String: Any] = ["localTime": context.localTime, "timeZone": context.timeZone]
        if let location = context.location {
            var point: [String: Any] = ["latitude": location.latitude, "longitude": location.longitude,
                                        "accuracyMeters": location.accuracyMeters, "capturedAt": location.capturedAt]
            if let label = location.label, !label.isEmpty { point["label"] = label }
            body["location"] = point
        }
        return body
    }
}

extension ChatHintFoxHTTP {
    /// 026: `POST /api/chat-v1/hintfox/sessions/:id/context`, normal authorization, never retried here.
    func phoneContext(_ sessionId: String, _ context: ChatPhoneContext) async throws {
        guard ChatHintFoxContract.isUUID(sessionId) else { throw ChatHintFoxError.protocolViolation("SESSION_INVALID") }
        let (data, _) = try await send("/api/chat-v1/hintfox/sessions/\(sessionId.lowercased())/context",
                                       method: "POST", body: ChatHintFoxContextFeed.body(context))
        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        guard object?["received"] as? Bool == true else { throw ChatHintFoxError.protocolViolation("CONTEXT_NOT_RECEIVED") }
    }
}
