import XCTest
import UIKit
@testable import TalkHint

/// Task 013: a terminal "no answer" result must win over the audio-monitor
/// source warning. These tests never open a socket, start audio, dial, retry
/// or hang up: every network/audio entry point is replaced by a counting spy.
@MainActor
final class SecretaryLiveNoAnswerTests: XCTestCase {
    private var window: UIWindow?
    private var previousKeyWindow: UIWindow?

    private final class Spy {
        var feedSubscriptions = 0
        var playbackStarts = 0
        var enqueued = 0
        var ended = 0
    }

    override func tearDown() async throws {
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
        previousKeyWindow?.makeKey()
        previousKeyWindow = nil
        try await super.tearDown()
    }

    private func makeTask(status: String = "ringing", outcome: String? = nil) -> APIClient.SecretaryTask {
        APIClient.SecretaryTask(
            id: "no-answer-fixture", clientRequestId: nil,
            phoneNumber: "+15555550100", instruction: "No-answer fixture only",
            status: status, mode: "live", outcome: outcome, summary: nil,
            verifiedFacts: [], nextStep: nil, transcript: nil, transcriptTurns: [],
            translationLanguage: "ru", callId: nil, createdAt: nil, updatedAt: nil)
    }

    /// A visible monitor whose feed/audio/end entry points only increment counters.
    /// The legacy local-playback arm on first appearance is existing behaviour
    /// (not a call start); counters measure everything after it.
    private func makeVisible(task: APIClient.SecretaryTask? = nil,
                             spy: Spy) -> SecretaryLiveCallViewController {
        let controller = SecretaryLiveCallViewController(task: task ?? makeTask())
        controller.loadViewIfNeeded()
        controller.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        controller.onFeedSubscriptionRequested = { [unowned spy] in spy.feedSubscriptions += 1 }
        controller.feedConnectionForTesting = {}
        controller.audioPlaybackConfigurationForTesting = { [unowned spy] in spy.playbackStarts += 1; return true }
        controller.audioPlaybackIsReadyForTesting = { true }
        controller.audioEnqueueForTesting = { [unowned spy] _, _ in spy.enqueued += 1; return true }
        controller.onCallEnded = { [unowned spy] in spy.ended += 1 }
        controller.viewDidAppear(false)
        spy.playbackStarts = 0
        return controller
    }

