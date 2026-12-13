import UIKit

/// 038: the single source of truth for "Katya is on the line". It only tracks
/// which live task exists and whether its screen is open; it never starts,
/// retries or hangs up a call.
@MainActor
final class SecretaryLiveCallCenter {
    static let shared = SecretaryLiveCallCenter()
    static let didChange = Notification.Name("SecretaryLiveCallCenter.didChange")
    static let pollInterval: TimeInterval = 10

    private(set) var task: APIClient.SecretaryTask?
    private(set) var startedAt: Date?
    private(set) var awaitingOwnerReply = false
    private(set) var visibleTaskID: String?

    /// Injected in tests; production reads the owner's task list.
    var fetchTasks: () async throws -> [APIClient.SecretaryTask] = { try await APIClient.shared.secretaryTasks() }
    var now: () -> Date = Date.init
    private var pollTimer: Timer?
    private var isPolling = false

    /// The return strip is only a way back: shown while Katya is on the line and
    /// her live screen is not the one on screen.
    var shouldShowReturnBanner: Bool {
        guard let task else { return false }
        return visibleTaskID != task.id
    }

    func begin(_ task: APIClient.SecretaryTask) {
        guard task.isActiveLive else { return }
        if self.task?.id != task.id {
            startedAt = task.createdAt.map { min($0, now()) } ?? now()
            awaitingOwnerReply = false
        }
        self.task = task
        changed()
    }

    /// Reconciles with the authoritative task list (History/Home refresh, polling).
    func sync(tasks: [APIClient.SecretaryTask]) {
        if let current = task, let updated = tasks.first(where: { $0.id == current.id }) {
            if updated.isActiveLive {
                task = updated
                changed()
                return
            }
            end(taskID: current.id)
        }
        guard task == nil,
              let active = tasks.filter(\.isActiveLive)
                .sorted(by: { ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast) })
                .first else { return }
        begin(active)
    }

    func end(taskID: String) {
        guard task?.id == taskID else { return }
        task = nil
        startedAt = nil
        awaitingOwnerReply = false
        changed()
    }

    func liveScreenDidAppear(taskID: String) {
        visibleTaskID = taskID
        changed()
    }

    func liveScreenDidDisappear(taskID: String) {
        guard visibleTaskID == taskID else { return }
        visibleTaskID = nil
        changed()
    }

    func setAwaitingOwnerReply(_ awaiting: Bool, taskID: String) {
        guard task?.id == taskID, awaitingOwnerReply != awaiting else { return }
        awaitingOwnerReply = awaiting
        changed()
    }

    /// "02:14" since the call started (same clock on the banner and the live screen).
    func elapsedText(now: Date? = nil) -> String {
        Self.elapsed(from: startedAt ?? (now ?? self.now()), to: now ?? self.now())
    }

    static func elapsed(from start: Date, to end: Date) -> String {
        let seconds = max(0, Int(end.timeIntervalSince(start)))
        if seconds >= 3600 {
            return String(format: "%d:%02d:%02d", seconds / 3600, (seconds % 3600) / 60, seconds % 60)
        }
        return String(format: "%02d:%02d", seconds / 60, seconds % 60)
    }

    /// Tests only: forget any live call and polling.
    func resetForTesting() {
        task = nil
        startedAt = nil
        awaitingOwnerReply = false
        visibleTaskID = nil
        pollTimer?.invalidate()
        pollTimer = nil
        fetchTasks = { try await APIClient.shared.secretaryTasks() }
        now = Date.init
        NotificationCenter.default.post(name: Self.didChange, object: self)
    }

    private func changed() {
        updatePolling()
        NotificationCenter.default.post(name: Self.didChange, object: self)
    }

    /// While the screen is closed its feed is disconnected, so the strip learns
    /// about the end of the call from a light read-only task-list poll.
    private func updatePolling() {
        guard shouldShowReturnBanner else {
            pollTimer?.invalidate()
            pollTimer = nil
            return
        }
        guard pollTimer == nil else { return }
        pollTimer = Timer.scheduledTimer(withTimeInterval: Self.pollInterval, repeats: true) { _ in
            Task { @MainActor in await SecretaryLiveCallCenter.shared.poll() }
        }
    }

    /// One read-only refresh (tab shell start / app foreground), so the strip
    /// appears on any tab even before the Secretary tab is opened.
    func refreshFromServer() async {
        guard let tasks = try? await fetchTasks() else { return }
        sync(tasks: tasks)
    }

    func poll() async {
        guard shouldShowReturnBanner, !isPolling else { return }
        isPolling = true
        defer { isPolling = false }
        guard let tasks = try? await fetchTasks() else { return }
        sync(tasks: tasks)
    }
}

/// 038: opens Katya's live screen for a task from anywhere (Call, chat, the
/// return strip, the owner-question push).
@MainActor
enum SecretaryLiveCallRouter {
    /// Tests may inject the root instead of reading connected scenes.
    static var rootProvider: () -> UITabBarController? = {
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene else { continue }
            let window = windowScene.windows.first(where: { $0.isKeyWindow }) ?? windowScene.windows.first
            if let tabs = window?.rootViewController as? UITabBarController { return tabs }
        }
        return nil
    }

    /// Shows the live screen immediately. Returns false when no tab shell exists.
    @discardableResult
    static func open(_ task: APIClient.SecretaryTask) -> Bool {
        guard task.isActiveLive, let tabs = rootProvider() else { return false }
        SecretaryLiveCallCenter.shared.begin(task)
        if SecretaryLiveCallCenter.shared.visibleTaskID == task.id { return true }
        // Something full-screen (chat, a phone call) is on top: present over it
        // instead of tearing it down.
        if let top = topPresented(over: tabs) {
            let live = SecretaryLiveCallViewController(task: task)
            let navigation = UINavigationController(rootViewController: live)
            navigation.setNavigationBarHidden(true, animated: false)
            navigation.modalPresentationStyle = .fullScreen
            live.onCallEnded = { [weak navigation] in
                navigation?.presentingViewController?.dismiss(animated: true)
            }
            top.present(navigation, animated: true)
            return true
        }
        guard let navigation = tabs.viewControllers?.first(where: { $0.tabBarItem.tag == 3 })
                as? UINavigationController,
              let secretary = navigation.viewControllers.first as? HomeViewController else { return false }
        tabs.selectedViewController = navigation
        navigation.popToRootViewController(animated: false)
        secretary.presentLiveMonitoring(for: task)
        return true
    }

    /// Push `owner question` / strip by task id: resolve the task, then open.
    static func open(taskID: String) {
        if let task = SecretaryLiveCallCenter.shared.task, task.id == taskID {
            if !open(task) { SecretaryNotificationRouter.open(taskID: taskID) }
            return
        }
        Task { @MainActor in
            let tasks = (try? await SecretaryLiveCallCenter.shared.fetchTasks()) ?? []
            if let task = tasks.first(where: { $0.id == taskID }), task.isActiveLive, open(task) { return }
            // Finished (or not loadable): the ordinary report deep link.
            SecretaryNotificationRouter.open(taskID: taskID)
        }
    }

    private static func topPresented(over root: UIViewController) -> UIViewController? {
        var top = root.presentedViewController
        while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
        guard let top, !top.isBeingDismissed else { return nil }
        return top
    }
}
