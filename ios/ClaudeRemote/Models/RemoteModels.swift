import Foundation

struct RemoteProject: Codable, Identifiable, Equatable {
    let id: String
    let name: String
    let isGit: Bool
    let modifiedAt: Double

    var modifiedDate: Date {
        Date(timeIntervalSince1970: modifiedAt / 1000)
    }
}

enum SessionStatus: String, Codable {
    case idle
    case starting
    case running
    case awaitingApproval = "awaiting_approval"
    case interrupting
    case interrupted
    case error
    case unknown

    init(serverValue: String) {
        self = SessionStatus(rawValue: serverValue) ?? .unknown
    }

    var label: String {
        switch self {
        case .idle: return "Idle"
        case .starting: return "Starting"
        case .running: return "Running"
        case .awaitingApproval: return "Needs approval"
        case .interrupting: return "Stopping"
        case .interrupted: return "Stopped"
        case .error: return "Error"
        case .unknown: return "Unknown"
        }
    }

    var isActive: Bool {
        switch self {
        case .starting, .running, .awaitingApproval, .interrupting:
            return true
        default:
            return false
        }
    }
}

struct RemoteSession: Codable, Identifiable, Equatable {
    let id: String
    let projectId: String
    let projectName: String
    var title: String
    var status: String
    var createdAt: Double
    var updatedAt: Double
    var lastError: String?

    var statusValue: SessionStatus {
        SessionStatus(serverValue: status)
    }

    var updatedDate: Date {
        Date(timeIntervalSince1970: updatedAt / 1000)
    }

    var createdDate: Date {
        Date(timeIntervalSince1970: createdAt / 1000)
    }

    func updating(
        status newStatus: SessionStatus,
        detail: String? = nil,
        at date: Date = Date()
    ) -> RemoteSession {
        var copy = self
        copy.status = newStatus.rawValue
        copy.updatedAt = date.timeIntervalSince1970 * 1000
        if newStatus == .error {
            copy.lastError = detail
        } else if newStatus == .idle || newStatus == .running {
            copy.lastError = nil
        }
        return copy
    }
}

struct ServerInfo: Equatable {
    var protocolVersion: Int
    var version: String
    var model: String?
    var agentConfigured: Bool
}

enum ApprovalDecision: String, Codable {
    case allow
    case deny

    var label: String {
        switch self {
        case .allow: return "Allowed"
        case .deny: return "Denied"
        }
    }
}

enum AppError: LocalizedError {
    case notConnected
    case invalidServerAddress
    case missingToken
    case timedOut
    case server(String)
    case transport(String)

    var errorDescription: String? {
        switch self {
        case .notConnected:
            return "Not connected to the Claude Remote server."
        case .invalidServerAddress:
            return "Enter a valid WebSocket address, for example ws://192.168.1.10:8787/ws."
        case .missingToken:
            return "Enter the device token shown on the server."
        case .timedOut:
            return "The server did not respond in time."
        case .server(let message):
            return message
        case .transport(let message):
            return message
        }
    }
}

extension Double {
    var millisecondsDate: Date {
        Date(timeIntervalSince1970: self / 1000)
    }
}
