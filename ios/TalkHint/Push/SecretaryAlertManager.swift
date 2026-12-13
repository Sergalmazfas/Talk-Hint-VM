import UIKit
import UserNotifications

/// Standard user-visible APNs alerts are separate from PushKit's VoIP token.
/// Permission is requested only from the Secretary tab, never during launch or
/// in response to an incoming-call push.
final class SecretaryAlertManager: NSObject {
    static let shared = SecretaryAlertManager()

    private static let tokenKey = "talkhint.apns.alert.token"
    private static let optedInKey = "talkhint.apns.alert.opted_in"
    private let center = UNUserNotificationCenter.current()
    var isOptedIn: Bool {
        UserDefaults.standard.bool(forKey: Self.optedInKey)
    }
    private var alertToken: String? {
        get { UserDefaults.standard.string(forKey: Self.tokenKey) }
        set {
            if let newValue {
                UserDefaults.standard.set(newValue, forKey: Self.tokenKey)
            } else {
                UserDefaults.standard.removeObject(forKey: Self.tokenKey)
            }
        }
    }

    private override init() {
        super.init()
    }

    func start() {
        center.delegate = self
    }

    func authorizationStatus(completion: @escaping (UNAuthorizationStatus) -> Void) {
        center.getNotificationSettings { settings in
            DispatchQueue.main.async { completion(settings.authorizationStatus) }
        }
    }

    /// Called only after an explicit tap on the Secretary screen's notification
    /// control. Denied permission is reported to the UI instead of repeatedly
    /// triggering a system prompt that can no longer appear.
    func requestFromSecretary(completion: @escaping (Bool) -> Void) {
        center.getNotificationSettings { [weak self] settings in
            guard let self else { return }
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral:
                DispatchQueue.main.async {
                    UserDefaults.standard.set(true, forKey: Self.optedInKey)
                    UIApplication.shared.registerForRemoteNotifications()
                    completion(true)
                }
            case .notDetermined:
                self.center.requestAuthorization(options: [.alert, .badge, .sound]) { granted, _ in
                    DispatchQueue.main.async {
                        if granted {
                            UserDefaults.standard.set(true, forKey: Self.optedInKey)
                            UIApplication.shared.registerForRemoteNotifications()
                        }
                        completion(granted)
                    }
                }
            case .denied:
                DispatchQueue.main.async { completion(false) }
            @unknown default:
                DispatchQueue.main.async { completion(false) }
            }
        }
    }

    func registerCurrentTokenIfPossible() {
        guard SessionStore.shared.isLoggedIn, isOptedIn else { return }
        if let alertToken, !alertToken.isEmpty {
            Task { try? await APIClient.shared.registerAlertDevice(token: alertToken) }
            return
        }
        UIApplication.shared.registerForRemoteNotifications()
    }

    func unregisterCurrentToken() async {
        UserDefaults.standard.set(false, forKey: Self.optedInKey)
        guard let token = alertToken, !token.isEmpty else {
            alertToken = nil
            return
        }
        try? await APIClient.shared.unregisterAlertDevice(token: token)
        alertToken = nil
    }

    func didRegisterForRemoteNotifications(deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        guard !token.isEmpty, isOptedIn else { return }
        alertToken = token
        registerCurrentTokenIfPossible()
    }

    func didFailToRegisterForRemoteNotifications() {
        // Do not fall back to or overwrite the separate PushKit VoIP token.
    }

}

extension SecretaryAlertManager: UNUserNotificationCenterDelegate {
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let payload = notification.request.content.userInfo
        if payload["type"] as? String == "secretary_owner_question",
           let taskId = payload["taskId"] as? String, !taskId.isEmpty {
            // 038: the return strip says «ждёт вашего ответа» until the screen opens.
            Task { @MainActor in
                SecretaryLiveCallCenter.shared.setAwaitingOwnerReply(true, taskID: taskId)
            }
        }
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let payload = response.notification.request.content.userInfo
        if payload["type"] as? String == "incoming_secretary_request" {
            Task { @MainActor in SecretaryNotificationRouter.openIncoming() }
        }
        if payload["type"] as? String == "secretary_result",
           let taskId = payload["taskId"] as? String,
           !taskId.isEmpty {
            Task { @MainActor in
                SecretaryNotificationRouter.open(taskID: taskId)
            }
        }
        if payload["type"] as? String == "secretary_owner_question",
           let taskId = payload["taskId"] as? String,
           !taskId.isEmpty {
            // 038: Katya asks the owner — open her live call screen at once.
            Task { @MainActor in
                SecretaryNotificationRouter.openLive(taskID: taskId)
            }
        }
        completionHandler()
    }
}

/// Defers a report deep-link until the authenticated tab shell is available.
/// Only the opaque task ID is read from APNs; report data is always fetched from
/// the authenticated Secretary API.
enum SecretaryNotificationRouter {
    private static var pendingTaskID: String?
    private static var incomingPending = false

    @MainActor static func openIncoming() {
        incomingPending = true
        _ = openPendingIfPossible()
    }

    @MainActor
    static func open(taskID: String) {
        pendingTaskID = taskID
        _ = openPendingIfPossible()
    }

    /// 038: `secretary_owner_question` — Katya's live screen for this task.
    private static var pendingLiveTaskID: String?

    @MainActor
    static func openLive(taskID: String) {
        pendingLiveTaskID = taskID
        _ = openPendingIfPossible()
    }

    @MainActor
    @discardableResult
    static func openPendingIfPossible() -> Bool {
        if let liveTaskID = pendingLiveTaskID {
            guard SecretaryLiveCallRouter.rootProvider() != nil else { return false }
            pendingLiveTaskID = nil
            SecretaryLiveCallRouter.open(taskID: liveTaskID)
            return true
        }
        if incomingPending {
            for scene in UIApplication.shared.connectedScenes {
                guard let scene = scene as? UIWindowScene,
                      let window = scene.windows.first(where: { $0.isKeyWindow }),
                      let tabs = window.rootViewController as? UITabBarController,
                      let navigation = tabs.viewControllers?.first(where: { $0.tabBarItem.tag == 3 }) as? UINavigationController else { continue }
                tabs.selectedViewController = navigation
                incomingPending = false
                navigation.pushViewController(IncomingSecretaryViewController(), animated: true)
                return true
            }
            return false
        }
        guard let taskID = pendingTaskID else { return false }
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene,
                  let window = windowScene.windows.first(where: { $0.isKeyWindow }) ?? windowScene.windows.first,
                  let tabs = window.rootViewController as? UITabBarController,
                  let navigation = tabs.viewControllers?.first(where: { $0.tabBarItem.tag == 3 }) as? UINavigationController,
                  let secretary = navigation.viewControllers.first as? HomeViewController else { continue }
            tabs.selectedViewController = navigation
            navigation.popToRootViewController(animated: false)
            pendingTaskID = nil
            secretary.openSecretaryTask(id: taskID)
            return true
        }
        return false
    }
}