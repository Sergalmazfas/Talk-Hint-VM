import XCTest
import UIKit
@testable import TalkHint

/// 037: the server reports guest-leg progress over `/translator-feed`; the
/// Translator screen must not claim "Listening" before the guest answers.
@MainActor
final class TranslatorGuestStatusTests: XCTestCase {
    private let statuses = ["dialing", "ringing", "answered", "busy", "no_answer", "ended"]

    func testDecodesEveryGuestStatusWithRawStatus() {
        let raw = ["dialing": "initiated", "ringing": "ringing", "answered": "in-progress",
                   "busy": "busy", "no_answer": "no-answer", "ended": "completed"]
        for status in statuses {
            let json = #"{"type":"guest_status","callSid":"CA1","status":"\#(status)","rawStatus":"\#(raw[status]!)","at":1796840000000}"#
            XCTAssertEqual(TranslatorPhoneFeedStream.decode(json),
                           .guestStatus(status: status, rawStatus: raw[status]), status)
        }
    }

    func testGuestStatusWithoutRawStatusOrStatusField() {
        XCTAssertEqual(TranslatorPhoneFeedStream.decode(#"{"type":"guest_status","status":"answered"}"#),
                       .guestStatus(status: "answered", rawStatus: nil))
        XCTAssertEqual(TranslatorPhoneFeedStream.decode(#"{"type":"guest_status","status":"ringing","rawStatus":""}"#),
                       .guestStatus(status: "ringing", rawStatus: nil))
        XCTAssertNil(TranslatorPhoneFeedStream.decode(#"{"type":"guest_status"}"#))
        XCTAssertNil(TranslatorPhoneFeedStream.decode(#"{"type":"guest_status","status":""}"#))
    }

    func testSocketConnectAloneDoesNotShowListening() {
        let vc = TranslatorViewController(callerName: "Fixture")
        vc.loadViewIfNeeded()
        let listening = NSLocalizedString("translator.status.listening", comment: "")
        let stream = TranslatorPhoneFeedStream()
        vc.translatorPhoneFeedDidConnect(stream)
        XCTAssertNotEqual(vc.statusText, listening)
        XCTAssertEqual(vc.statusText, NSLocalizedString("translator.status.connecting", comment: ""))

        for status in ["dialing", "ringing"] {
            vc.translatorPhoneFeed(stream, didReceive: .guestStatus(status: status, rawStatus: nil))
            XCTAssertEqual(vc.statusText, TranslatorViewController.guestStatusText(status))
            vc.translatorPhoneFeedDidConnect(stream)
            XCTAssertNotEqual(vc.statusText, listening, "reconnect while \(status)")
        }
    }

    func testEveryGuestStatusUpdatesStatusLabel() {
        let vc = TranslatorViewController(callerName: "Fixture")
        vc.loadViewIfNeeded()
        let stream = TranslatorPhoneFeedStream()
        for status in statuses {
            vc.translatorPhoneFeed(stream, didReceive: .guestStatus(status: status, rawStatus: nil))
            let text = TranslatorViewController.guestStatusText(status)
            XCTAssertNotNil(text)
            XCTAssertEqual(vc.statusText, text)
            XCTAssertEqual(vc.guestStatus, status)
        }
        // Unknown statuses are ignored rather than shown raw.
        vc.translatorPhoneFeed(stream, didReceive: .guestStatus(status: "weird", rawStatus: nil))
        XCTAssertEqual(vc.statusText, TranslatorViewController.guestStatusText("ended"))
    }

    func testGuestStatusStringsAreExactInRussianAndEnglish() throws {
        let bundle = Bundle(for: TranslatorViewController.self)
        let expected: [String: [String: String]] = [
            "ru": ["dialing": "Звоню…", "ringing": "Гудки", "answered": "Соединено",
                   "no_answer": "Не ответили", "busy": "Занято", "ended": "Завершён"],
            "en": ["dialing": "Calling…", "ringing": "Ringing…", "answered": "Connected",
                   "no_answer": "No answer", "busy": "Busy", "ended": "Call ended"],
        ]
        for (locale, values) in expected {
            let path = try XCTUnwrap(bundle.path(forResource: locale, ofType: "lproj"), locale)
            let localized = try XCTUnwrap(Bundle(path: path))
            for (status, text) in values {
                XCTAssertEqual(localized.localizedString(forKey: "translator.guest.\(status)", value: "<missing>", table: nil),
                               text, "\(locale)/\(status)")
            }
        }
    }

    func testAllFiveLocalesHaveIdenticalKeys() throws {
        let bundle = Bundle(for: TranslatorViewController.self)
        var keysByLocale: [String: Set<String>] = [:]
        for locale in ["en", "ru", "es", "kk", "uk"] {
            let path = try XCTUnwrap(bundle.path(forResource: "Localizable", ofType: "strings",
                                                 inDirectory: nil, forLocalization: locale), locale)
            let dict = try XCTUnwrap(NSDictionary(contentsOfFile: path) as? [String: String], locale)
            keysByLocale[locale] = Set(dict.keys)
            for status in statuses {
                XCTAssertFalse((dict["translator.guest.\(status)"] ?? "").isEmpty, "\(locale)/\(status)")
            }
        }
        let english = try XCTUnwrap(keysByLocale["en"])
        for (locale, keys) in keysByLocale {
            XCTAssertEqual(keys.subtracting(english).sorted(), [], "extra keys in \(locale)")
            XCTAssertEqual(english.subtracting(keys).sorted(), [], "missing keys in \(locale)")
        }
    }
}
