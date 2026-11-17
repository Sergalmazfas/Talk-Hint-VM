import XCTest
import SwiftUI
@testable import TalkHint

final class ChatAgataTests: XCTestCase {
    private let conversation = "11111111-1111-4111-8111-111111111111"
    private let sessionId = "22222222-2222-4222-8222-222222222222"
    private func ticket(_ edits: [String: Any] = [:]) throws -> Data {
        var value: [String: Any] = [
            "sessionId": sessionId, "conversationId": conversation, "callId": "call_fixture",
            "accessToken": "short-retell-token", "maxSeconds": 300,
            "iceServers": [["urls": ["stun:example.invalid"]]]
        ]
        value.merge(edits) { _, new in new }
        return try JSONSerialization.data(withJSONObject: value)
    }
    func testCreateUsesSameConversationOwnerAndStableRequestID() async throws {
        let data = try ticket(), expectedId = UUID()
        let client = APIClient(transport: { request in
            XCTAssertEqual(request.url?.path, "/api/chat-v1/conversations/\(self.conversation)/agata")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer owner-session")
            XCTAssertEqual(request.httpMethod, "POST")
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any])
            XCTAssertEqual(body["clientRequestId"] as? String, expectedId.uuidString.lowercased())
            XCTAssertEqual(body["language"] as? String, "ru")
            return (data, HTTPURLResponse(url: request.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "owner-session" })
        let result = try await client.createChatAgata(conversationId: conversation, requestId: expectedId, language: "ru")
        XCTAssertEqual(result.sessionId, sessionId)
    }
    func testUnsupportedLocaleFallsBackToSupportedLanguage() async throws {
        let data = try ticket()
        let client = APIClient(transport: { request in
            let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
            XCTAssertEqual(body["language"] as? String, "en")
            return (data, HTTPURLResponse(url: request.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "owner" })
        _ = try await client.createChatAgata(conversationId: conversation, requestId: UUID(), language: "uk")
    }
    func testMismatchedConversationAndInvalidTicketsAreRejected() async throws {
        let invalid: [[String: Any]] = [
            ["conversationId": "somebody-elses-chat"], ["callId": "../bad"],
            ["accessToken": ""], ["maxSeconds": 301], ["maxSeconds": 0]
        ]
        for edits in invalid {
            let data = try ticket(edits)
            let client = APIClient(transport: { r in
                (data, HTTPURLResponse(url: r.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!)
            }, tokenProvider: { "owner" })
            do {
                _ = try await client.createChatAgata(conversationId: conversation, requestId: UUID(), language: "en")
                XCTFail("Invalid Retell receipt accepted")
            } catch APIError.decoding {} catch { XCTFail("Unexpected error: \(error)") }
        }
    }
    func testJoinedAndStopAreAuthenticatedAndNeverDial() async throws {
        let client = APIClient(transport: { request in
            XCTAssertTrue(request.url!.path.hasSuffix("/joined") || request.url!.path.hasSuffix("/stop"))
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer owner")
            XCTAssertFalse(request.url!.path.contains("secretary"))
            return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "owner" })
        try await client.chatAgataOperation("joined", sessionId: sessionId)
        try await client.chatAgataOperation("stop", sessionId: sessionId)
    }
    func testInvalidOperationOrPathCannotReachTransport() async {
        let client = APIClient(transport: { _ in
            XCTFail("Unsafe operation reached transport"); throw APIError.decoding
        }, tokenProvider: { "owner" })
        for (operation, id) in [("confirm", sessionId), ("stop", "../elsewhere")] {
            do { try await client.chatAgataOperation(operation, sessionId: id); XCTFail("Accepted unsafe operation") }
            catch {}
        }
    }
    func testCardConfirmationUsesBoundSessionAndModeNotClientSuppliedConsentText() async throws {
        let card = ChatAgataStatus.Card(messageId: conversation, planHash: String(repeating: "a", count: 64))
        let client = APIClient(transport: { request in
            XCTAssertEqual(request.url?.path, "/api/chat-v1/agata/\(self.sessionId)/confirm")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer owner")
            XCTAssertEqual(request.httpMethod, "POST")
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: String])
            XCTAssertEqual(body, ["conversationId": self.conversation, "messageId": card.messageId,
                                  "planHash": card.planHash, "mode": "tap"])
            // Deliberately invalid response: no review/capability may be invented.
            return (Data("{}".utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "owner" })
        do {
            _ = try await client.confirmChatAgata(sessionId: sessionId, conversationId: conversation, card: card, mode: "tap")
            XCTFail("Accepted incomplete confirmation")
        } catch is DecodingError {} catch { XCTFail("Unexpected error: \(error)") }
    }
    func testOldStatusDoesNotImplyReadbackOrConsent() throws {
        let state = try JSONDecoder().decode(ChatAgataStatus.self,
            from: Data(#"{"state":"active","orbState":"listening"}"#.utf8))
        XCTAssertNil(state.readbackComplete)
        XCTAssertNil(state.approvalReady)
        XCTAssertNil(state.card)
    }
    func testCardLocatorRejectsChangedIncompleteConfirmedOrForeignCards() throws {
        let raw = """
        {"id":"card","conversationId":"\(conversation)","sequence":2,"role":"assistant",
        "text":"Full card","status":"complete","attachmentIds":[],"createdAt":"",
        "action":{"plan":{"goal":"Tulsa","executor":"hint","language":"en","ownerFacts":[],
        "sayAsk":["Ask price"],"expectedQuestions":[],"unknowns":[],
        "disclosurePolicy":{"allowed":[],"forbidden":[]}},"planHash":"hash","status":"proposed"}}
        """
        let message = try JSONDecoder().decode(ChatMessage.self, from: Data(raw.utf8))
        let card = ChatAgataStatus.Card(messageId: "card", planHash: "hash")
        XCTAssertTrue(ChatAgataCardPolicy.matches(message, card: card, conversationId: conversation))
        XCTAssertFalse(ChatAgataCardPolicy.matches(message, card: card, conversationId: "other"))
        XCTAssertFalse(ChatAgataCardPolicy.matches(message,
            card: .init(messageId: "card", planHash: "changed"), conversationId: conversation))
        for status in ["generating", "interrupted", "failed"] {
            var incomplete = message; incomplete.status = status
            XCTAssertFalse(ChatAgataCardPolicy.matches(incomplete, card: card, conversationId: conversation))
        }
        var confirmed = message; confirmed.action?.status = "confirmed"
        XCTAssertFalse(ChatAgataCardPolicy.matches(confirmed, card: card, conversationId: conversation))
    }
    func testReconcileReadsExistingReceiptWithoutCreatingAnotherCall() async throws {
        let client = APIClient(transport: { r in
            XCTAssertEqual(r.httpMethod, "POST")
            XCTAssertTrue(r.url!.path.hasSuffix("/reconcile"))
            XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer owner")
            return (Data(#"{"state":"ended","orbState":"ended","budgetExceeded":false}"#.utf8),
                    HTTPURLResponse(url: r.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }, tokenProvider: { "owner" })
        let result = try await client.reconcileChatAgata(sessionId)
        XCTAssertEqual(result.state, "ended")
    }
    func testMissingOwnerStopsBeforeNetwork() async {
        let client = APIClient(transport: { _ in
            XCTFail("Unauthenticated creation reached network"); throw APIError.decoding
        }, tokenProvider: { nil })
        do { _ = try await client.createChatAgata(conversationId: conversation, requestId: UUID(), language: "en")
            XCTFail("Accepted missing owner")
        } catch APIError.notAuthenticated {} catch { XCTFail("Unexpected error: \(error)") }
    }
    func testSignalingUsesOnlyEphemeralRetellTokenAndFixedHost() throws {
        let t = try JSONDecoder().decode(ChatAgataTicket.self, from: ticket())
        let r = try ChatAgataSignaling.request(ticket: t, sdp: "v=0\r\n")
        XCTAssertEqual(r.url?.host, "api.retellai.com")
        XCTAssertEqual(r.url?.scheme, "https")
        XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer short-retell-token")
        XCTAssertEqual(r.httpMethod, "POST")
        let body = try JSONSerialization.jsonObject(with: r.httpBody!) as! [String: String]
        XCTAssertEqual(body, ["identity": "client", "sdp": "v=0\r\n"])
        let stop = try ChatAgataSignaling.request(ticket: t, sdp: "", sessionId: "rtc_fixture")
        XCTAssertEqual(stop.httpMethod, "DELETE")
        XCTAssertNil(stop.httpBody)
        XCTAssertThrowsError(try ChatAgataSignaling.request(ticket: t, sdp: "", sessionId: "../other"))
    }
    func testIceUrlsSupportBothProviderFormats() throws {
        let variants: [Any] = ["stun:example.invalid", ["stun:example.invalid"]]
        for urls in variants {
            let t = try JSONDecoder().decode(ChatAgataTicket.self,
                from: ticket(["iceServers": [["urls": urls, "username": "test", "credential": "ephemeral"]]]))
            XCTAssertEqual(t.iceServers[0].urls, ["stun:example.invalid"])
            XCTAssertEqual(t.iceServers[0].credential, "ephemeral")
        }
    }
    func testAudioStateUsesActualReceivedAudioNotGeneratedText() {
        var s = ChatAgataAudioState()
        XCTAssertEqual(s.sample(input: 0, output: 0, now: 1, thinking: false).phase, .listening)
        XCTAssertEqual(s.sample(input: 0, output: 0, now: 2, thinking: true).phase, .thinking)
        XCTAssertEqual(s.sample(input: 0, output: 0.1, now: 3, thinking: true).phase, .speaking)
        XCTAssertEqual(s.sample(input: 0, output: 0, now: 3.2, thinking: false).phase, .speaking)
        XCTAssertEqual(s.sample(input: 0, output: 0, now: 3.6, thinking: false).phase, .listening)
    }
    func testAudioStateClampsInvalidStatistics() {
        var s = ChatAgataAudioState()
        XCTAssertEqual(s.sample(input: .nan, output: .infinity, now: 1, thinking: false).level, 0)
        XCTAssertEqual(s.sample(input: 10, output: -1, now: 2, thinking: false).level, 1)
    }
    @MainActor
    func testScreenReusesOrbAndDoesNotStartNetworkOrAudioWhenLoaded() {
        let client = APIClient(transport: { _ in
            XCTFail("Loading artwork must not create a paid session"); throw APIError.decoding
        }, tokenProvider: { nil })
        let c = ChatAgataViewController(api: client,
            conversation: ChatConversation(id: conversation, title: "", createdAt: "", updatedAt: ""),
            validOwner: { false })
        c.loadViewIfNeeded()
        XCTAssertTrue(c.children.contains { $0 is UIHostingController<ChatVoiceOrbView> })
        XCTAssertEqual(c.modalPresentationStyle, .fullScreen)
    }
}
