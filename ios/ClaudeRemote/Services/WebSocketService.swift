import Foundation

/// Thin URLSessionWebSocketTask wrapper. It owns the receive loop and ping
/// timer; reconnection policy lives in ConnectionManager.
final class WebSocketService {
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var pingTimer: Timer?
    private var isActive = false
    private var onMessage: ((Data) -> Void)?
    private var onDisconnect: ((Error?) -> Void)?

    func connect(
        url: URL,
        onMessage: @escaping (Data) -> Void,
        onDisconnect: @escaping (Error?) -> Void
    ) {
        finish(error: nil, notify: false)

        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 25
        configuration.waitsForConnectivity = false
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never

        let queue = OperationQueue.main
        queue.maxConcurrentOperationCount = 1
        let session = URLSession(
            configuration: configuration,
            delegate: nil,
            delegateQueue: queue
        )
        let task = session.webSocketTask(with: url)

        self.session = session
        self.task = task
        self.onMessage = onMessage
        self.onDisconnect = onDisconnect
        self.isActive = true

        task.resume()
        receiveNext()

        pingTimer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            self?.sendPing()
        }
    }

    func send(_ data: Data) {
        guard isActive, let task else { return }
        task.send(.data(data)) { [weak self] error in
            guard let self, let error else { return }
            self.finish(error: error, notify: true)
        }
    }

    func disconnect() {
        finish(error: nil, notify: false)
    }

    deinit {
        finish(error: nil, notify: false)
    }

    private func receiveNext() {
        guard isActive, let task else { return }
        task.receive { [weak self] result in
            guard let self, self.isActive else { return }
            switch result {
            case .success(let message):
                switch message {
                case .data(let data):
                    self.deliver(data)
                case .string(let string):
                    if let data = string.data(using: .utf8) {
                        self.deliver(data)
                    }
                @unknown default:
                    break
                }
                self.receiveNext()
            case .failure(let error):
                self.finish(error: error, notify: true)
            }
        }
    }

    private func deliver(_ data: Data) {
        let handler = onMessage
        DispatchQueue.main.async {
            handler?(data)
        }
    }

    private func sendPing() {
        guard isActive, let task else { return }
        task.sendPing { [weak self] error in
            guard let self, let error else { return }
            self.finish(error: error, notify: true)
        }
    }

    private func finish(error: Error?, notify: Bool) {
        guard isActive || task != nil || session != nil else { return }
        isActive = false
        pingTimer?.invalidate()
        pingTimer = nil

        task?.cancel(with: .goingAway, reason: nil)
        session?.invalidateAndCancel()
        task = nil
        session = nil
        onMessage = nil

        let disconnect = onDisconnect
        onDisconnect = nil
        if notify {
            DispatchQueue.main.async {
                disconnect?(error)
            }
        }
    }
}
