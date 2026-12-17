import XCTest
import UIKit
@testable import TalkHint

/// 040: «Продиктовать номер» on the Translator keypad — the typed digits go to
/// `POST /api/translator/<callSid>/speak-digits` and are spoken with the clone.
@MainActor
final class TranslatorSpeakDigitsTests: XCTestCase {
    func testKeypadFromTranslatorHasSpeakDigitsButton() throws {
        let (vc, window) = host(TranslatorViewController(callerName: "Fixture", callSid: "CA123",
                                                         isCallConnected: { true }, dtmfSend: { _, _ in },
                                                         speakDigitsSend: { _, _ in }))
        defer { window.isHidden = true }
        let keypad = try openKeypad(vc)
        let button = try XCTUnwrap(button(keypad, "button-translator-speak-digits"))
        XCTAssertEqual(button.title(for: .normal)?.trimmingCharacters(in: .whitespaces),
                       NSLocalizedString("translator.speak_digits", comment: ""))
        XCTAssertTrue(button.isEnabled)
        XCTAssertFalse(keypad.isSpeakMode)
        // First tap in tone mode switches the keypad to dictation (no DTMF).
        button.sendActions(for: .touchUpInside)
        XCTAssertTrue(keypad.isSpeakMode)
        XCTAssertFalse(button.isEnabled, "nothing typed yet")
    }

    func testKeypadWithoutSpeakSenderHasNoSpeakButton() throws {
        let (vc, window) = host(TranslatorViewController(callerName: "Fixture", callSid: "CA123",
                                                         isCallConnected: { true }, dtmfSend: { _, _ in }))
        defer { window.isHidden = true }
        let keypad = try openKeypad(vc)
        XCTAssertNil(button(keypad, "button-translator-speak-digits"))
    }

    func testTypedDigitsAreSpokenWithoutDtmfAndFieldClearsOn200() async throws {
        var spoken: [(String, String)] = []
        let done = expectation(description: "spoken")
        let (vc, window) = host(TranslatorViewController(
            callerName: "Fixture", callSid: "CA123", isCallConnected: { true },
            dtmfSend: { _, _ in XCTFail("dictation must not send DTMF") },
            speakDigitsSend: { digits, sid in spoken.append((digits, sid)); done.fulfill() }))
        defer { window.isHidden = true }
        let keypad = try openKeypad(vc)
        keypad.setSpeakMode(true)
        for digit in ["5", "5", "5", "2", "1", "8", "#"] {
            button(keypad, "incall-dtmf-\(digit)")?.sendActions(for: .touchUpInside)
        }
        button(keypad, "incall-keypad-backspace")?.sendActions(for: .touchUpInside)
        XCTAssertEqual(keypad.speakBuffer, "555218")
        XCTAssertEqual(label(keypad, "incall-keypad-digits")?.text, "555218")
        button(keypad, "button-translator-speak-digits")?.sendActions(for: .touchUpInside)
        await fulfillment(of: [done], timeout: 2)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(spoken.map(\.0), ["555218"])
        XCTAssertEqual(spoken.map(\.1), ["CA123"])
        XCTAssertEqual(keypad.speakBuffer, "")
        XCTAssertTrue((label(keypad, "incall-keypad-digits")?.text ?? "").isEmpty)
        XCTAssertEqual(label(keypad, "incall-keypad-error")?.isHidden, true)
        XCTAssertTrue(vc.presentedViewController === keypad)
    }

    func testDictationIsCappedAtTwentyDigits() throws {
        let (vc, window) = host(TranslatorViewController(callerName: "F", callSid: "CA1", isCallConnected: { true },
                                                         dtmfSend: { _, _ in }, speakDigitsSend: { _, _ in }))
        defer { window.isHidden = true }
        let keypad = try openKeypad(vc)
        keypad.setSpeakMode(true)
        for _ in 0..<25 { button(keypad, "incall-dtmf-1")?.sendActions(for: .touchUpInside) }
        XCTAssertEqual(keypad.speakBuffer.count, 20)
    }

    func testServerErrorIsShownKeepsDigitsAndKeypad() async throws {
        let failed = expectation(description: "failed")
        let (vc, window) = host(TranslatorViewController(
            callerName: "Fixture", callSid: "CA123", isCallConnected: { true }, dtmfSend: { _, _ in },
            speakDigitsSend: { _, _ in
                failed.fulfill()
                throw APIError.http(409, "clone_not_configured")
            }))
        defer { window.isHidden = true }
        let keypad = try openKeypad(vc)
        keypad.setSpeakMode(true)
        button(keypad, "incall-dtmf-7")?.sendActions(for: .touchUpInside)
        button(keypad, "button-translator-speak-digits")?.sendActions(for: .touchUpInside)
        await fulfillment(of: [failed], timeout: 2)
        try await Task.sleep(nanoseconds: 100_000_000)
        let error = label(keypad, "incall-keypad-error")
        XCTAssertEqual(error?.isHidden, false)
        XCTAssertEqual(error?.text, NSLocalizedString("translator.speak_digits.no_clone", comment: ""))
        XCTAssertEqual(keypad.speakBuffer, "7")
        XCTAssertFalse(keypad.isSpeaking)
        XCTAssertTrue(vc.presentedViewController === keypad)
    }

