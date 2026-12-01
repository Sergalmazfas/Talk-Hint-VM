import Foundation

struct ChatHintFoxSocketEnd: Equatable {
    /// HTTP status of a refused upgrade (no 101), if any.
    var httpStatus: Int? = nil
    var closeCode: Int? = nil
    var failed = false
}

/// Text-only WebSocket to the app's own origin. Callbacks arrive on the main actor.
@MainActor
protocol ChatHintFoxSocket: AnyObject {
    var onOpen: (() -> Void)? { get set }
    var onText: ((String) -> Void)? { get set }
    var onClose: ((ChatHintFoxSocketEnd) -> Void)? { get set }
    func connect()
    func send(_ text: String)
    func close()
}

typealias ChatHintFoxSocketFactory = @MainActor (URLRequest) -> ChatHintFoxSocket

enum ChatHintFoxSocketRequest {
    /// WSS of the SAME origin + the contract socket path. No query, no Origin,
    /// no token in a subprotocol. The ticket is single-use and lives only here.
    static func make(origin: URL, socketPath: String, bearer: String, connectToken: String) throws -> URLRequest {
        guard origin.scheme == "https", let host = origin.host, !host.isEmpty,
              origin.user == nil, origin.password == nil, origin.query == nil, origin.fragment == nil,
              origin.path.isEmpty || origin.path == "/",
              socketPath == ChatHintFoxContract.socketPath,
              ChatHintFoxContract.isConnectToken(connectToken), !bearer.isEmpty else {
            throw ChatHintFoxError.protocolViolation("SOCKET_URL_REJECTED")
        }
        var components = URLComponents()
        components.scheme = "wss"
        components.host = host
        components.port = origin.port
        components.path = socketPath
        guard let url = components.url else { throw ChatHintFoxError.protocolViolation("SOCKET_URL_REJECTED") }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
        request.setValue(connectToken, forHTTPHeaderField: "X-TalkHint-Voice-Token")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        return request
    }
}

/// URLSessionWebSocketTask over an ephemeral session; redirects refused, frames ≤ 64 KiB.
@MainActor
final class ChatHintFoxURLSocket: NSObject, ChatHintFoxSocket, URLSessionWebSocketDelegate {
    var onOpen: (() -> Void)?
    var onText: ((String) -> Void)?
    var onClose: ((ChatHintFoxSocketEnd) -> Void)?
    private let request: URLRequest
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var opened = false
    private var finished = false

    init(request: URLRequest) { self.request = request }

    func connect() {
        guard task == nil, !finished else { return }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
        self.session = session
        let task = session.webSocketTask(with: request)
        task.maximumMessageSize = ChatHintFoxContract.maxTextFrameBytes
        self.task = task
        task.resume()
        receive()
    }

    private func receive() {
        task?.receive { [weak self] result in
            Task { @MainActor in
                do {
                    guard let self, !self.finished else { return }
                    switch result {
                    case .success(.string(let text)):
                        guard text.utf8.count <= ChatHintFoxContract.maxTextFrameBytes else {
                            self.finish(ChatHintFoxSocketEnd(closeCode: 1009, failed: true)); return
                        }
                        self.onText?(text)
                        self.receive()
                    case .success:
                        // Binary frames are not part of v1.
                        self.finish(ChatHintFoxSocketEnd(closeCode: 1003, failed: true))
                    case .failure:
                        let status = (self.task?.response as? HTTPURLResponse)?.statusCode
                        self.finish(ChatHintFoxSocketEnd(httpStatus: self.opened ? nil : status,
                            closeCode: self.task.map { $0.closeCode.rawValue }, failed: true))
                    }
                }
            }
        }
    }

    func send(_ text: String) {
        guard opened, !finished else { return }
        task?.send(.string(text)) { _ in }
    }

    func close() {
        guard !finished else { return }
        finished = true
        task?.cancel(with: .normalClosure, reason: nil)
        session?.invalidateAndCancel()
        task = nil; session = nil
        onOpen = nil; onText = nil; onClose = nil
    }

    private func finish(_ end: ChatHintFoxSocketEnd) {
        guard !finished else { return }
        let callback = onClose
        close()
        callback?(end)
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                                didOpenWithProtocol protocol: String?) {
        Task { @MainActor in
            guard !self.finished else { return }
            self.opened = true
            self.onOpen?()
        }
    }
    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                                didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        let code = closeCode.rawValue
        Task { @MainActor in self.finish(ChatHintFoxSocketEnd(closeCode: code)) }
    }
    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask,
                                willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                                completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard error != nil else { return }
        let status = (task.response as? HTTPURLResponse)?.statusCode
        Task { @MainActor in
            self.finish(ChatHintFoxSocketEnd(httpStatus: self.opened ? nil : status, failed: true))
        }
    }
}
