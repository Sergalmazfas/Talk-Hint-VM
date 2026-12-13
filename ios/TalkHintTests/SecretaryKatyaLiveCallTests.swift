import XCTest
import UIKit
@testable import TalkHint

/// 038: «Шепнуть Кате», «Катя спрашивает хозяина», the new live-call layout and
/// the global return strip. Offline: HTTP goes to an in-memory transport, the
/// recorder is a fake, no socket/phone call/microphone is opened.
@MainActor
final class SecretaryKatyaLiveCallTests: XCTestCase {
    private var window: UIWindow?
    private let start = Date(timeIntervalSince1970: 1_797_116_000)

    override func setUp() async throws {
        try await super.setUp()
        SecretaryLiveCallCenter.shared.resetForTesting()
        SecretaryLiveCallCenter.shared.fetchTasks = { [] }
    }

    override func tearDown() async throws {
        window?.rootViewController?.dismiss(animated: false)
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
        SecretaryAudioPlayer.shared.isMuted = false
        SecretaryLiveCallRouter.rootProvider = {
            for scene in UIApplication.shared.connectedScenes {
                guard let windowScene = scene as? UIWindowScene else { continue }
                let window = windowScene.windows.first(where: { $0.isKeyWindow }) ?? windowScene.windows.first
                if let tabs = window?.rootViewController as? UITabBarController { return tabs }
            }
            return nil
        }
        SecretaryLiveCallCenter.shared.resetForTesting()
        try await super.tearDown()
    }

    // MARK: - Fixtures

    private final class Requests {
        var items: [URLRequest] = []
        var bodies: [[String: Any]] {
            items.compactMap { $0.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
        }
    }

    private final class FakeRecorder: SecretaryWhisperRecording {
        var started = 0
        var cancelled = 0
        var clip = Data([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])
        func start() -> Bool { started += 1; return true }
        func finish() -> Data? { clip }
        func cancel() { cancelled += 1 }
    }

    private func makeTask(id: String = "katya-fixture", status: String = "connected") -> APIClient.SecretaryTask {
        APIClient.SecretaryTask(
            id: id, clientRequestId: nil,
            phoneNumber: "+18005550142", instruction: "Katya fixture only",
            status: status, mode: "live", outcome: nil, summary: nil,
            verifiedFacts: [], nextStep: nil, transcript: nil, transcriptTurns: [],
            translationLanguage: "ru", callId: nil, createdAt: start, updatedAt: nil)
    }

    private func makeAPI(_ requests: Requests, status: Int = 200,
                         response: [String: Any] = ["ok": true]) -> APIClient {
        APIClient(transport: { request in
            requests.items.append(request)
            let data = try JSONSerialization.data(withJSONObject: response)
            let http = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            return (data, http)
        }, tokenProvider: { "offline" })
    }

    /// Visible screen with every network/audio entry point stubbed.
    private func makeVisible(api: APIClient = .shared, now: Date? = nil) -> SecretaryLiveCallViewController {
        let controller = SecretaryLiveCallViewController(task: makeTask(), api: api)
        let clock = now ?? start
        controller.now = { clock }
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        controller.feedConnectionForTesting = {}
        controller.audioPlaybackConfigurationForTesting = { true }
        controller.audioPlaybackIsReadyForTesting = { true }
        controller.audioEnqueueForTesting = { _, _ in true }
        controller.viewDidAppear(false)
        return controller
    }

