import Combine
import Foundation
import UIKit

/// App-wide state: connection, project/session lists, and session creation.
/// Mutations are expected on the main queue (SwiftUI actions and main-queue
/// callbacks from ConnectionManager).
final class AppModel: ObservableObject {
    @Published private(set) var connectionState: ConnectionState = .disconnected
    @Published private(set) var connectionError: String?
    @Published private(set) var projects: [RemoteProject] = []
    @Published private(set) var sessions: [RemoteSession] = []
    @Published private(set) var hasEverAuthenticated = false
    @Published private(set) var serverInfo: ServerInfo?
    @Published var banner: String?

    @Published private(set) var savedServerAddress: String
    @Published private(set) var savedToken: String
    @Published private(set) var savedDeviceName: String

    let connection = ConnectionManager()

    private var cancellables = Set<AnyCancellable>()
    private var pendingCreates: [String: PendingCreate] = [:]
    private var started = false

    private static let serverAddressKey = "claudeRemote.serverAddress"
    private static let deviceNameKey = "claudeRemote.deviceName"
    private static let tokenAccount = "deviceToken"

    private struct PendingCreate {
        let continuation: CheckedContinuation<RemoteSession, Error>
        let timeout: DispatchWorkItem
    }

    init() {
        let defaults = UserDefaults.standard
        savedServerAddress = defaults.string(forKey: Self.serverAddressKey) ?? ""
        let storedName = defaults.string(forKey: Self.deviceNameKey)
        let deviceName = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        savedDeviceName = storedName
            ?? (deviceName.isEmpty ? "iPhone" : deviceName)
        savedToken = KeychainStore.read(account: Self.tokenAccount) ?? ""

        connection.$state
            .receive(on: DispatchQueue.main)
            .sink { [weak self] state in
                guard let self else { return }
                self.connectionState = state
                if !state.isConnected {
                    self.failAllPendingCreates(AppError.notConnected)
                }
            }
            .store(in: &cancellables)

        connection.$lastError
            .receive(on: DispatchQueue.main)
            .sink { [weak self] error in
                self?.connectionError = error
            }
            .store(in: &cancellables)

        connection.incoming
            .receive(on: DispatchQueue.main)
            .sink { [weak self] message in
                self?.handle(message)
            }
            .store(in: &cancellables)
    }

    deinit {
        failAllPendingCreates(AppError.notConnected)
    }

    /// Called once by the root view. Reconnects saved credentials automatically.
    func start() {
        guard !started else { return }
        started = true
        guard !savedServerAddress.isEmpty, !savedToken.isEmpty else { return }
        _ = connect(
            serverAddress: savedServerAddress,
            token: savedToken,
            deviceName: savedDeviceName,
            saveCredentials: false
        )
    }

    @discardableResult
    func connect(
        serverAddress: String,
        token: String,
        deviceName: String,
        saveCredentials: Bool
    ) -> Bool {
        let trimmedAddress = serverAddress.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedName = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)

        guard APIService.websocketURL(from: trimmedAddress) != nil else {
            banner = AppError.invalidServerAddress.errorDescription
            return false
        }
        guard !trimmedToken.isEmpty else {
            banner = AppError.missingToken.errorDescription
            return false
        }

        let name = trimmedName.isEmpty
            ? (UIDevice.current.name.isEmpty ? "iPhone" : UIDevice.current.name)
            : trimmedName

        savedServerAddress = trimmedAddress
        savedToken = trimmedToken
        savedDeviceName = name
        banner = nil
        connectionError = nil

        if saveCredentials {
            let defaults = UserDefaults.standard
            defaults.set(trimmedAddress, forKey: Self.serverAddressKey)
            defaults.set(name, forKey: Self.deviceNameKey)
            KeychainStore.save(trimmedToken, account: Self.tokenAccount)
        }

