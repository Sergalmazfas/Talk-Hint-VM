import XCTest
import UIKit
import AVFoundation
@testable import TalkHint

/// 037: one shared audio-output menu (iPhone / Speaker / headphones /
/// Bluetooth) on InCall, Translator and the Secretary live monitor, plus the
/// start-of-call rule that connected headphones/Bluetooth beat the speaker.
@MainActor
final class CallAudioRouteControlTests: XCTestCase {
    private typealias Control = CallAudioRouteControl
    private var window: UIWindow?

    override func tearDown() async throws {
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
        try await super.tearDown()
    }

    private func show(_ vc: UIViewController) {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = vc
        window.makeKeyAndVisible()
        vc.view.layoutIfNeeded()
        self.window = window
    }

    private func routeControl(in root: UIView, id: String) -> Control? {
        if let control = root as? Control, control.button.accessibilityIdentifier == id { return control }
        for sub in root.subviews { if let found = routeControl(in: sub, id: id) { return found } }
        return nil
    }

    private func port(_ type: AVAudioSession.Port, _ name: String = "", uid: String = UUID().uuidString) -> Control.Port {
        Control.Port(type: type, name: name, uid: uid)
    }

    // MARK: - Presence on the three screens

    func testInCallKeepsButtonAudioRouteIdentifierOnSharedControl() throws {
        let socket = KatHintProviderTests.PushSocket()
        let stream = CallHintStream(tokenProvider: { "t" }, socketFactory: { _ in socket })
        let vc = InCallViewController(callerName: "Tester", hintStream: stream)
        show(vc)
        defer { stream.disconnect() }
        let control = try XCTUnwrap(routeControl(in: vc.view, id: "button-audio-route"))
        XCTAssertFalse((control.caption.text ?? "").isEmpty)
        XCTAssertNotNil(control.button.image(for: .normal))
    }

    func testTranslatorUsesSharedControlWithCurrentDeviceCaption() throws {
        let vc = TranslatorViewController(callerName: "Fixture")
        show(vc)
        let control = try XCTUnwrap(routeControl(in: vc.view, id: "button-translator-audio-route"))
        XCTAssertFalse((control.caption.text ?? "").isEmpty)
        XCTAssertEqual(control.button.accessibilityLabel, control.caption.text)
    }

    func testSecretaryLiveUsesSharedControl() throws {
        let task = APIClient.SecretaryTask(
            id: "route-fixture", clientRequestId: nil,
            phoneNumber: "+15555550100", instruction: "Route fixture only",
            status: "completed", mode: "live", outcome: nil, summary: nil,
            verifiedFacts: [], nextStep: nil, transcript: nil, transcriptTurns: [],
            translationLanguage: "ru", callId: nil, createdAt: nil, updatedAt: nil)
        let vc = SecretaryLiveCallViewController(task: task)
        vc.loadViewIfNeeded()
        vc.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let control = try XCTUnwrap(routeControl(in: vc.view, id: "button-secretary-live-speaker"))
        XCTAssertFalse((control.caption.text ?? "").isEmpty)
    }

    // MARK: - Control behaviour with an injected route

    func testCaptionAndIconFollowCurrentRouteAndRouteChangeNotification() {
        var snapshot = Control.Snapshot(outputs: [port(.builtInReceiver, "Receiver")], inputs: [])
        let control = Control(accessibilityIdentifier: "fixture-route")
        control.snapshotProvider = { snapshot }
        control.refresh()
        XCTAssertEqual(control.caption.text, NSLocalizedString("incall.route.iphone", comment: ""))
        XCTAssertEqual(control.button.accessibilityValue, "receiver")

        snapshot.outputs = [port(.bluetoothHFP, "AirPods Pro")]
        NotificationCenter.default.post(name: AVAudioSession.routeChangeNotification, object: nil)
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        XCTAssertEqual(control.caption.text, "AirPods Pro")
        XCTAssertEqual(control.button.image(for: .normal), UIImage(systemName: "headphones"))
        XCTAssertEqual(control.button.accessibilityValue, "external")

        snapshot.outputs = [port(.builtInSpeaker, "Speaker")]
        control.refresh()
        XCTAssertEqual(control.caption.text, NSLocalizedString("incall.route.speaker", comment: ""))
        XCTAssertEqual(control.button.accessibilityValue, "speaker")

        snapshot.outputs = [port(.headphones, "Headphones")]
        control.refresh()
        XCTAssertEqual(control.caption.text, NSLocalizedString("incall.route.headphones", comment: ""))
    }

