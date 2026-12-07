import Combine
import Foundation

enum ConnectionState: Equatable {
    case disconnected
    case connecting
    case connected
    case reconnecting(attempt: Int)
    case failed(String)

    var isConnected: Bool {
        if case .connected = self { return true }
        return false
    }

    var isConnecting: Bool {
        switch self {
        case .connecting, .reconnecting:
            return true
        default:
            return false
        }
    }

    var label: String {
        switch self {
        case .disconnected:
            return "Offline"
        case .connecting:
            return "Connecting"
        case .connected:
            return "Online"
        case .reconnecting(let attempt):
            return "Reconnecting \(attempt)"
        case .failed:
            return "Connection failed"
        }
    }
}

/// Owns authentication and reconnection policy for the WebSocket transport.
/// All published state is mutated on the main queue.
final class ConnectionManager: ObservableObject {
    @Published private(set) var state: ConnectionState = .disconnected
    @Published private(set) var lastError: String?

    let incoming = PassthroughSubject<ServerMessage, Never>()

    private let maxReconnectAttempts = 8
    private var settings: ConnectionSettings?
    private var service: WebSocketService?
    private var serviceGeneration = UUID()
    private var isAuthenticated = false
    private var shouldReconnect = false
    private var manualDisconnect = false
    private var isForeground = true
    private var reconnectAttempt = 0
    private var reconnectWorkItem: DispatchWorkItem?
    private var authTimeoutWorkItem: DispatchWorkItem?

    deinit {
        reconnectWorkItem?.cancel()
        authTimeoutWorkItem?.cancel()
        service?.disconnect()
    }

    func connect(settings: ConnectionSettings) {
        self.settings = settings
        self.manualDisconnect = false
        self.shouldReconnect = true
        self.reconnectAttempt = 0
        self.openConnection()
    }

    func retry() {
        guard let settings else {
            state = .failed("No server is configured.")
            return
        }
        manualDisconnect = false
        shouldReconnect = true
        reconnectAttempt = 0
        self.settings = settings
        openConnection()
    }

    func disconnect() {
        manualDisconnect = true
        shouldReconnect = false
        isAuthenticated = false
        reconnectWorkItem?.cancel()
        reconnectWorkItem = nil
        cancelAuthTimeout()
        serviceGeneration = UUID()
        service?.disconnect()
        service = nil
        state = .disconnected
        lastError = nil
    }

    @discardableResult
    func send(_ command: ClientCommand) -> Bool {
        guard state.isConnected, isAuthenticated, let service else {
            return false
        }
        guard let data = try? command.encoded() else {
            return false
        }
        service.send(data)
        return true
    }

    func handleForeground(_ active: Bool) {
        isForeground = active
        if active {
            guard shouldReconnect,
                  !manualDisconnect,
                  !state.isConnected,
                  !state.isFailed,
                  settings != nil else {
                return
            }
            reconnectWorkItem?.cancel()
            reconnectWorkItem = nil
            openConnection()
        } else {
            reconnectWorkItem?.cancel()
            reconnectWorkItem = nil
        }
    }

    private func openConnection() {
        guard let settings else {
            state = .failed("No server is configured.")
            return
        }
        guard !settings.token.isEmpty else {
            failPermanently("The device token is missing.")
            return
        }
        guard let url = APIService.websocketURL(from: settings.serverAddress) else {
            failPermanently(
                "Enter a valid WebSocket address, for example ws://192.168.1.10:8787/ws."
            )
            return
        }
        guard isForeground || isAuthenticated else {
            state = .disconnected
            return
        }

        reconnectWorkItem?.cancel()
        reconnectWorkItem = nil
        cancelAuthTimeout()
        service?.disconnect()

        let generation = UUID()
        serviceGeneration = generation
        isAuthenticated = false
        lastError = nil
        state = .connecting

        let socket = WebSocketService()
        service = socket
        socket.connect(
            url: url,
            onMessage: { [weak self] data in
                self?.handleIncoming(data, generation: generation)
            },
            onDisconnect: { [weak self] error in
                self?.handleUnexpectedDisconnect(generation: generation, error: error)
            }
        )

        let auth = ClientCommand.auth(
            token: settings.token,
            deviceName: settings.deviceName
        )
        if let data = try? auth.encoded() {
            socket.send(data)
        } else {
            failPermanently("Unable to encode the authentication message.")
            return
        }

        let work = DispatchWorkItem { [weak self] in
            guard let self,
                  generation == self.serviceGeneration,
                  !self.isAuthenticated else {
                return
            }
            self.failPermanently("The server did not complete authentication in time.")
        }
        authTimeoutWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 8, execute: work)
    }

    private func handleIncoming(_ data: Data, generation: UUID) {
        guard generation == serviceGeneration else { return }

        let message: ServerMessage
        do {
            message = try JSONDecoder().decode(ServerMessage.self, from: data)
        } catch {
            return
        }

        if !isAuthenticated {
            if message.type == "auth.success" {
                if let version = message.protocolVersion, version != 1 {
                    failPermanently("Unsupported server protocol version \(version).")
                    return
                }
                isAuthenticated = true
                cancelAuthTimeout()
                reconnectAttempt = 0
                lastError = nil
                state = .connected
                incoming.send(message)
                return
            }

            if message.type == "error" {
                failPermanently(message.message ?? "Authentication failed.")
                incoming.send(message)
                return
            }
            return
        }

        incoming.send(message)
    }

    private func handleUnexpectedDisconnect(generation: UUID, error: Error?) {
        guard generation == serviceGeneration, !manualDisconnect else { return }
        if case .failed = state { return }

        isAuthenticated = false
        cancelAuthTimeout()
        service = nil
        let reason = error?.localizedDescription ?? "The connection was closed."
        if lastError == nil {
            lastError = reason
        }

        guard shouldReconnect else {
            state = .disconnected
            return
        }
        guard isForeground else {
            state = .disconnected
            return
        }
        scheduleReconnect(reason: reason)
    }

    private func scheduleReconnect(reason: String) {
        guard shouldReconnect, isForeground, settings != nil else {
            state = .disconnected
            return
        }

        reconnectAttempt += 1
        if reconnectAttempt > maxReconnectAttempts {
            shouldReconnect = false
            state = .failed(reason)
            lastError = reason
            return
        }

        let attempt = reconnectAttempt
        state = .reconnecting(attempt: attempt)
        lastError = reason
        reconnectWorkItem?.cancel()

        let delay = min(pow(2.0, Double(attempt - 1)), 15.0)
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.shouldReconnect, self.isForeground else { return }
            self.openConnection()
        }
        reconnectWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func failPermanently(_ message: String) {
        isAuthenticated = false
        shouldReconnect = false
        cancelAuthTimeout()
        reconnectWorkItem?.cancel()
        reconnectWorkItem = nil
        serviceGeneration = UUID()
        service?.disconnect()
        service = nil
        lastError = message
        state = .failed(message)
    }

    private func cancelAuthTimeout() {
        authTimeoutWorkItem?.cancel()
        authTimeoutWorkItem = nil
    }
}

private extension ConnectionState {
    var isFailed: Bool {
        if case .failed = self { return true }
        return false
    }
}
