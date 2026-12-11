import XCTest
import UIKit
@testable import TalkHint

/// 036: Translator calls are bridged by the server, so the keypad must send
/// DTMF through `POST /api/translator/dtmf` instead of `call.sendDigits`.
@MainActor
final class TranslatorDtmfTests: XCTestCase {
    func testTranslatorScreenHasKeypadButtonThatOpensKeypad() {
        let vc = TranslatorViewController(callerName: "Fixture", callSid: "CA123",
                                          isCallConnected: { true }, dtmfSend: { _, _ in })
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = vc
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let button = views(vc.view).compactMap { $0 as? UIButton }
            .first { $0.accessibilityIdentifier == "button-translator-keypad" }
        XCTAssertNotNil(button)
        XCTAssertEqual(button?.image(for: .normal), UIImage(systemName: "circle.grid.3x3.fill"))
        button?.sendActions(for: .touchUpInside)
        XCTAssertTrue(vc.presentedViewController is InCallKeypadViewController)
    }

    func testKeypadDigitsAreSentInOrderWithCallSid() async {
        var sent: [(String, String)] = []
        let done = expectation(description: "two digits sent")
        done.expectedFulfillmentCount = 2
        let vc = TranslatorViewController(callerName: "Fixture", callSid: "CA123",
                                          isCallConnected: { true },
                                          dtmfSend: { digits, sid in sent.append((digits, sid)); done.fulfill() })
        XCTAssertTrue(vc.sendKeypadDigits("1"))
        XCTAssertTrue(vc.sendKeypadDigits("#"))
        await fulfillment(of: [done], timeout: 2)
        XCTAssertEqual(sent.map(\.0), ["1", "#"])
        XCTAssertEqual(sent.map(\.1), ["CA123", "CA123"])
    }

    func testMissingCallSidDisconnectedOrInvalidDigitsAreUnavailable() {
        let send: TranslatorViewController.DtmfSend = { _, _ in XCTFail("must not send") }
        XCTAssertFalse(TranslatorViewController(callerName: "F", callSid: nil, isCallConnected: { true },
                                                dtmfSend: send).sendKeypadDigits("1"))
        XCTAssertFalse(TranslatorViewController(callerName: "F", callSid: "", isCallConnected: { true },
                                                dtmfSend: send).sendKeypadDigits("1"))
        XCTAssertFalse(TranslatorViewController(callerName: "F", callSid: "CA1", isCallConnected: { false },
                                                dtmfSend: send).sendKeypadDigits("1"))
        XCTAssertFalse(TranslatorViewController(callerName: "F", callSid: "CA1", isCallConnected: { true },
                                                dtmfSend: nil).sendKeypadDigits("1"))
        let vc = TranslatorViewController(callerName: "F", callSid: "CA1", isCallConnected: { true }, dtmfSend: send)
        XCTAssertFalse(vc.sendKeypadDigits("w"))
        XCTAssertFalse(vc.sendKeypadDigits(String(repeating: "1", count: 17)))
    }

    func testServerRefusalIsShownInOpenKeypadWithoutClosingIt() async throws {
        let failed = expectation(description: "send failed")
        let vc = TranslatorViewController(callerName: "Fixture", callSid: "CA123", isCallConnected: { true },
                                          dtmfSend: { _, _ in
                                              failed.fulfill()
                                              throw APIError.http(409, "guest_not_connected")
                                          })
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = vc
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        views(vc.view).compactMap { $0 as? UIButton }
            .first { $0.accessibilityIdentifier == "button-translator-keypad" }?
            .sendActions(for: .touchUpInside)
        let keypad = try XCTUnwrap(vc.presentedViewController as? InCallKeypadViewController)
        keypad.loadViewIfNeeded()
        let key = views(keypad.view).compactMap { $0 as? UIButton }
            .first { $0.accessibilityIdentifier == "incall-dtmf-5" }
        key?.sendActions(for: .touchUpInside)
        await fulfillment(of: [failed], timeout: 2)
        try await Task.sleep(nanoseconds: 100_000_000)
        let error = views(keypad.view).first { $0.accessibilityIdentifier == "incall-keypad-error" } as? UILabel
        XCTAssertEqual(error?.isHidden, false)
        XCTAssertEqual(error?.text, NSLocalizedString("incall.keypad.unavailable", comment: ""))
        XCTAssertTrue(vc.presentedViewController === keypad)
    }

    func testDtmfRequestPostsDigitsAndCallSidWithBearer() async throws {
        var requests = 0
        let client = APIClient(transport: { req in
            requests += 1
            XCTAssertEqual(req.url?.path, "/api/translator/dtmf")
            XCTAssertEqual(req.httpMethod, "POST")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-session")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Content-Type"), "application/json")
            let body = try XCTUnwrap(req.httpBody)
            let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
            XCTAssertEqual(json, ["digits": "1", "callSid": "CA123"])
            let ok = Data("{\"ok\":true,\"digits\":\"1\",\"framesSent\":13}".utf8)
            return (ok, HTTPURLResponse(url: req.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "fixture-session" })
        try await client.sendTranslatorDtmf(digits: "1", callSid: "CA123")
        XCTAssertEqual(requests, 1)
    }

    func testDtmfRequestNon2xxThrows() async {
        let client = APIClient(transport: { req in
            (Data("{\"error\":\"call_not_found\"}".utf8),
             HTTPURLResponse(url: req.url!, statusCode: 404, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "fixture-session" })
        do {
            try await client.sendTranslatorDtmf(digits: "1", callSid: "CA123")
            XCTFail("404 must surface as an error")
        } catch APIError.http(let status, _) {
            XCTAssertEqual(status, 404)
        } catch {
            XCTFail("Unexpected error \(error)")
        }
    }

    private func views(_ root: UIView) -> [UIView] {
        [root] + root.subviews.flatMap { views($0) }
    }
}
