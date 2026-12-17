import XCTest
import UIKit
@testable import TalkHint

/// 039: «Говорю сам» push-to-talk on the Translator screen sends
/// `POST /api/translator/<callSid>/passthrough` with `on: true` / `on: false`.
@MainActor
final class TranslatorSpeakSelfTests: XCTestCase {
    private final class Recorder {
        var calls: [(Bool, String)] = []
    }

    func testSpeakSelfButtonExistsWithIdleTitle() throws {
        let (vc, window) = host(TranslatorViewController(callerName: "F", callSid: "CA123",
                                                         isCallConnected: { true },
                                                         passthroughSend: { _, _ in }))
        defer { window.isHidden = true }
        let button = try XCTUnwrap(speakSelf(vc))
        XCTAssertTrue(button.isEnabled)
        XCTAssertEqual(button.title(for: .normal), NSLocalizedString("translator.speak_self", comment: ""))
        XCTAssertFalse(vc.isSpeakingSelf)
    }

    func testPressHighlightsAndReleaseClearsWithOnThenOffRequests() async throws {
        let recorder = Recorder()
        let two = expectation(description: "on + off")
        two.expectedFulfillmentCount = 2
        let (vc, window) = host(TranslatorViewController(
            callerName: "F", callSid: "CA123", isCallConnected: { true },
            passthroughSend: { on, sid in recorder.calls.append((on, sid)); two.fulfill() }))
        defer { window.isHidden = true }
        let button = try XCTUnwrap(speakSelf(vc))
        let idleColor = button.backgroundColor

        button.sendActions(for: .touchDown)
        XCTAssertTrue(vc.isSpeakingSelf)
        XCTAssertEqual(button.title(for: .normal), NSLocalizedString("translator.speak_self_active", comment: ""))
        XCTAssertEqual(button.backgroundColor, .systemRed)
        let dot = views(vc.view).first { $0.accessibilityIdentifier == "indicator-translator-speak-self-live" }
        XCTAssertEqual(dot?.isHidden, false)

        button.sendActions(for: .touchUpInside)
        XCTAssertFalse(vc.isSpeakingSelf)
        XCTAssertEqual(button.title(for: .normal), NSLocalizedString("translator.speak_self", comment: ""))
        XCTAssertEqual(button.backgroundColor, idleColor)
        XCTAssertEqual(dot?.isHidden, true)

        await fulfillment(of: [two], timeout: 2)
        XCTAssertEqual(recorder.calls.map(\.0), [true, false])
        XCTAssertEqual(recorder.calls.map(\.1), ["CA123", "CA123"])
    }

    func testTouchUpOutsideAndCancelAlsoRelease() async throws {
        let recorder = Recorder()
        let four = expectation(description: "two presses")
        four.expectedFulfillmentCount = 4
        let (vc, window) = host(TranslatorViewController(
            callerName: "F", callSid: "CA9", isCallConnected: { true },
            passthroughSend: { on, sid in recorder.calls.append((on, sid)); four.fulfill() }))
        defer { window.isHidden = true }
        let button = try XCTUnwrap(speakSelf(vc))
        button.sendActions(for: .touchDown)
        button.sendActions(for: .touchUpOutside)
        XCTAssertFalse(vc.isSpeakingSelf)
        button.sendActions(for: .touchDown)
        button.sendActions(for: .touchCancel)
        XCTAssertFalse(vc.isSpeakingSelf)
        await fulfillment(of: [four], timeout: 2)
        XCTAssertEqual(recorder.calls.map(\.0), [true, false, true, false])
    }