    func testMenuListsPhoneSpeakerAndConnectedDevicesOnce() {
        let snapshot = Control.Snapshot(
            outputs: [port(.bluetoothHFP, "AirPods", uid: "bt-1")],
            inputs: [port(.builtInMic, "iPhone Microphone"), port(.bluetoothHFP, "AirPods", uid: "bt-1"),
                     port(.headsetMic, "Headset Microphone"), port(.usbAudio, "USB DAC"), port(.carAudio, "Car")])
        let items = Control.choices(for: snapshot)
        XCTAssertEqual(items.map(\.title), [
            NSLocalizedString("incall.route.iphone", comment: ""),
            NSLocalizedString("incall.route.speaker", comment: ""),
            "AirPods", "Headset Microphone", "USB DAC", "Car",
        ])
        XCTAssertEqual(items.filter(\.selected).map(\.title), ["AirPods"])
        XCTAssertEqual(items[0].choice, .receiver)
        XCTAssertEqual(items[1].choice, .speaker)

        // Output-only A2DP headphones are still offered.
        let a2dp = Control.choices(for: Control.Snapshot(outputs: [port(.bluetoothA2DP, "Beats")], inputs: []))
        XCTAssertEqual(a2dp.map(\.title).last, "Beats")
        XCTAssertTrue(a2dp.last?.selected ?? false)

        let control = Control(accessibilityIdentifier: "fixture-route")
        control.snapshotProvider = { snapshot }
        let menu = control.makeMenu()
        XCTAssertEqual(menu.actions.count, items.count + 1)
        XCTAssertEqual(menu.actions.last?.style, .cancel)
    }

    func testSelectAppliesChoiceAndRespectsGate() {
        var applied: [Control.Choice] = []
        var selected: [Control.Choice] = []
        let control = Control(accessibilityIdentifier: "fixture-route")
        control.snapshotProvider = { Control.Snapshot(outputs: [], inputs: []) }
        control.applyChoice = { applied.append($0) }
        control.onRouteSelected = { selected.append($0) }
        control.select(.speaker)
        XCTAssertEqual(applied, [.speaker])
        XCTAssertEqual(selected, [.speaker])

        control.canChangeRoute = { false }
        control.select(.receiver)
        XCTAssertEqual(applied, [.speaker])

        struct Failure: Error {}
        var failures = 0
        control.canChangeRoute = { true }
        control.applyChoice = { _ in throw Failure() }
        control.onRouteFailure = { _, _ in failures += 1 }
        control.select(.receiver)
        XCTAssertEqual(failures, 1)
        XCTAssertEqual(selected, [.speaker])
    }

    // MARK: - Start-of-call routing rule

    func testConnectedHeadphonesOrBluetoothAreNeverOverriddenBySpeakerDefault() {
        let external: [AVAudioSession.Port] = [.headphones, .headsetMic, .bluetoothHFP, .bluetoothA2DP,
                                               .bluetoothLE, .usbAudio, .carAudio]
        for type in external {
            XCTAssertFalse(CallAudioRoutePolicy.shouldForceSpeaker(
                defaultSpeaker: true, userChoseSpeaker: false, outputs: [type], inputs: []), "\(type.rawValue) output")
            XCTAssertFalse(CallAudioRoutePolicy.shouldForceSpeaker(
                defaultSpeaker: true, userChoseSpeaker: false,
                outputs: [.builtInReceiver], inputs: [.builtInMic, type]), "\(type.rawValue) input")
        }
        // Nothing connected: the screen's speaker default applies.
        XCTAssertTrue(CallAudioRoutePolicy.shouldForceSpeaker(
            defaultSpeaker: true, userChoseSpeaker: false, outputs: [.builtInReceiver], inputs: [.builtInMic]))
        XCTAssertFalse(CallAudioRoutePolicy.shouldForceSpeaker(
            defaultSpeaker: false, userChoseSpeaker: false, outputs: [.builtInReceiver], inputs: [.builtInMic]))
        // An explicit user choice of the speaker is honoured even with a headset.
        XCTAssertTrue(CallAudioRoutePolicy.shouldForceSpeaker(
            defaultSpeaker: true, userChoseSpeaker: true, outputs: [.bluetoothHFP], inputs: [.bluetoothHFP]))
    }

    func testCallManagerAudioActivationDoesNotForceSpeaker() throws {
        // CallKit/Twilio start keeps the system route (headset/Bluetooth first);
        // only an explicit user action may call setSpeakerEnabled(true).
        let source = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("TalkHint/Calls/CallManager.swift"), encoding: .utf8)
        let activate = try XCTUnwrap(source.range(of: "didActivate audioSession"))
        let body = source[activate.lowerBound...].prefix(400)
        XCTAssertFalse(body.contains("overrideOutputAudioPort"))
        XCTAssertFalse(body.contains("setSpeakerEnabled"))
        XCTAssertFalse(source.contains(".defaultToSpeaker"))
    }
}