    private func descendants(_ view: UIView) -> [UIView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    private func find<T: UIView>(_ id: String, in view: UIView, as type: T.Type = T.self) throws -> T {
        try XCTUnwrap(descendants(view).first { $0.accessibilityIdentifier == id } as? T, id)
    }

    private func visibleTexts(_ view: UIView) -> [String] {
        descendants(view).filter { !isHidden($0) }.compactMap { ($0 as? UILabel)?.text }
    }

    private func isHidden(_ view: UIView) -> Bool {
        var current: UIView? = view
        while let candidate = current {
            if candidate.isHidden { return true }
            current = candidate.superview
        }
        return false
    }

    private func question(_ id: String = "q1", expiresIn seconds: TimeInterval = 30) -> [String: Any] {
        ["type": "owner_question", "questionId": id,
         "questionRu": "Банк просит последние 4 цифры SSN. Что ответить?",
         "contextRu": "Проверка владельца счёта",
         "expiresAt": NSNumber(value: (start.timeIntervalSince1970 + seconds) * 1000)]
    }

    private func makeShell() -> (TalkHintTabBarController, UINavigationController, HomeViewController,
                                 UINavigationController) {
        let tabs = TalkHintTabBarController(chatFactory: { UIViewController() })
        let hint = UINavigationController(rootViewController: UIViewController())
        hint.tabBarItem = UITabBarItem(title: "Hint", image: nil, tag: 0)
        let home = HomeViewController(secretary: true, api: makeAPI(Requests(), response: ["tasks": []]))
        let secretary = UINavigationController(rootViewController: home)
        secretary.tabBarItem = UITabBarItem(title: "Secretary", image: nil, tag: 3)
        let history = UINavigationController(rootViewController: UIViewController())
        history.tabBarItem = UITabBarItem(title: "History", image: nil, tag: 4)
        tabs.viewControllers = [hint, secretary, history]
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = tabs
        window.makeKeyAndVisible()
        self.window = window
        SecretaryLiveCallRouter.rootProvider = { [weak tabs] in tabs }
        tabs.loadViewIfNeeded()
        return (tabs, hint, home, secretary)
    }

    // MARK: - 1. Immediate live screen after «Call»

    func testCallOpensKatyaLiveScreenImmediately() throws {
        let (tabs, hint, home, secretary) = makeShell()
        tabs.selectedViewController = hint
        let task = makeTask()
        // The same entry point HomeViewController uses right after the task POST.
        home.presentLiveMonitoring(for: task)
        let live = try XCTUnwrap(secretary.topViewController as? SecretaryLiveCallViewController,
                                 "No wait for a manual resume button")
        XCTAssertEqual(live.taskID, task.id)
        XCTAssertEqual(SecretaryLiveCallCenter.shared.task?.id, task.id)
        // A second request for the same task does not stack another screen.
        home.presentLiveMonitoring(for: task)
        XCTAssertEqual(secretary.viewControllers.filter { $0 is SecretaryLiveCallViewController }.count, 1)

    }

    func testCallFromChatPresentsLiveScreenOverChatImmediately() throws {
        let (tabs, _, _, _) = makeShell()
        // The chat (ChatVoicePlanRunner path) is a full-screen modal over the tabs.
        let chat = UIViewController()
        chat.modalPresentationStyle = .fullScreen
        tabs.present(chat, animated: false)
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertTrue(tabs.presentedViewController === chat)
        XCTAssertTrue(SecretaryLiveCallRouter.open(makeTask(id: "from-chat")))
        let presented = try XCTUnwrap(chat.presentedViewController as? UINavigationController)
        XCTAssertTrue(presented.viewControllers.first is SecretaryLiveCallViewController)
        XCTAssertEqual(presented.modalPresentationStyle, .fullScreen)
        XCTAssertEqual(SecretaryLiveCallCenter.shared.task?.id, "from-chat")
        tabs.dismiss(animated: false)
    }

    func testRouterOpensLiveScreenOnSecretaryTabFromAnyTab() throws {
        let (tabs, hint, _, secretary) = makeShell()
        tabs.selectedViewController = hint
        XCTAssertTrue(SecretaryLiveCallRouter.open(makeTask()))
        XCTAssertTrue(tabs.selectedViewController === secretary)
        XCTAssertTrue(secretary.topViewController is SecretaryLiveCallViewController)
        // Finished tasks never open a live screen.
        XCTAssertFalse(SecretaryLiveCallRouter.open(makeTask(id: "done", status: "completed")))
    }

    // MARK: - 2. Global return strip

    func testReturnBannerShowsOnEveryTabWhileLiveScreenIsMinimized() throws {
        let (tabs, hint, _, _) = makeShell()
        let center = SecretaryLiveCallCenter.shared
        center.now = { [start] in start.addingTimeInterval(134) }
        let host = try XCTUnwrap(tabs.secretaryReturnBanner)
        XCTAssertTrue(host.banner.isHidden, "No strip without a live Katya call")
        XCTAssertEqual(tabs.additionalSafeAreaInsets.top, 0)

        let task = makeTask()
        center.begin(task)
        for tab in tabs.viewControllers ?? [] {
            tabs.selectedViewController = tab
            XCTAssertFalse(host.banner.isHidden, "Strip visible on tab \(tab.tabBarItem.tag)")
        }
        tabs.selectedViewController = hint
        XCTAssertGreaterThan(tabs.additionalSafeAreaInsets.top, 0, "Tab content moves down, not under the strip")
        XCTAssertEqual(host.banner.titleLabel.text,
                       String(format: NSLocalizedString("secretary.live.banner.title", comment: ""), "02:14"))
        XCTAssertEqual(host.banner.subtitleLabel.text, task.phoneNumber)

        center.setAwaitingOwnerReply(true, taskID: task.id)
        XCTAssertEqual(host.banner.subtitleLabel.text,
                       "\(task.phoneNumber) · \(NSLocalizedString("secretary.live.banner.awaiting", comment: ""))")

        // The strip is only a way back: hidden while the live screen is open.
        center.liveScreenDidAppear(taskID: task.id)
        XCTAssertTrue(host.banner.isHidden)
        XCTAssertEqual(tabs.additionalSafeAreaInsets.top, 0)
        center.liveScreenDidDisappear(taskID: task.id)
        XCTAssertFalse(host.banner.isHidden)

        // «Открыть» goes straight back to Katya's live screen.
        let open = try find("button-secretary-live-return-open", in: host.banner, as: UIButton.self)
        open.sendActions(for: .touchUpInside)
        let secretary = try XCTUnwrap(tabs.selectedViewController as? UINavigationController)
        XCTAssertEqual(secretary.tabBarItem.tag, 3)
        XCTAssertTrue(secretary.topViewController is SecretaryLiveCallViewController)

        center.end(taskID: task.id)
        XCTAssertTrue(host.banner.isHidden)
        XCTAssertEqual(tabs.additionalSafeAreaInsets.top, 0)
    }

    func testCenterSyncEndsStripWhenTaskFinishesAndPicksUpActiveTask() {
        let center = SecretaryLiveCallCenter.shared
        center.sync(tasks: [makeTask(id: "old", status: "completed"), makeTask(id: "live")])
        XCTAssertEqual(center.task?.id, "live")
        XCTAssertTrue(center.shouldShowReturnBanner)
        center.sync(tasks: [makeTask(id: "live", status: "completed")])
        XCTAssertNil(center.task)
        XCTAssertFalse(center.shouldShowReturnBanner)
        XCTAssertEqual(SecretaryLiveCallCenter.elapsed(from: start, to: start.addingTimeInterval(134)), "02:14")
    }

    // MARK: - 3. Owner events in the single «Вы и Катя» panel

    func testDecodesOwnerQuestionResolvedAndWhisperAck() {
        XCTAssertEqual(SecretaryOwnerEvent.decode(question()),
                       .question(id: "q1", text: "Банк просит последние 4 цифры SSN. Что ответить?",
                                 context: "Проверка владельца счёта",
                                 expiresAt: start.addingTimeInterval(30)))
        XCTAssertEqual(SecretaryOwnerEvent.decode([
            "type": "owner_question_resolved", "questionId": "q1", "outcome": "answered", "maskedText": "***4567",
        ]), .resolved(questionID: "q1", outcome: .answered, maskedText: "***4567"))
        for outcome in ["skipped", "timeout"] {
            XCTAssertEqual(SecretaryOwnerEvent.decode([
                "type": "owner_question_resolved", "questionId": "q1", "outcome": outcome,
            ]), .resolved(questionID: "q1", outcome: .init(rawValue: outcome)!, maskedText: nil))
        }
        XCTAssertEqual(SecretaryOwnerEvent.decode([
            "type": "whisper_ack", "whisperId": "w1", "maskedText": "мой телефон — ***0112", "status": "spoken",
        ]), .whisperAck(id: "w1", maskedText: "мой телефон — ***0112", status: .spoken))
        // Malformed events are ignored, never rendered.
        XCTAssertNil(SecretaryOwnerEvent.decode(["type": "owner_question", "questionId": "q1"]))
        XCTAssertNil(SecretaryOwnerEvent.decode(["type": "owner_question_resolved", "questionId": "q1", "outcome": "?"]))
        XCTAssertNil(SecretaryOwnerEvent.decode(["type": "whisper_ack", "whisperId": "w1", "maskedText": " "]))
    }

    func testOwnerQuestionShowsThirtySecondCountdownAndSkipInsidePanelWithoutCoveringFeed() throws {
        var clock = start
        let controller = makeVisible()
        controller.now = { clock }
        controller.upsertTurn(id: "g1", role: "guest",
                              text: "Can you verify the last four digits of the SSN?", translation: nil)
        controller.receive(question())
        controller.view.layoutIfNeeded()

        let panel = try find("panel-secretary-owner", in: controller.view)
        let questionLabel = try find("text-secretary-owner-question", in: controller.view, as: UILabel.self)
        let countdown = try find("text-secretary-owner-countdown", in: controller.view, as: UILabel.self)
        let skip = try find("button-secretary-owner-skip", in: controller.view, as: UIButton.self)
        XCTAssertFalse(isHidden(questionLabel))
        XCTAssertEqual(questionLabel.text, String(format: NSLocalizedString("secretary.live.owner.katya", comment: ""),
                                                  "Банк просит последние 4 цифры SSN. Что ответить?"))
        XCTAssertEqual(countdown.text, String(format: NSLocalizedString("secretary.live.owner.waiting", comment: ""), 30))
        XCTAssertFalse(isHidden(skip))
        XCTAssertEqual(skip.configuration?.title, NSLocalizedString("secretary.live.owner.skip", comment: ""))
        XCTAssertTrue(questionLabel.isDescendant(of: panel) && countdown.isDescendant(of: panel)
                      && skip.isDescendant(of: panel), "One panel, no separate cards")

        clock = start.addingTimeInterval(6)
        controller.refreshClock()
        XCTAssertEqual(countdown.text, String(format: NSLocalizedString("secretary.live.owner.waiting", comment: ""), 24))

        // The panel sits below the transcript; nothing overlays the feed.
        let scroll = try find("scroll-secretary-live-transcript", in: controller.view, as: UIScrollView.self)
        XCTAssertFalse(panel.isDescendant(of: scroll))
        let panelFrame = panel.convert(panel.bounds, to: controller.view)
        let feedFrame = scroll.convert(scroll.bounds, to: controller.view)
        XCTAssertGreaterThan(feedFrame.height, 100, "The transcript keeps the top of the screen")
        XCTAssertGreaterThanOrEqual(panelFrame.minY, feedFrame.maxY)
        let input = try find("row-secretary-whisper", in: controller.view)
        XCTAssertGreaterThanOrEqual(input.convert(input.bounds, to: controller.view).minY, panelFrame.maxY)
        let controls = try find("bar-secretary-live-controls", in: controller.view)
        XCTAssertGreaterThanOrEqual(controls.convert(controls.bounds, to: controller.view).minY,
                                    input.convert(input.bounds, to: controller.view).maxY)
        XCTAssertNotNil(try? find("button-secretary-live-speaker", in: controls))
        XCTAssertNotNil(try? find("button-secretary-live-end", in: controls))
        XCTAssertNotNil(try? find("button-secretary-live-takeover", in: controls))
        XCTAssertEqual(SecretaryLiveCallCenter.shared.awaitingOwnerReply, false,
                       "Center only tracks a task it knows about")
        controller.viewWillDisappear(false)
    }

    func testResolvedAndWhisperAckRenderMaskedTextInPanel() throws {
        SecretaryLiveCallCenter.shared.begin(makeTask())
        let controller = makeVisible()
        controller.receive(["type": "whisper_ack", "whisperId": "w1",
                            "maskedText": "мой телефон для связи — ***0112", "status": "queued"])
        controller.receive(["type": "whisper_ack", "whisperId": "w1",
                            "maskedText": "мой телефон для связи — ***0112", "status": "spoken"])
        let you = String(format: NSLocalizedString("secretary.live.owner.you", comment: ""),
                         "мой телефон для связи — ***0112")
        XCTAssertEqual(visibleTexts(controller.view).filter { $0 == you }.count, 1, "Ack is shown once, as spoken")

        controller.receive(question())
        XCTAssertTrue(SecretaryLiveCallCenter.shared.awaitingOwnerReply)
        controller.receive(["type": "owner_question_resolved", "questionId": "q1",
                            "outcome": "answered", "maskedText": "***4567"])
        let entries = visibleTexts(controller.view)
        XCTAssertTrue(entries.contains(String(format: NSLocalizedString("secretary.live.owner.you", comment: ""),
                                              "***4567")))
        XCTAssertTrue(isHidden(try find("text-secretary-owner-question", in: controller.view)))
        XCTAssertTrue(isHidden(try find("text-secretary-owner-countdown", in: controller.view)))
        XCTAssertFalse(SecretaryLiveCallCenter.shared.awaitingOwnerReply)

        // A late duplicate question for a closed id does not reopen it.
        controller.receive(question())
        XCTAssertTrue(isHidden(try find("text-secretary-owner-question", in: controller.view)))

        controller.receive(question("q2"))
        controller.receive(["type": "owner_question_resolved", "questionId": "q2", "outcome": "timeout"])
        XCTAssertTrue(visibleTexts(controller.view).contains(NSLocalizedString("secretary.live.owner.timeout", comment: "")))
        controller.receive(question("q3"))
        controller.receive(["type": "owner_question_resolved", "questionId": "q3", "outcome": "skipped"])
        XCTAssertTrue(visibleTexts(controller.view).contains(NSLocalizedString("secretary.live.owner.skipped", comment: "")))
        controller.viewWillDisappear(false)
    }

    // MARK: - Sending: whisper vs owner-reply, skip, 422

    func testSkipSendsOwnerReplySkipAndClosesQuestion() async throws {
        let requests = Requests()
        let controller = makeVisible(api: makeAPI(requests, response: [
            "ok": true, "questionId": "q1", "outcome": "skipped", "status": "spoken",
        ]))
        controller.receive(question())
        try find("button-secretary-owner-skip", in: controller.view, as: UIButton.self)
            .sendActions(for: .touchUpInside)
        await controller.ownerSendTask?.value
        XCTAssertEqual(requests.items.count, 1)
        XCTAssertEqual(requests.items.first?.url?.path, "/api/secretary/tasks/katya-fixture/owner-reply")
        XCTAssertEqual(requests.items.first?.httpMethod, "POST")
        XCTAssertEqual(requests.items.first?.value(forHTTPHeaderField: "Authorization"), "Bearer offline")
        XCTAssertEqual(requests.bodies.first?["questionId"] as? String, "q1")
        XCTAssertEqual(requests.bodies.first?["action"] as? String, "skip")
        XCTAssertNil(controller.ownerChannel.question)
        XCTAssertTrue(visibleTexts(controller.view).contains(NSLocalizedString("secretary.live.owner.skipped", comment: "")))
        controller.viewWillDisappear(false)
    }

    func testTextGoesToWhisperWithoutQuestionAndToOwnerReplyWithQuestion() async throws {
        let requests = Requests()
        let controller = makeVisible(api: makeAPI(requests, response: [
            "ok": true, "whisperId": "w9", "questionId": "q1", "outcome": "answered",
            "maskedText": "мой телефон — ***0112", "status": "spoken",
        ]))
        let field = try find("field-secretary-whisper", in: controller.view, as: UITextField.self)
        let send = try find("button-secretary-whisper-send", in: controller.view, as: UIButton.self)
        field.text = "мой телефон 9540000112"
        send.sendActions(for: .touchUpInside)
        await controller.ownerSendTask?.value
        XCTAssertEqual(requests.items.last?.url?.path, "/api/secretary/tasks/katya-fixture/whisper")
        XCTAssertEqual(requests.bodies.last?["text"] as? String, "мой телефон 9540000112")
        XCTAssertNil(requests.bodies.last?["questionId"])
        XCTAssertEqual(field.text ?? "", "")
        let texts = visibleTexts(controller.view)
        XCTAssertTrue(texts.contains(String(format: NSLocalizedString("secretary.live.owner.you", comment: ""),
                                            "мой телефон — ***0112")), "Only the server-masked text is shown")
        XCTAssertFalse(texts.contains { $0.contains("9540000112") })

        controller.receive(question())
        field.text = "4567"
        send.sendActions(for: .touchUpInside)
        await controller.ownerSendTask?.value
        XCTAssertEqual(requests.items.last?.url?.path, "/api/secretary/tasks/katya-fixture/owner-reply")
        XCTAssertEqual(requests.bodies.last?["questionId"] as? String, "q1")
        XCTAssertEqual(requests.bodies.last?["text"] as? String, "4567")
        XCTAssertNil(controller.ownerChannel.question)
        controller.viewWillDisappear(false)
    }

    func testSensitiveSecret422ShowsWarningNextToPanel() async throws {
        let requests = Requests()
        let api = makeAPI(requests, status: 422, response: [
            "code": "SENSITIVE_SECRET_BLOCKED", "error": "Katya never says secrets.",
        ])
        let controller = makeVisible(api: api)
        let field = try find("field-secretary-whisper", in: controller.view, as: UITextField.self)
        field.text = "PIN 1234"
        try find("button-secretary-whisper-send", in: controller.view, as: UIButton.self)
            .sendActions(for: .touchUpInside)
        await controller.ownerSendTask?.value
        let warning = try find("text-secretary-owner-warning", in: controller.view, as: UILabel.self)
        XCTAssertFalse(warning.isHidden)
        XCTAssertEqual(warning.text, NSLocalizedString("secretary.live.whisper.blocked", comment: ""))
        XCTAssertTrue(warning.isDescendant(of: try find("panel-secretary-owner", in: controller.view)))
        XCTAssertEqual(field.text ?? "", "", "The secret does not stay on screen")
        XCTAssertTrue(try find("button-secretary-live-end", in: controller.view, as: UIButton.self).isEnabled)

        // The API surfaces the dedicated error for both endpoints.
        do {
            _ = try await api.sendSecretaryOwnerReply(taskID: "t1", questionID: "q1", input: .text("CVV 123"))
            XCTFail("422 must throw")
        } catch APIError.secretarySensitiveSecretBlocked {
        } catch { XCTFail("Unexpected \(error)") }
        controller.viewWillDisappear(false)
    }

    func testPressAndHoldMutesPlaybackRecordsAndSendsAudioClip() async throws {
        let requests = Requests()
        let recorder = FakeRecorder()
        let controller = SecretaryLiveCallViewController(task: makeTask(), api: makeAPI(requests, response: [
            "ok": true, "whisperId": "w2", "maskedText": "перезвоните завтра", "status": "queued",
        ]))
        controller.whisperRecorderForTesting = recorder
        controller.microphoneAccessForTesting = { true }
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        controller.feedConnectionForTesting = {}
        controller.audioPlaybackConfigurationForTesting = { true }
        controller.viewDidAppear(false)

        let mic = try find("button-secretary-whisper-mic", in: controller.view, as: UIButton.self)
        XCTAssertEqual(mic.accessibilityLabel, NSLocalizedString("secretary.live.whisper.mic", comment: ""))
        XCTAssertEqual(recorder.started, 0, "No recording until the button is held")
        mic.sendActions(for: .touchDown)
        XCTAssertTrue(controller.isRecordingWhisper)
        XCTAssertTrue(SecretaryAudioPlayer.shared.isMuted, "Call audio is muted while recording")
        XCTAssertEqual(recorder.started, 1)
        mic.sendActions(for: .touchUpInside)
        XCTAssertFalse(controller.isRecordingWhisper)
        XCTAssertFalse(SecretaryAudioPlayer.shared.isMuted, "Listening resumes right after release")
        await controller.ownerSendTask?.value
        XCTAssertEqual(requests.items.last?.url?.path, "/api/secretary/tasks/katya-fixture/whisper")
        XCTAssertEqual(requests.bodies.last?["mimeType"] as? String, "audio/m4a")
        XCTAssertEqual(requests.bodies.last?["audioBase64"] as? String, recorder.clip.base64EncodedString())
        XCTAssertNil(requests.bodies.last?["text"])

        // A cancelled touch or leaving the screen discards the clip and unmutes.
        mic.sendActions(for: .touchDown)
        controller.viewWillDisappear(false)
        XCTAssertFalse(controller.isRecordingWhisper)
        XCTAssertFalse(SecretaryAudioPlayer.shared.isMuted)
        XCTAssertEqual(recorder.cancelled, 1)
        XCTAssertEqual(requests.items.count, 1)
    }

    func testDeniedMicrophoneShowsHintAndNeverRecords() throws {
        let recorder = FakeRecorder()
        let controller = SecretaryLiveCallViewController(task: makeTask())
        controller.whisperRecorderForTesting = recorder
        controller.microphoneAccessForTesting = { false }
        controller.loadViewIfNeeded()
        controller.feedConnectionForTesting = {}
        controller.audioPlaybackConfigurationForTesting = { true }
        controller.viewDidAppear(false)
        try find("button-secretary-whisper-mic", in: controller.view, as: UIButton.self)
            .sendActions(for: .touchDown)
        XCTAssertEqual(recorder.started, 0)
        XCTAssertFalse(SecretaryAudioPlayer.shared.isMuted)
        XCTAssertEqual(try find("text-secretary-owner-warning", in: controller.view, as: UILabel.self).text,
                       NSLocalizedString("secretary.live.whisper.mic_denied", comment: ""))
        controller.viewWillDisappear(false)
    }

    // MARK: - 4. Translations in the feed

    func testFeedShowsOriginalAndTranslationFromSubtitle() throws {
        let controller = makeVisible()
        controller.receive(["type": "turn", "turnId": "s1", "role": "secretary",
                            "text": "Hi, I'm calling about a card payment."])
        controller.receive(["type": "subtitle", "turnId": "s1", "language": "ru",
                            "translation": "Звоню насчёт платежа по карте."])
        // A subtitle that arrives before its turn waits for it.
        controller.receive(["type": "subtitle", "turnId": "g1", "language": "ru",
                            "translation": "Назовите последние 4 цифры."])
        controller.receive(["type": "turn", "turnId": "g1", "role": "guest",
                            "text": "Can you verify the last four digits?"])
        let texts = visibleTexts(controller.view)
        for expected in ["Hi, I'm calling about a card payment.", "Звоню насчёт платежа по карте.",
                         "Can you verify the last four digits?", "Назовите последние 4 цифры."] {
            XCTAssertTrue(texts.contains(expected), expected)
        }
        let feed = try find("feed-secretary-live-transcript", in: controller.view, as: UIStackView.self)
        XCTAssertEqual(feed.arrangedSubviews.count, 2)
        let roles = visibleTexts(feed)
        XCTAssertTrue(roles.contains(NSLocalizedString("secretary.live.role.secretary", comment: "").uppercased()))
        XCTAssertTrue(roles.contains(NSLocalizedString("secretary.live.role.guest", comment: "").uppercased()))
        // Katya's bubble is on the right, the other party's on the left (mockup).
        let katyaRow = try XCTUnwrap(feed.arrangedSubviews.first as? UIStackView)
        XCTAssertEqual(katyaRow.arrangedSubviews.last?.accessibilityIdentifier, "card-secretary-turn-secretary")
        let guestRow = try XCTUnwrap(feed.arrangedSubviews.last as? UIStackView)
        XCTAssertEqual(guestRow.arrangedSubviews.first?.accessibilityIdentifier, "card-secretary-turn-guest")
        controller.viewWillDisappear(false)
    }

    func testHeaderShowsKatyaTitleNumberAndTimer() throws {
        let controller = makeVisible(now: start.addingTimeInterval(134))
        controller.refreshClock()
        XCTAssertEqual(try find("text-secretary-live-title", in: controller.view, as: UILabel.self).text,
                       NSLocalizedString("secretary.live.title", comment: ""))
        XCTAssertEqual(try find("text-secretary-live-subtitle", in: controller.view, as: UILabel.self).text,
                       "+18005550142 · 02:14")
        controller.viewWillDisappear(false)
    }

    func testTakeoverIsHonestAndDoesNotEndTheCall() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let controller = SecretaryLiveCallViewController(task: makeTask())
        controller.feedConnectionForTesting = {}
        controller.audioPlaybackConfigurationForTesting = { true }
        window.rootViewController = controller
        window.makeKeyAndVisible()
        self.window = window
        controller.loadViewIfNeeded()
        var ended = 0
        controller.onCallEnded = { ended += 1 }
        let takeover = try find("button-secretary-live-takeover", in: controller.view, as: UIButton.self)
        takeover.sendActions(for: .touchUpInside)
        let alert = try XCTUnwrap(controller.presentedViewController as? UIAlertController)
        XCTAssertEqual(alert.message, NSLocalizedString("secretary.live.takeover.unavailable", comment: ""))
        XCTAssertEqual(ended, 0)
        XCTAssertTrue(try find("button-secretary-live-end", in: controller.view, as: UIButton.self).isEnabled)
        alert.dismiss(animated: false)
    }