    func testServerAutoStopClearsHighlightWithoutRequest() async throws {
        XCTAssertEqual(TranslatorPhoneFeedStream.decode(#"{"type":"passthrough_state","on":false,"autoStopped":true}"#),
                       .passthroughState(on: false, autoStopped: true))
        XCTAssertEqual(TranslatorPhoneFeedStream.decode(#"{"type":"passthrough_state","on":true}"#),
                       .passthroughState(on: true, autoStopped: false))
        XCTAssertNil(TranslatorPhoneFeedStream.decode(#"{"type":"passthrough_state"}"#))

        let recorder = Recorder()
        let on = expectation(description: "on")
        let (vc, window) = host(TranslatorViewController(
            callerName: "F", callSid: "CA1", isCallConnected: { true },
            passthroughSend: { value, sid in recorder.calls.append((value, sid)); on.fulfill() }))
        defer { window.isHidden = true }
        let button = try XCTUnwrap(speakSelf(vc))
        button.sendActions(for: .touchDown)
        await fulfillment(of: [on], timeout: 2)
        vc.translatorPhoneFeed(TranslatorPhoneFeedStream(), didReceive: .passthroughState(on: false, autoStopped: true))
        XCTAssertFalse(vc.isSpeakingSelf)
        XCTAssertEqual(button.title(for: .normal), NSLocalizedString("translator.speak_self", comment: ""))
        // Releasing after the auto-stop must not send a second `off`.
        button.sendActions(for: .touchUpInside)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(recorder.calls.map(\.0), [true])
    }

    func testServerErrorClearsHighlightWithoutEndingCall() async throws {
        let failed = expectation(description: "on failed")
        let (vc, window) = host(TranslatorViewController(
            callerName: "F", callSid: "CA1", isCallConnected: { true },
            passthroughSend: { _, _ in failed.fulfill(); throw APIError.http(409, "guest_not_connected") }))
        defer { window.isHidden = true }
        let button = try XCTUnwrap(speakSelf(vc))
        button.sendActions(for: .touchDown)
        XCTAssertTrue(vc.isSpeakingSelf)
        await fulfillment(of: [failed], timeout: 2)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertFalse(vc.isSpeakingSelf)
        XCTAssertNotNil(vc.view.window)
        XCTAssertEqual(button.title(for: .normal), NSLocalizedString("translator.speak_self", comment: ""))
    }

    func testTeardownWhileActiveSendsOff() async throws {
        let recorder = Recorder()
        let two = expectation(description: "on + off")
        two.expectedFulfillmentCount = 2
        let (vc, window) = host(TranslatorViewController(
            callerName: "F", callSid: "CA7", isCallConnected: { true },
            passthroughSend: { on, sid in recorder.calls.append((on, sid)); two.fulfill() }))
        defer { window.isHidden = true }
        try XCTUnwrap(speakSelf(vc)).sendActions(for: .touchDown)
        vc.teardown()
        XCTAssertFalse(vc.isSpeakingSelf)
        await fulfillment(of: [two], timeout: 2)
        XCTAssertEqual(recorder.calls.map(\.0), [true, false])
        XCTAssertEqual(recorder.calls.map(\.1), ["CA7", "CA7"])
    }

    func testMissingCallSidOrSenderDisablesButton() throws {
        let send: TranslatorViewController.PassthroughSend = { _, _ in XCTFail("must not send") }
        for vc in [TranslatorViewController(callerName: "F", callSid: nil, passthroughSend: send),
                   TranslatorViewController(callerName: "F", callSid: "CA1", passthroughSend: nil)] {
            vc.loadViewIfNeeded()
            XCTAssertEqual(speakSelf(vc)?.isEnabled, false)
            XCTAssertFalse(vc.beginSpeakSelf())
            XCTAssertFalse(vc.isSpeakingSelf)
        }
    }

    func testPassthroughRequestPostsOnFlagToCallPathWithBearer() async throws {
        var bodies: [[String: Bool]] = []
        let client = APIClient(transport: { req in
            XCTAssertEqual(req.url?.path, "/api/translator/CA123/passthrough")
            XCTAssertEqual(req.httpMethod, "POST")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-session")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Content-Type"), "application/json")
            let body = try XCTUnwrap(req.httpBody)
            bodies.append(try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Bool]))
            let ok = Data("{\"ok\":true,\"on\":false,\"framesForwarded\":42}".utf8)
            return (ok, HTTPURLResponse(url: req.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "fixture-session" })
        try await client.setTranslatorPassthrough(on: true, callSid: "CA123")
        try await client.setTranslatorPassthrough(on: false, callSid: "CA123")
        XCTAssertEqual(bodies, [["on": true], ["on": false]])
    }

    func testPassthroughRequestNon2xxThrows() async {
        let client = APIClient(transport: { req in
            (Data("{\"error\":\"guest_not_connected\"}".utf8),
             HTTPURLResponse(url: req.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "fixture-session" })
        do {
            try await client.setTranslatorPassthrough(on: true, callSid: "CA123")
            XCTFail("409 must surface as an error")
        } catch APIError.http(let status, _) {
            XCTAssertEqual(status, 409)
        } catch {
            XCTFail("Unexpected error \(error)")
        }
    }

    func testSpeakSelfStringsInAllFiveLocales() throws {
        let expected: [String: (String, String)] = [
            "en": ("Speak Myself", "Live Voice"),
            "ru": ("Говорю сам", "Живой голос"),
            "es": ("Hablar yo", "Voz en vivo"),
            "kk": ("Өзім айтамын", "Тірі дауыс"),
            "uk": ("Говорю сам", "Живий голос"),
        ]
        let app = Bundle(for: TranslatorViewController.self)
        for (locale, pair) in expected {
            let path = try XCTUnwrap(app.path(forResource: locale, ofType: "lproj"), locale)
            let bundle = try XCTUnwrap(Bundle(path: path))
            XCTAssertEqual(bundle.localizedString(forKey: "translator.speak_self", value: "?", table: nil), pair.0, locale)
            XCTAssertEqual(bundle.localizedString(forKey: "translator.speak_self_active", value: "?", table: nil), pair.1, locale)
        }
    }

    private func host(_ vc: TranslatorViewController) -> (TranslatorViewController, UIWindow) {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = vc
        window.makeKeyAndVisible()
        return (vc, window)
    }

    private func speakSelf(_ vc: TranslatorViewController) -> UIButton? {
        views(vc.view).compactMap { $0 as? UIButton }
            .first { $0.accessibilityIdentifier == "button-translator-speak-self" }
    }

    private func views(_ root: UIView) -> [UIView] {
        [root] + root.subviews.flatMap { views($0) }
    }
}