        connection.connect(
            settings: ConnectionSettings(
                serverAddress: trimmedAddress,
                token: trimmedToken,
                deviceName: name
            )
        )
        return true
    }

    func retryConnection() {
        guard !savedServerAddress.isEmpty, !savedToken.isEmpty else { return }
        if connectionState.isConnected { return }
        connection.connect(
            settings: ConnectionSettings(
                serverAddress: savedServerAddress,
                token: savedToken,
                deviceName: savedDeviceName
            )
        )
    }

    func cancelConnection() {
        connection.disconnect()
        connectionError = nil
        banner = nil
    }

    func disconnectAndEdit() {
        connection.disconnect()
        hasEverAuthenticated = false
        projects = []
        sessions = []
        serverInfo = nil
        banner = nil
        failAllPendingCreates(AppError.notConnected)
    }

    func refresh() {
        guard connectionState.isConnected else { return }
        _ = connection.send(.projectList)
        _ = connection.send(.sessionList)
    }

    func handleScenePhase(active: Bool) {
        connection.handleForeground(active)
    }

    func dismissBanner() {
        banner = nil
    }

    func createSession(in project: RemoteProject) async throws -> RemoteSession {
        guard connectionState.isConnected else {
            throw AppError.notConnected
        }

        let requestId = UUID().uuidString
        return try await withCheckedThrowingContinuation { continuation in
            let timeout = DispatchWorkItem { [weak self] in
                self?.completeCreate(requestId, result: .failure(AppError.timedOut))
            }
            pendingCreates[requestId] = PendingCreate(
                continuation: continuation,
                timeout: timeout
            )
            DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: timeout)

            let sent = connection.send(
                .createSession(
                    projectId: project.id,
                    title: nil,
                    requestId: requestId
                )
            )
            if !sent {
                completeCreate(requestId, result: .failure(AppError.notConnected))
            }
        }
    }

    private func handle(_ message: ServerMessage) {
        switch message.type {
        case "auth.success":
            hasEverAuthenticated = true
            connectionError = nil
            if let protocolVersion = message.protocolVersion {
                serverInfo = ServerInfo(
                    protocolVersion: protocolVersion,
                    version: message.version ?? "unknown",
                    model: message.model,
                    agentConfigured: message.agentConfigured ?? false
                )
            }

        case "project.list":
            projects = (message.projects ?? []).sorted { $0.modifiedAt > $1.modifiedAt }

        case "session.list":
            sessions = (message.sessions ?? []).sorted { $0.updatedAt > $1.updatedAt }

        case "session.created":
            guard let session = message.session else { return }
            upsert(session)
            if let requestId = message.requestId {
                completeCreate(requestId, result: .success(session))
            }

        case "session.updated":
            if let session = message.session {
                upsert(session)
            }

        case "agent.status":
            guard let sessionId = message.sessionId,
                  let statusRaw = message.status else {
                return
            }
            if let index = sessions.firstIndex(where: { $0.id == sessionId }) {
                sessions[index] = sessions[index].updating(
                    status: SessionStatus(serverValue: statusRaw),
                    detail: message.detail
                )
                sortSessions()
            }

        case "error":
            let messageText = message.message ?? "The server reported an error."
            if let requestId = message.requestId,
               pendingCreates[requestId] != nil {
                completeCreate(requestId, result: .failure(AppError.server(messageText)))
                return
            }
            if message.sessionId == nil {
                banner = messageText
            }

        default:
            break
        }
    }

    private func upsert(_ session: RemoteSession) {
        if let index = sessions.firstIndex(where: { $0.id == session.id }) {
            sessions[index] = session
        } else {
            sessions.append(session)
        }
        sortSessions()
    }

    private func sortSessions() {
        sessions.sort { $0.updatedAt > $1.updatedAt }
    }

    private func completeCreate(
        _ requestId: String,
        result: Result<RemoteSession, Error>
    ) {
        guard let pending = pendingCreates.removeValue(forKey: requestId) else {
            return
        }
        pending.timeout.cancel()
        pending.continuation.resume(with: result)
    }

    private func failAllPendingCreates(_ error: Error) {
        guard !pendingCreates.isEmpty else { return }
        let pending = pendingCreates
        pendingCreates.removeAll()
        for item in pending.values {
            item.timeout.cancel()
            item.continuation.resume(throwing: error)
        }
    }
}