    // MARK: - 5. Localization

    func testAllFiveLocalesHaveIdenticalKeysAndNewStrings() throws {
        let bundle = Bundle(for: SecretaryLiveCallViewController.self)
        func table(_ locale: String) throws -> [String: String] {
            let path = try XCTUnwrap(bundle.path(forResource: "Localizable", ofType: "strings",
                                                 inDirectory: nil, forLocalization: locale), locale)
            return try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String], locale)
        }
        let locales = ["en", "ru", "es", "kk", "uk"]
        let tables = try Dictionary(uniqueKeysWithValues: locales.map { ($0, try table($0)) })
        let reference = Set(tables["en"]!.keys)
        for locale in locales {
            XCTAssertEqual(Set(tables[locale]!.keys), reference, "Key set differs in \(locale)")
        }
        let newKeys = [
            "secretary.live.title", "secretary.live.owner.title", "secretary.live.owner.waiting",
            "secretary.live.owner.skip", "secretary.live.whisper.mic", "secretary.live.whisper.placeholder",
            "secretary.live.whisper.send", "secretary.live.takeover", "secretary.live.banner.title",
            "secretary.live.banner.open", "secretary.live.whisper.blocked", "secretary.live.banner.awaiting",
            "secretary.live.owner.you", "secretary.live.owner.katya", "secretary.live.takeover.unavailable",
        ]
        func placeholders(_ text: String) -> [String] {
            let regex = try! NSRegularExpression(pattern: "%(\\d\\$)?[@d]")
            return regex.matches(in: text, range: NSRange(text.startIndex..., in: text))
                .map { (text as NSString).substring(with: $0.range) }
        }
        for key in newKeys {
            for locale in locales {
                let value = try XCTUnwrap(tables[locale]?[key], "\(key) in \(locale)")
                XCTAssertFalse(value.isEmpty, "\(key) in \(locale)")
                XCTAssertEqual(placeholders(value), placeholders(tables["en"]![key]!), "\(key) in \(locale)")
            }
        }
        let ru = tables["ru"]!
        XCTAssertEqual(ru["secretary.live.title"], "Катя звонит")
        XCTAssertEqual(ru["secretary.live.owner.title"], "Вы и Катя")
        XCTAssertEqual(ru["secretary.live.owner.waiting"], "ждёт ответа · %d с")
        XCTAssertEqual(ru["secretary.live.owner.skip"], "Уточню позже")
        XCTAssertEqual(ru["secretary.live.whisper.mic"], "Шепнуть Кате")
        XCTAssertEqual(ru["secretary.live.whisper.placeholder"], "Шепнуть Кате…")
        XCTAssertEqual(ru["secretary.live.whisper.send"], "Отпр.")
        XCTAssertEqual(ru["secretary.live.takeover"], "Перехватить")
        XCTAssertEqual(ru["secretary.live.banner.title"], "Катя говорит · %@")
        XCTAssertEqual(ru["secretary.live.banner.open"], "Открыть")
        XCTAssertEqual(ru["secretary.live.whisper.blocked"], "Пароли, PIN, одноразовые коды и CVV Катя не произносит")
    }
}
