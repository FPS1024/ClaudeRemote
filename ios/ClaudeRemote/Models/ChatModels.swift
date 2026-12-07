import Foundation

struct UserTurn: Identifiable, Equatable {
    let id: String
    let text: String
    let createdAt: Date
}

struct AssistantTurn: Identifiable, Equatable {
    let id: String
    var text: String
    var isStreaming: Bool
}

struct ToolCall: Identifiable, Equatable {
    var id: String { toolUseId }
    let toolUseId: String
    var name: String
    var summary: String
    var input: JSONValue
    var output: String?
    var isError: Bool
    var elapsedSeconds: Double?
    var isFinished: Bool
}

struct ApprovalRecord: Identifiable, Equatable {
    let id: String
    let sessionId: String
    let toolUseId: String
    let tool: String
    let summary: String
    let title: String?
    let displayName: String?
    let description: String?
    let decisionReason: String?
    let input: JSONValue
    let requestedAt: Date
    let expiresAt: Date
    var decision: ApprovalDecision?
    var automatic: Bool
    var reason: String?
    var isResolving: Bool

    var isExpired: Bool {
        decision == nil && Date() > expiresAt
    }

    var commandPreview: String? {
        input["command"]?.stringValue
    }

    var pathPreview: String? {
        input["file_path"]?.stringValue
            ?? input["path"]?.stringValue
            ?? input["notebook_path"]?.stringValue
    }
}

struct TurnResult: Identifiable, Equatable {
    let id: String
    let durationMs: Double
    let totalCostUsd: Double
    let numTurns: Int
    let isError: Bool
    let interrupted: Bool
    let errorText: String?
}

struct SystemNotice: Identifiable, Equatable {
    let id: String
    let level: String
    let text: String
    let createdAt: Date
}

enum ChatItem: Identifiable, Equatable {
    case user(UserTurn)
    case assistant(AssistantTurn)
    case tool(ToolCall)
    case approval(ApprovalRecord)
    case result(TurnResult)
    case notice(SystemNotice)

    var id: String {
        switch self {
        case .user(let turn):
            return "user-\(turn.id)"
        case .assistant(let turn):
            return "assistant-\(turn.id)"
        case .tool(let call):
            return "tool-\(call.toolUseId)"
        case .approval(let record):
            return "approval-\(record.id)"
        case .result(let result):
            return "result-\(result.id)"
        case .notice(let notice):
            return "notice-\(notice.id)"
        }
    }
}