    private func descendants(_ view: UIView) -> [UIView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    private func label(_ id: String, _ c: SecretaryLiveCallViewController) throws -> UILabel {
        try XCTUnwrap(descendants(c.view).first { $0.accessibilityIdentifier == id } as? UILabel)
    }

    private func button(_ id: String, _ c: SecretaryLiveCallViewController) throws -> UIButton {
        try XCTUnwrap(descendants(c.view).first { $0.accessibilityIdentifier == id } as? UIButton)
    }

    private var noAnswer: String { NSLocalizedString("secretary.live.result.no_answer", comment: "") }
    private var unknownSource: String { NSLocalizedString("secretary.live.source.unknown", comment: "") }

    private func unknownMonitor(_ connected: Bool? = nil) -> [String: Any] {
        var fields: [String: Any] = [
            "type": "monitor_state", "transport": "twilio-both-tracks",
            "sourceReconnectSupported": false, "guestReceived": false, "secretaryReceived": false,
        ]
        if let connected { fields["sourceConnected"] = connected }
        return fields
    }

    private func assertNoAnswer(_ c: SecretaryLiveCallViewController,
                                file: StaticString = #filePath, line: UInt = #line) throws {
        let status = try label("text-secretary-live-status", c)
        let source = try label("text-secretary-source-status", c)
        XCTAssertEqual(status.text, noAnswer, file: file, line: line)
        XCTAssertTrue(source.isHidden, "Monitor warning must not stay over the call result", file: file, line: line)
        XCTAssertFalse(descendants(c.view).contains {
            !$0.isHidden && ($0 as? UILabel)?.text == unknownSource
        }, file: file, line: line)
        XCTAssertTrue(try button("button-secretary-live-retry", c).isHidden, file: file, line: line)
        XCTAssertFalse(try button("button-secretary-live-end", c).isEnabled, file: file, line: line)
    }

    private func assertNoDialRetryOrAudio(_ spy: Spy, feeds: Int = 1,
                                          file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(spy.feedSubscriptions, feeds, "No extra subscription/retry", file: file, line: line)
        XCTAssertEqual(spy.playbackStarts, 0, "No audio start for an unanswered call", file: file, line: line)
        XCTAssertEqual(spy.enqueued, 0, file: file, line: line)
    }

    // MARK: - Pure result mapping

    func testResultMappingKeepsOtherTerminalResultsAndIgnoresActiveAttempts() {
        typealias C = SecretaryLiveCallViewController
        XCTAssertEqual(C.terminalResult(status: "no_answer", outcome: "not_reached"), "no_answer")
        XCTAssertEqual(C.terminalResult(status: "no-answer", outcome: nil), "no_answer")
        XCTAssertEqual(C.terminalResult(status: "NO-ANSWER", outcome: nil), "no_answer")
        XCTAssertEqual(C.terminalResult(status: "completed", outcome: "not_reached"), "no_answer")
        XCTAssertEqual(C.terminalResult(status: "unknown", outcome: "not_reached"), "no_answer")
        // Other terminal results unchanged.
        XCTAssertEqual(C.terminalResult(status: "busy", outcome: "not_reached"), "busy")
        XCTAssertEqual(C.terminalResult(status: "failed", outcome: "failed"), "failed")
        XCTAssertEqual(C.terminalResult(status: "cancelled", outcome: nil), "cancelled")
        XCTAssertEqual(C.terminalResult(status: "completed", outcome: "resolved"), "completed")
        XCTAssertEqual(C.resultTitle("busy"), NSLocalizedString("secretary.status.busy", comment: ""))
        XCTAssertEqual(C.resultTitle("failed"), NSLocalizedString("secretary.status.failed", comment: ""))
        XCTAssertEqual(C.resultTitle("cancelled"), NSLocalizedString("secretary.status.cancelled", comment: ""))
        XCTAssertEqual(C.resultTitle("completed"), NSLocalizedString("secretary.status.completed", comment: ""))
        XCTAssertEqual(C.resultTitle("no_answer"), noAnswer)
        // A stale outcome never ends an active attempt.
        for active in ["queued", "starting", "ringing", "calling", "connected", "in_progress", "finalizing"] {
            XCTAssertNil(C.terminalResult(status: active, outcome: "not_reached"), active)
        }
        XCTAssertNil(C.terminalResult(status: nil, outcome: "not_reached"))
    }

    func testLocalizedTextIsExactAndPresentInEveryLocale() throws {
        let bundle = Bundle(for: SecretaryLiveCallViewController.self)
        let expected = ["ru": "Не ответил", "en": "Did not answer", "uk": "Не відповів",
                        "es": "No contestó", "kk": "Жауап бермеді"]
        for (locale, text) in expected {
            let path = try XCTUnwrap(bundle.path(forResource: locale, ofType: "lproj"), locale)
            let localized = try XCTUnwrap(Bundle(path: path))
            let value = localized.localizedString(forKey: "secretary.live.result.no_answer",
                                                  value: "<missing>", table: nil)
            XCTAssertEqual(value, text, locale)
            XCTAssertFalse(value.contains("%"), "No placeholders in \(locale)")
        }
    }

    // MARK: - Feed scenarios

    func testTerminalStatusWithUnknownSourceShowsNoAnswer() throws {
        let spy = Spy()
        let c = makeVisible(spy: spy)
        c.receive(unknownMonitor())
        XCTAssertEqual(try label("text-secretary-source-status", c).text, unknownSource)
        c.receive(["type": "status", "status": "no_answer"])
        try assertNoAnswer(c)
        XCTAssertEqual(spy.ended, 1)
        assertNoDialRetryOrAudio(spy)
        c.viewWillDisappear(false)
    }

    func testSourceFalseAndLateMonitorStateCannotOverwriteNoAnswer() throws {
        let spy = Spy()
        let c = makeVisible(spy: spy)
        c.receive(unknownMonitor(false))
        c.receive(["type": "status", "status": "no-answer"])
        try assertNoAnswer(c)
        // Late monitor/feed/audio events after the result.
        c.receive(unknownMonitor())
        c.receive(unknownMonitor(false))
        c.applyMonitoring(unknownMonitor())
        c.receive(["type": "snapshot", "task": ["status": "ringing"], "monitoring": unknownMonitor()])
        c.receive(["type": "audio", "role": "guest",
                   "payload": Data(repeating: 0xff, count: 160).base64EncodedString()])
        c.reportAudioFailure("late_failure")
        c.resetFeedObservation()
        try assertNoAnswer(c)
        XCTAssertEqual(spy.ended, 1)
        assertNoDialRetryOrAudio(spy)
        c.viewWillDisappear(false)
        c.viewDidAppear(false)
        try assertNoAnswer(c)
        assertNoDialRetryOrAudio(spy)
    }

    func testMissedTerminalEventIsRecoveredFromTerminalSnapshot() throws {
        let spy = Spy()
        let c = makeVisible(spy: spy)
        c.receive(unknownMonitor())
        // No "status" event; the periodic snapshot carries the final task.
        c.receive(["type": "snapshot",
                   "task": ["status": "no_answer", "outcome": "not_reached"],
                   "monitoring": ["transport": "twilio-both-tracks", "sourceReconnectSupported": false,
                                  "guestReceived": false, "secretaryReceived": false]])
        try assertNoAnswer(c)
        XCTAssertEqual(spy.ended, 1)
        assertNoDialRetryOrAudio(spy)
        c.viewWillDisappear(false)
    }

    func testCompletedSnapshotWithNotReachedOutcomeShowsNoAnswer() throws {
        let spy = Spy()
        let c = makeVisible(spy: spy)
        c.receive(["type": "snapshot",
                   "task": ["status": "completed", "outcome": "not_reached"],
                   "monitoring": ["sourceConnected": false, "sourceReconnectSupported": false]])
        try assertNoAnswer(c)
        assertNoDialRetryOrAudio(spy)
        c.viewWillDisappear(false)
    }

    func testReopenedScreenForTerminalTaskShowsNoAnswerWithoutFeedOrAudio() throws {
        let spy = Spy()
        let c = makeVisible(task: makeTask(status: "no_answer", outcome: "not_reached"), spy: spy)
        try assertNoAnswer(c)
        assertNoDialRetryOrAudio(spy, feeds: 0)
        XCTAssertEqual(spy.ended, 1)
    }

    func testActiveCallWithUnknownSourceKeepsHonestWarningAndEnd() throws {
        let spy = Spy()
        // A stale not_reached outcome from an earlier attempt on an active task.
        let c = makeVisible(task: makeTask(status: "ringing", outcome: "not_reached"), spy: spy)
        c.receive(unknownMonitor())
        c.receive(["type": "snapshot", "task": ["status": "connected", "outcome": "not_reached"],
                   "monitoring": ["sourceReconnectSupported": false]])
        c.receive(["type": "status", "status": "connected"])
        let status = try label("text-secretary-live-status", c)
        let source = try label("text-secretary-source-status", c)
        XCTAssertNotEqual(status.text, noAnswer)
        XCTAssertFalse(source.isHidden)
        XCTAssertEqual(source.text, unknownSource)
        XCTAssertTrue(try button("button-secretary-live-end", c).isEnabled)
        XCTAssertEqual(spy.ended, 0)
        assertNoDialRetryOrAudio(spy)
        c.viewWillDisappear(false)
    }

    func testOtherTerminalResultsAreUnchanged() throws {
        let cases = ["busy": "secretary.status.busy", "failed": "secretary.status.failed",
                     "cancelled": "secretary.status.cancelled", "completed": "secretary.status.completed"]
        for (status, key) in cases {
            let spy = Spy()
            let c = makeVisible(spy: spy)
            c.receive(unknownMonitor())
            c.receive(["type": "status", "status": status])
            XCTAssertEqual(try label("text-secretary-live-status", c).text,
                           NSLocalizedString(key, comment: ""), status)
            XCTAssertEqual(spy.ended, 1, status)
            assertNoDialRetryOrAudio(spy)
            c.viewWillDisappear(false)
        }
    }

    // MARK: - Snapshots (attachments)

    func testNoAnswerSnapshotsLightDarkAndLargeText() throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        previousKeyWindow = scene.windows.first { $0.isKeyWindow }
        for (name, dark, large) in [("light", false, false), ("dark", true, false), ("large-text", false, true)] {
            let spy = Spy()
            let c = makeVisible(spy: spy)
            c.receive(unknownMonitor())
            c.receive(["type": "status", "status": "no_answer"])
            let container = UIViewController()
            container.addChild(c)
            container.view.addSubview(c.view)
            c.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
            c.didMove(toParent: container)
            if large {
                container.setOverrideTraitCollection(
                    UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraLarge), forChild: c)
            }
            let window = UIWindow(windowScene: scene)
            window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
            window.overrideUserInterfaceStyle = dark ? .dark : .light
            window.rootViewController = container
            self.window = window
            window.makeKeyAndVisible()
            window.layoutIfNeeded()
            try assertNoAnswer(c)
            let status = try label("text-secretary-live-status", c)
            XCTAssertGreaterThan(status.bounds.width, 0, name)
            XCTAssertGreaterThanOrEqual(status.intrinsicContentSize.width, 1, name)
            let format = UIGraphicsImageRendererFormat()
            format.scale = 3
            let image = UIGraphicsImageRenderer(size: window.bounds.size, format: format).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            let attachment = XCTAttachment(image: image)
            attachment.name = "Secretary-live-no-answer-\(name)"
            attachment.lifetime = .keepAlways
            add(attachment)
            assertNoDialRetryOrAudio(spy)
            window.isHidden = true
            window.rootViewController = nil
        }
    }
}