    func testUnavailableCallOrInvalidDigitsAreNotSent() async {
        let send: TranslatorViewController.SpeakDigitsSend = { _, _ in XCTFail("must not send") }
        let unavailable = NSLocalizedString("incall.keypad.unavailable", comment: "")
        let noSid = await TranslatorViewController(callerName: "F", callSid: nil, isCallConnected: { true },
                                                   speakDigitsSend: send).speakDigits("1")
        XCTAssertEqual(noSid, unavailable)
        let offline = await TranslatorViewController(callerName: "F", callSid: "CA1", isCallConnected: { false },
                                                     speakDigitsSend: send).speakDigits("1")
        XCTAssertEqual(offline, unavailable)
        let vc = TranslatorViewController(callerName: "F", callSid: "CA1", isCallConnected: { true },
                                          speakDigitsSend: send)
        let tooLong = await vc.speakDigits(String(repeating: "1", count: 21))
        XCTAssertEqual(tooLong, unavailable)
        let letters = await vc.speakDigits("12a")
        XCTAssertEqual(letters, unavailable)
        XCTAssertTrue(TranslatorViewController.isValidSpokenDigits("*#0123456789"))
        XCTAssertFalse(TranslatorViewController.isValidSpokenDigits(""))
    }

    func testSpeakDigitsRequestPostsDigitsToCallPathWithBearer() async throws {
        var requests = 0
        let client = APIClient(transport: { req in
            requests += 1
            XCTAssertEqual(req.url?.path, "/api/translator/CA123/speak-digits")
            XCTAssertEqual(req.httpMethod, "POST")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-session")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Content-Type"), "application/json")
            let body = try XCTUnwrap(req.httpBody)
            let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
            XCTAssertEqual(json, ["digits": "5552187485"])
            let ok = Data(("{\"ok\":true,\"digits\":\"5552187485\",\"spokenText\":\"five five five, two one eight, "
                + "seven four eight five\",\"responseId\":\"speak-digits-1\"}").utf8)
            return (ok, HTTPURLResponse(url: req.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "fixture-session" })
        try await client.speakTranslatorDigits(digits: "5552187485", callSid: "CA123")
        XCTAssertEqual(requests, 1)
    }

    func testSpeakDigitsRequestNon2xxThrows() async {
        let client = APIClient(transport: { req in
            (Data("{\"error\":\"guest_not_connected\"}".utf8),
             HTTPURLResponse(url: req.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "fixture-session" })
        do {
            try await client.speakTranslatorDigits(digits: "1", callSid: "CA123")
            XCTFail("409 must surface as an error")
        } catch APIError.http(let status, let code) {
            XCTAssertEqual(status, 409)
            XCTAssertEqual(code, "guest_not_connected")
        } catch {
            XCTFail("Unexpected error \(error)")
        }
    }

    func testSpeakDigitsStringsInAllFiveLocales() throws {
        let expected = [
            "en": "Speak Number",
            "ru": "Продиктовать номер",
            "es": "Dictar número",
            "kk": "Нөмірді дауыстап айту",
            "uk": "Продиктувати номер",
        ]
        let app = Bundle(for: TranslatorViewController.self)
        for (locale, text) in expected {
            let path = try XCTUnwrap(app.path(forResource: locale, ofType: "lproj"), locale)
            let bundle = try XCTUnwrap(Bundle(path: path))
            XCTAssertEqual(bundle.localizedString(forKey: "translator.speak_digits", value: "?", table: nil), text, locale)
            for key in ["translator.speak_digits.tones", "translator.speak_digits.delete",
                        "translator.speak_digits.error", "translator.speak_digits.no_clone"] {
                XCTAssertNotEqual(bundle.localizedString(forKey: key, value: "?", table: nil), "?", "\(locale) \(key)")
            }
        }
    }

    // MARK: - Helpers

    private func host(_ vc: TranslatorViewController) -> (TranslatorViewController, UIWindow) {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = vc
        window.makeKeyAndVisible()
        return (vc, window)
    }

    private func openKeypad(_ vc: TranslatorViewController) throws -> InCallKeypadViewController {
        views(vc.view).compactMap { $0 as? UIButton }
            .first { $0.accessibilityIdentifier == "button-translator-keypad" }?
            .sendActions(for: .touchUpInside)
        let keypad = try XCTUnwrap(vc.presentedViewController as? InCallKeypadViewController)
        keypad.loadViewIfNeeded()
        return keypad
    }

    private func button(_ vc: UIViewController, _ id: String) -> UIButton? {
        views(vc.view).compactMap { $0 as? UIButton }.first { $0.accessibilityIdentifier == id }
    }

    private func label(_ vc: UIViewController, _ id: String) -> UILabel? {
        views(vc.view).compactMap { $0 as? UILabel }.first { $0.accessibilityIdentifier == id }
    }

    private func views(_ root: UIView) -> [UIView] {
        [root] + root.subviews.flatMap { views($0) }
    }
}
