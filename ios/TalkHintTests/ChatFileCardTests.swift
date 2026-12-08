import XCTest
import UIKit
import QuickLook
@testable import TalkHint

/// 030: chat file cards (ChatGPT-style) → full-screen QuickLook with a top Share button.
/// Synthetic offline fixtures only: no network, no calls, no microphone.
@MainActor
final class ChatFileCardTests: XCTestCase {
    private static let conversationId = "file-card-fixture"
    private static let suite = "app.talkhint.chat-file-card-tests"
    private static let xlsx = ChatTableAttachmentPolicy.xlsx
    private static let docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    private var window: UIWindow?
    private var previousKeyWindow: UIWindow?

    override func tearDown() async throws {
        if let presented = window?.rootViewController?.presentedViewController {
            presented.dismiss(animated: false)
        }
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
        previousKeyWindow?.makeKey()
        previousKeyWindow = nil
        UserDefaults(suiteName: Self.suite)?.removePersistentDomain(forName: Self.suite)
        try await super.tearDown()
    }

    // MARK: - Fixtures

    private static func attachmentJSON(_ id: String, _ name: String, _ mime: String, download: String? = nil) -> String {
        let url = download ?? "/api/chat-v1/attachments/\(id)"
        return #"{"id":"\#(id)","name":"\#(name)","mimeType":"\#(mime)","size":133063,"status":"ready","downloadUrl":"\#(url)"}"#
    }
    private static func row(id: String, sequence: Int, role: String, text: String,
                            attachmentIds: [String], attachments: [String]?) -> String {
        let ids = attachmentIds.map { "\"\($0)\"" }.joined(separator: ",")
        var json = #"{"id":"\#(id)","conversationId":"\#(conversationId)","sequence":\#(sequence),"#
            + #""role":"\#(role)","text":"\#(text)","status":"complete","clientRequestId":null,"#
            + #""attachmentIds":[\#(ids)],"createdAt":"2026-12-07T09:41:00.000Z","errorCode":null"#
        if let attachments { json += #","attachments":[\#(attachments.joined(separator: ","))]"# }
        return json + "}"
    }

    /// Real one-page PDF so the QuickLook screenshot shows rendered content.
    nonisolated private static func pdfFixture() -> Data {
        UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 612, height: 792)).pdfData { context in
            context.beginPage()
            ("Grace Holdings — reconciliation (synthetic fixture)" as NSString).draw(
                at: CGPoint(x: 48, y: 64), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 22)])
            ("Bank 133 063.00 · Ledger 133 063.00 · Difference 0.00" as NSString).draw(
                at: CGPoint(x: 48, y: 110), withAttributes: [.font: UIFont.systemFont(ofSize: 16)])
        }
    }

    private final class Server {
        var messages: [String] = []
        var downloads: [String] = []
        var binaryType = ChatFileCardTests.xlsx
    }

    private func makeChat(_ server: Server) throws -> ChatViewController {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: Self.suite))
        defaults.removePersistentDomain(forName: Self.suite)
        let owner = "file-card-owner"
        let store = ChatOutbox(owner: owner, origin: "https://file-card.invalid", defaults: defaults)
        store.selectedConversationId = Self.conversationId
        let api = APIClient(transport: { request in
            var body = Data(#"{"error":"ROUTE_UNAVAILABLE"}"#.utf8)
            var code = 404
            var type = "application/json"
            let path = request.url!.path
            switch (request.httpMethod, path) {
            case ("GET", "/api/chat-v1/capabilities"):
                body = Data((#"{"ai":{"available":false},"voice":{"available":false},"#
                    + #""attachments":{"available":false,"mimeTypes":[],"maxBytes":2097152}}"#).utf8)
                code = 200
            case ("GET", "/api/chat-v1/conversations"):
                body = Data((#"{"conversations":[{"id":"\#(Self.conversationId)","title":"Files","#
                    + #""createdAt":"2026-12-07T09:41:00.000Z","updatedAt":"2026-12-07T09:41:00.000Z"}]}"#).utf8)
                code = 200
            case ("GET", "/api/chat-v1/conversations/\(Self.conversationId)/messages"):
                let page = await MainActor.run { #"{"messages":[\#(server.messages.joined(separator: ","))],"hasMore":false}"# }
                body = Data(page.utf8); code = 200
            case ("GET", _) where path.hasPrefix("/api/chat-v1/attachments/") && path.hasSuffix("/info"):
                let id = path.split(separator: "/").dropLast().last.map(String.init) ?? ""
                body = Data(#"{"attachment":\#(Self.attachmentJSON(id, "legacy.pdf", "application/pdf"))}"#.utf8)
                code = 200
            case ("GET", _) where path.hasPrefix("/api/chat-v1/attachments/") || path.hasPrefix("/api/chat-v1/tables/exports/"):
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer file-card-fixture-not-a-credential")
                await MainActor.run { server.downloads.append(path) }
                type = await MainActor.run { server.binaryType }
                body = type == "application/pdf" ? Self.pdfFixture() : Data("PK fixture".utf8); code = 200
            default: break
            }
            return (body, HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: nil,
                                          headerFields: ["Content-Type": type])!)
        }, tokenProvider: { "file-card-fixture-not-a-credential" })
        let chat = ChatViewController(api: api, ownerId: owner, currentOwnerId: { owner },
                                      draftStore: store, appearance: .approvedReference)
        chat.onOfflinePreviewLoaded = {}
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        previousKeyWindow = scene.windows.first { $0.isKeyWindow }
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = ChatNavigationController(chat: chat)
        self.window = window
        window.makeKeyAndVisible()
        return chat
    }

    private func all<T: UIView>(_ root: UIView, _ type: T.Type) -> [T] {
        ((root as? T).map { [$0] } ?? []) + root.subviews.flatMap { all($0, type) }
    }
    private func card(_ id: String, _ chat: ChatViewController) -> ChatFileCardView? {
        all(chat.view, ChatFileCardView.self).first { $0.accessibilityIdentifier == "chat-file-card-\(id)" }
    }
    private func row(_ id: String, _ chat: ChatViewController) -> UIView? {
        all(chat.view, UIStackView.self).first { $0.accessibilityIdentifier == "chat-message-row-\(id)" }
    }
    private func until(_ what: String, seconds: TimeInterval = 4, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(seconds)
        while true {
            window?.layoutIfNeeded()
            if condition() { return }
            guard Date() < deadline else { XCTFail("Timed out: \(what)"); throw NSError(domain: "ChatFileCard", code: 1) }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
    }
    private func snapshot(_ view: UIView, _ name: String) {
        view.layoutIfNeeded()
        XCTAssertGreaterThan(view.bounds.width * view.bounds.height, 0, name)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        let image = UIGraphicsImageRenderer(size: view.bounds.size, format: format).image { _ in
            view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // MARK: - DTO

    func testMessageAttachmentsDecodeWithDownloadUrlAndLegacyIdsFallback() throws {
        let json = "[" + Self.row(id: "a", sequence: 2, role: "assistant", text: "Done",
            attachmentIds: ["x1", "legacy"],
            attachments: [Self.attachmentJSON("x1", "Grace_Reconciliation.xlsx", Self.xlsx,
                                              download: "/api/chat-v1/tables/exports/job-7/download")])
            + "," + Self.row(id: "q", sequence: 1, role: "user", text: "Old", attachmentIds: ["old"], attachments: nil) + "]"
        let messages = try JSONDecoder().decode([ChatMessage].self, from: Data(json.utf8))
        let file = try XCTUnwrap(messages[0].attachments?.first)
        XCTAssertEqual(file.name, "Grace_Reconciliation.xlsx")
        XCTAssertEqual(file.mimeType, Self.xlsx)
        XCTAssertEqual(file.size, 133063)
        XCTAssertEqual(file.downloadUrl, "/api/chat-v1/tables/exports/job-7/download")
        XCTAssertEqual(file.downloadPath, "/api/chat-v1/tables/exports/job-7/download")
        XCTAssertEqual(messages[0].displayedAttachmentIds, ["x1", "legacy"])
        // Old server: only attachmentIds; downloads fall back to the attachment route.
        XCTAssertNil(messages[1].attachments)
        XCTAssertEqual(messages[1].displayedAttachmentIds, ["old"])
        let info = try JSONDecoder().decode(ChatAttachment.self, from: Data(
            #"{"id":"old","name":"a.pdf","mimeType":"application/pdf","size":4,"status":"ready"}"#.utf8))
        XCTAssertNil(info.downloadUrl)
        XCTAssertEqual(info.downloadPath, "/api/chat-v1/attachments/old")
        // Existing call sites keep compiling and keep `attachments` empty.
        let local = ChatMessage(id: "l", conversationId: "c", sequence: 1, role: "user", text: "", status: "queued",
                                clientRequestId: nil, attachmentIds: ["z"], createdAt: "", errorCode: nil)
        XCTAssertNil(local.attachments)
        XCTAssertEqual(local.displayedAttachmentIds, ["z"])
    }

    // MARK: - Binary download

    func testChatBinaryAcceptsSafeFileTypesAndRejectsHTMLRedirectsAndForeignURLs() async throws {
        var type = ""
        var status = 200
        var calls = 0
        let api = APIClient(transport: { req in
            calls += 1
            XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer offline")
            return (Data([1, 2, 3]), HTTPURLResponse(url: req.url!, statusCode: status, httpVersion: nil,
                headerFields: ["Content-Type": type, "Location": "https://storage.invalid/file"])!)
        }, tokenProvider: { "offline" })
        for mime in [Self.xlsx, "application/vnd.ms-excel", "text/csv; charset=utf-8", "text/plain", "application/pdf",
                     Self.docx, "image/png", "image/jpeg", "application/octet-stream"] {
            type = mime
            let data = try await api.chatBinary("/api/chat-v1/attachments/f1")
            XCTAssertEqual(data, Data([1, 2, 3]), mime)
        }
        for mime in ["text/html", "image/svg+xml", "application/javascript", "text/javascript",
                     "application/xhtml+xml", ""] {
            type = mime
            do { _ = try await api.chatBinary("/api/chat-v1/attachments/f1"); XCTFail(mime) } catch {}
        }
        type = "application/pdf"
        for redirect in [301, 302, 307] {
            status = redirect
            do { _ = try await api.chatBinary("/api/chat-v1/attachments/f1"); XCTFail("\(redirect)") } catch {}
        }
        status = 200
        let before = calls
        for path in ["https://evil.invalid/api/chat-v1/attachments/f1", "//evil.invalid/api/chat-v1/attachments/f1",
                     "/api/chat-v1/../secret", "/api/other/f1", "/api/chat-v1/attachments/%2e%2e"] {
            do { _ = try await api.chatBinary(path); XCTFail(path) } catch {}
        }
        XCTAssertEqual(calls, before) // Rejected before any request (no Bearer leak).
    }

    // MARK: - Temporary preview file

    func testPreviewFileHasRealExtensionAndSanitizedName() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("file-card-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let cases: [(String, String, String)] = [
            ("Grace_Reconciliation.xlsx", Self.xlsx, "Grace_Reconciliation.xlsx"),
            ("report.pdf", "application/pdf", "report.pdf"),
            ("data.csv", "text/csv", "data.csv"),
            ("Letter.docx", Self.docx, "Letter.docx"),
            ("photo.jpeg", "image/jpeg", "photo.jpg"),
            ("../../etc/passwd.pdf", "application/pdf", "passwd.pdf"),
            ("a\\b\u{0007}c..d.html", "application/pdf", "bc.d.pdf"),
            ("evil.html", Self.xlsx, "evil.xlsx"),
            ("page.html", "text/html", "page.file"),
            ("", "application/pdf", "file.pdf"),
            ("..", "text/plain", "file.txt"),
            ("Sheet.xlsx", "application/octet-stream", "Sheet.xlsx"),
        ]
        for (name, mime, expected) in cases {
            let attachment = ChatAttachment(id: "f", name: name, mimeType: mime, size: 3, status: "ready")
            let url = try ChatFilePreviewFile.write(Data("abc".utf8), for: attachment, in: root)
            XCTAssertEqual(url.lastPathComponent, expected, name)
            XCTAssertEqual(url.deletingLastPathComponent().deletingLastPathComponent().standardizedFileURL.path,
                           root.standardizedFileURL.path, name) // Always inside its own fresh subfolder.
            XCTAssertTrue(url.deletingLastPathComponent().lastPathComponent.hasPrefix("talkhint-file-"))
            XCTAssertEqual(try Data(contentsOf: url), Data("abc".utf8))
            ChatFilePreviewFile.remove(url)
            XCTAssertFalse(FileManager.default.fileExists(atPath: url.deletingLastPathComponent().path))
        }
        XCTAssertEqual(ChatFileType.label(for: ChatAttachment(id: "f", name: "x", mimeType: "application/zip",
                                                              size: 1, status: "ready")), "FILE")
        XCTAssertEqual(ChatFileType.label(for: nil), "FILE")
    }

    // MARK: - UIKit cards

    func testFileCardsShowNameAndTypeForUserAndAssistantMessages() async throws {
        let server = Server()
        server.messages = [
            Self.row(id: "q", sequence: 1, role: "user", text: "Reconcile these", attachmentIds: ["u1", "u2"],
                     attachments: [Self.attachmentJSON("u1", "Bank_Statement_December_2026_Grace_Holdings_Final.pdf", "application/pdf"),
                                   Self.attachmentJSON("u2", "photo.jpg", "image/jpeg")]),
            Self.row(id: "a", sequence: 2, role: "assistant", text: "Here is the reconciliation.",
                     attachmentIds: ["r1", "r2", "r3", "r4"],
                     attachments: [Self.attachmentJSON("r1", "Grace_Reconciliation.xlsx", Self.xlsx,
                                                       download: "/api/chat-v1/tables/exports/job-1/download"),
                                   Self.attachmentJSON("r2", "summary.csv", "text/csv"),
                                   Self.attachmentJSON("r3", "Letter.docx", Self.docx),
                                   Self.attachmentJSON("r4", "chart.png", "image/png")]),
            // Old server row: only ids, metadata comes from /info.
            Self.row(id: "o", sequence: 3, role: "assistant", text: "Older file", attachmentIds: ["legacy"], attachments: nil),
        ]
        let chat = try makeChat(server)
        try await until("cards rendered") {
            chat.offlinePreviewReady && card("r4", chat) != nil
                && card("legacy", chat)?.nameLabel.text == "legacy.pdf"
        }
        try await Task.sleep(nanoseconds: 300_000_000)
        window?.layoutIfNeeded()
        let expected: [(String, String, String, String)] = [
            ("u1", "Bank_Statement_December_2026_Grace_Holdings_Final.pdf", "PDF", "q"),
            ("u2", "photo.jpg", "JPG", "q"),
            ("r1", "Grace_Reconciliation.xlsx", "XLSX", "a"),
            ("r2", "summary.csv", "CSV", "a"),
            ("r3", "Letter.docx", "DOCX", "a"),
            ("r4", "chart.png", "PNG", "a"),
            ("legacy", "legacy.pdf", "PDF", "o"),
        ]
        for (id, name, type, rowId) in expected {
            let file = try XCTUnwrap(card(id, chat), id)
            XCTAssertEqual(file.nameLabel.text, name)
            XCTAssertEqual(file.typeLabel.text, type)
            XCTAssertEqual(file.nameLabel.numberOfLines, 2)
            XCTAssertEqual(file.nameLabel.lineBreakMode, .byTruncatingMiddle)
            XCTAssertEqual(file.accessibilityLabel, "\(name), \(type)")
            XCTAssertTrue(file.accessibilityTraits.contains(.button))
            XCTAssertTrue(file.isDescendant(of: try XCTUnwrap(row(rowId, chat))), id)
            XCTAssertGreaterThanOrEqual(file.bounds.height, 56)
        }
        XCTAssertTrue(server.downloads.isEmpty) // Nothing is downloaded until the owner taps a card.
        snapshot(try XCTUnwrap(row("q", chat)), "030-user-file-cards")
        snapshot(try XCTUnwrap(row("a", chat)), "030-assistant-file-cards")
        snapshot(window!, "030-chat-file-cards-screen")
    }

    func testTappingCardOpensFullScreenQuickLookWithShareOfRealFile() async throws {
        let server = Server()
        server.messages = [Self.row(id: "a", sequence: 1, role: "assistant", text: "Ready.", attachmentIds: ["r1"],
            attachments: [Self.attachmentJSON("r1", "Grace_Reconciliation.xlsx", Self.xlsx,
                                              download: "/api/chat-v1/tables/exports/job-1/download")])]
        let chat = try makeChat(server)
        try await until("card rendered") { chat.offlinePreviewReady && card("r1", chat) != nil }
        let file = try XCTUnwrap(card("r1", chat))
        file.sendActions(for: .touchUpInside)
        try await until("preview presented", seconds: 5) {
            (chat.presentedViewController as? UINavigationController)?
                .viewControllers.first is ChatFilePreviewController
        }
        XCTAssertEqual(server.downloads, ["/api/chat-v1/tables/exports/job-1/download"])
        let navigation = try XCTUnwrap(chat.presentedViewController as? UINavigationController)
        XCTAssertEqual(navigation.modalPresentationStyle, .fullScreen)
        let preview = try XCTUnwrap(navigation.viewControllers.first as? ChatFilePreviewController)
        XCTAssertTrue(preview === chat.lastFilePreview)
        XCTAssertTrue(preview.children.contains { $0 is QLPreviewController })
        XCTAssertEqual(preview.preview.dataSource?.numberOfPreviewItems(in: preview.preview), 1)
        let url = preview.fileURL
        XCTAssertEqual(url.lastPathComponent, "Grace_Reconciliation.xlsx")
        XCTAssertEqual(url.pathExtension, "xlsx")
        XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))
        XCTAssertEqual(preview.title, "Grace_Reconciliation.xlsx")

        // Explicit top-right Share button → UIActivityViewController with that file URL.
        let share = try XCTUnwrap(preview.navigationItem.rightBarButtonItem)
        XCTAssertTrue(share === preview.shareButton)
        XCTAssertEqual(share.title, NSLocalizedString("chat.attachment.share", comment: ""))
        XCTAssertEqual(share.accessibilityIdentifier, "chat-file-preview-share")
        XCTAssertNotNil(preview.navigationItem.leftBarButtonItem)
        var presented: UIActivityViewController?
        preview.presentActivity = { presented = $0 }
        _ = (share.target as? NSObject)?.perform(share.action)
        let activity = try XCTUnwrap(presented)
        XCTAssertEqual(preview.lastActivityItems.compactMap { $0 as? URL }, [url])
        XCTAssertTrue(activity.popoverPresentationController == nil
                      || activity.popoverPresentationController?.barButtonItem === share)
        try await Task.sleep(nanoseconds: 500_000_000)
        snapshot(navigation.view, "030-quicklook-share-screen")

        // Closing removes the temporary file and its folder.
        let dismissed = expectation(description: "dismissed")
        navigation.dismiss(animated: false) { dismissed.fulfill() }
        await fulfillment(of: [dismissed], timeout: 3)
        try await until("temp removed") { !FileManager.default.fileExists(atPath: url.deletingLastPathComponent().path) }
    }

    func testOwnerAttachmentWithoutDownloadUrlUsesAttachmentRoute() async throws {
        let server = Server()
        server.binaryType = "application/pdf"
        server.messages = [Self.row(id: "q", sequence: 1, role: "user", text: "See file", attachmentIds: ["legacy"],
                                    attachments: nil)]
        let chat = try makeChat(server)
        try await until("legacy card") { card("legacy", chat)?.typeLabel.text == "PDF" }
        try XCTUnwrap(card("legacy", chat)).sendActions(for: .touchUpInside)
        try await until("preview presented", seconds: 5) { chat.lastFilePreview != nil }
        XCTAssertEqual(server.downloads, ["/api/chat-v1/attachments/legacy"])
        XCTAssertEqual(chat.lastFilePreview?.fileURL.lastPathComponent, "legacy.pdf")
        try await until("preview on screen", seconds: 5) {
            (chat.presentedViewController as? UINavigationController)?.viewControllers.first is ChatFilePreviewController
        }
        try await Task.sleep(nanoseconds: 1_500_000_000) // Let QuickLook render the PDF page.
        if let window { snapshot(window, "030-quicklook-pdf-share-screen") }
    }
}
