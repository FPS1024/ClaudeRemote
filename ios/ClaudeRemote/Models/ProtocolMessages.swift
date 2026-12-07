import Foundation

/// Decoded server -> client frame. Unknown protocol additions are ignored by
/// Swift's synthesized decoding unless they are required with a custom decoder.
struct ServerMessage: Decodable {
    let type: String

    // Auth / errors / lists
    let protocolVersion: Int?
    let server: String?
    let version: String?
    let model: String?
    let agentConfigured: Bool?
    let at: Double?
    let code: String?
    let message: String?
    let requestId: String?
    let sessionId: String?

    let projects: [RemoteProject]?
    let sessions: [RemoteSession]?
    let session: RemoteSession?
    let events: [ServerMessage]?

    // Agent output / tools
    let messageId: String?
    let text: String?
    let delta: Bool?
    let createdAt: Double?
    let toolUseId: String?
    let name: String?
    let summary: String?
    let input: JSONValue?
    let output: String?
    let isError: Bool?
    let truncated: Bool?
    let elapsedSeconds: Double?
    let status: String?
    let detail: String?
    let subtype: String?
    let durationMs: Double?
    let durationApiMs: Double?
    let numTurns: Int?
    let totalCostUsd: Double?
    let interrupted: Bool?
    let errors: [String]?
    let permissionDenials: Int?
    let level: String?

    // Approvals
    let id: String?
    let tool: String?
    let title: String?
    let displayName: String?
    let description: String?
    let decisionReason: String?
    let requestedAt: Double?
    let expiresAt: Double?
    let agentId: String?
    let decision: String?
    let reason: String?
    let automatic: Bool?
    let decidedAt: Double?
}

enum ClientCommand {
    case auth(token: String, deviceName: String)
    case projectList
    case sessionList
    case createSession(projectId: String, title: String?, requestId: String)
    case sessionHistory(sessionId: String, limit: Int)
    case startAgent(sessionId: String, prompt: String, requestId: String)
    case sendToAgent(sessionId: String, content: String, requestId: String)
    case stopAgent(sessionId: String)
    case approvalResponse(id: String, decision: ApprovalDecision, reason: String?)
    case ping

    var payload: [String: Any] {
        switch self {
        case .auth(let token, let deviceName):
            return [
                "type": "auth",
                "token": token,
                "deviceName": deviceName,
                "protocolVersion": 1,
            ]
        case .projectList:
            return ["type": "project.list"]
        case .sessionList:
            return ["type": "session.list"]
        case .createSession(let projectId, let title, let requestId):
            var payload: [String: Any] = [
                "type": "session.create",
                "projectId": projectId,
                "requestId": requestId,
            ]
            if let title, !title.isEmpty {
                payload["title"] = title
            }
            return payload
        case .sessionHistory(let sessionId, let limit):
            return [
                "type": "session.history",
                "sessionId": sessionId,
                "limit": limit,
            ]
        case .startAgent(let sessionId, let prompt, let requestId):
            return [
                "type": "agent.start",
                "sessionId": sessionId,
                "prompt": prompt,
                "requestId": requestId,
            ]
        case .sendToAgent(let sessionId, let content, let requestId):
            return [
                "type": "agent.message",
                "sessionId": sessionId,
                "content": content,
                "requestId": requestId,
            ]
        case .stopAgent(let sessionId):
            return [
                "type": "agent.stop",
                "sessionId": sessionId,
            ]
        case .approvalResponse(let id, let decision, let reason):
            var payload: [String: Any] = [
                "type": "approval.response",
                "id": id,
                "decision": decision.rawValue,
            ]
            if let reason, !reason.isEmpty {
                payload["reason"] = reason
            }
            return payload
        case .ping:
            return ["type": "ping"]
        }
    }

    func encoded() throws -> Data {
        try JSONSerialization.data(withJSONObject: payload, options: [])
    }
}
