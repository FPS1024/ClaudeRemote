import Combine
import Foundation

/// Manages one open chat transcript. Transcripts are replayed from the server
/// on every (re)connect, so leaving and reopening a session is lossless.
final class SessionViewModel: ObservableObject {
    @Published private(set) var session: RemoteSession
    @Published private(set) var items: [ChatItem] = []
    @Published private(set) var connectionState: ConnectionState
    @Published private(set) var isLoadingHistory = false
    @Published private(set) var hasLoadedHistory = false
    @Published private(set) var statusDetail: String?
    @Published private(set) var streamRevision = 0
    @Published var errorMessage: String?
    @Published var activeApprovalID: String?

    private let connection: ConnectionManager
    private var cancellables = Set<AnyCancellable>()
    private var hasConversation = false
    private var historyInFlight = false
    private var bufferedMessages: [ServerMessage] = []
    private var historyTimeout: DispatchWorkItem?

    init(connection: ConnectionManager, session: RemoteSession) {
        self.connection = connection
        self.session = session
        self.connectionState = connection.state

        connection.incoming
            .receive(on: DispatchQueue.main)
            .sink { [weak self] message in
                self?.handle(message)
            }
            .store(in: &cancellables)

        connection.$state
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] state in
                guard let self else { return }
                self.connectionState = state
                if state.isConnected {
                    self.requestHistory()
                } else {
                    self.abandonHistoryRequest()
                }
            }
            .store(in: &cancellables)
    }

    deinit {
        historyTimeout?.cancel()
    }

    var isReadyForInput: Bool {
        connectionState.isConnected && hasLoadedHistory && !isLoadingHistory
    }

    var isBusy: Bool {
        session.statusValue.isActive || pendingApprovalCount > 0
    }

    var pendingApprovalCount: Int {
        approvalItems.filter { $0.decision == nil && !$0.isExpired }.count
    }

    var activeApproval: ApprovalRecord? {
        guard let activeApprovalID else { return nil }
        return approvalItems.first { $0.id == activeApprovalID }
    }

    var pendingApprovals: [ApprovalRecord] {
        approvalItems.filter { $0.decision == nil && !$0.isExpired }
    }

    @discardableResult
    func send(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        guard connectionState.isConnected else {
            errorMessage = AppError.notConnected.errorDescription
            return false
        }
        guard isReadyForInput else {
            errorMessage = "The session transcript is still loading."
            return false
        }

        let requestId = UUID().uuidString
        let command: ClientCommand = hasConversation
            ? .sendToAgent(sessionId: session.id, content: trimmed, requestId: requestId)
            : .startAgent(sessionId: session.id, prompt: trimmed, requestId: requestId)

        guard connection.send(command) else {
            errorMessage = AppError.notConnected.errorDescription
            return false
        }
        hasConversation = true
        errorMessage = nil
        return true
    }

    func stop() {
        guard connectionState.isConnected else {
            errorMessage = AppError.notConnected.errorDescription
            return
        }
        if !connection.send(.stopAgent(sessionId: session.id)) {
            errorMessage = AppError.notConnected.errorDescription
        }
    }

    @discardableResult
    func respondToApproval(
        id: String,
        decision: ApprovalDecision,
        reason: String? = nil
    ) -> Bool {
        guard let index = approvalItems.firstIndex(where: { $0.id == id }),
              approvalItems[index].decision == nil else {
            return false
        }
        guard connectionState.isConnected else {
            errorMessage = AppError.notConnected.errorDescription
            return false
        }
        guard connection.send(
            .approvalResponse(id: id, decision: decision, reason: reason)
        ) else {
            errorMessage = AppError.notConnected.errorDescription
            return false
        }

        var record = approvalItems[index]
        record.isResolving = true
        replaceApproval(record)
        if activeApprovalID == id {
            activeApprovalID = nil
        }
        errorMessage = nil
        return true
    }

    func openApproval(id: String) {
        activeApprovalID = id
    }

    func dismissApprovalSheet() {
        activeApprovalID = nil
    }

    func dismissError() {
        errorMessage = nil
    }

    // MARK: - Incoming events

    private func handle(_ message: ServerMessage) {
        if message.type == "session.history" {
            guard message.sessionId == session.id else { return }
            applyHistory(message)
            return
        }

        if message.type == "error" {
            guard message.sessionId == session.id else { return }
            if historyInFlight {
                bufferedMessages.append(message)
            } else {
                apply(message, fromHistory: false)
            }
            return
        }

        if message.type == "session.updated" {
            guard message.session?.id == session.id else { return }
            if historyInFlight {
                bufferedMessages.append(message)
            } else {
                apply(message, fromHistory: false)
            }
            return
        }

        guard isSessionEvent(message), message.sessionId == session.id else {
            return
        }
        if historyInFlight {
            bufferedMessages.append(message)
        } else {
            apply(message, fromHistory: false)
        }
    }

    private func isSessionEvent(_ message: ServerMessage) -> Bool {
        switch message.type {
        case "agent.user",
             "agent.output",
             "agent.tool",
             "agent.tool_result",
             "agent.tool_progress",
             "agent.status",
             "agent.result",
             "agent.notice",
             "approval.request",
             "approval.response":
            return true
        default:
            return false
        }
    }

    private func requestHistory() {
        guard connectionState.isConnected, !historyInFlight else { return }

        historyInFlight = true
        isLoadingHistory = true
        historyTimeout?.cancel()

        let timeout = DispatchWorkItem { [weak self] in
            self?.finishHistoryWithoutResponse()
        }
        historyTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: timeout)

        let sent = connection.send(
            .sessionHistory(sessionId: session.id, limit: APIService.historyLimit)
        )
        if !sent {
            finishHistoryWithoutResponse()
        }
    }

    private func applyHistory(_ message: ServerMessage) {
        historyTimeout?.cancel()
        historyTimeout = nil
        historyInFlight = false
        isLoadingHistory = false

        if let remoteSession = message.session {
            session = remoteSession
        }

        items.removeAll()
        activeApprovalID = nil
        statusDetail = nil
        errorMessage = nil
        hasConversation = false

        for event in message.events ?? [] {
            apply(event, fromHistory: true)
        }

        hasLoadedHistory = true
        let buffered = bufferedMessages
        bufferedMessages.removeAll()

        // Messages that arrived while the snapshot was being fetched are
        // replayed afterwards; item ids make most of these idempotent.
        for event in buffered {
            apply(event, fromHistory: false)
        }
        streamRevision += 1
    }

    private func finishHistoryWithoutResponse() {
        guard historyInFlight else { return }
        historyTimeout?.cancel()
        historyTimeout = nil
        historyInFlight = false
        isLoadingHistory = false
        hasLoadedHistory = true
        errorMessage = "Could not load the full transcript. New activity will still appear."
        flushBufferedMessages()
    }

    private func abandonHistoryRequest() {
        historyTimeout?.cancel()
        historyTimeout = nil
        guard historyInFlight else { return }
        historyInFlight = false
        isLoadingHistory = false
        flushBufferedMessages()
    }

    private func flushBufferedMessages() {
        guard !bufferedMessages.isEmpty else { return }
        let buffered = bufferedMessages
        bufferedMessages.removeAll()
        for event in buffered {
            apply(event, fromHistory: false)
        }
    }

    private func apply(_ message: ServerMessage, fromHistory: Bool) {
        switch message.type {
        case "agent.user":
            guard let id = message.messageId, let text = message.text else { return }
            guard !items.contains(where: {
                if case .user(let turn) = $0 { return turn.id == id }
                return false
            }) else { return }
            let createdAt = message.createdAt?.millisecondsDate ?? Date()
            items.append(.user(UserTurn(id: id, text: text, createdAt: createdAt)))
            hasConversation = true
            streamRevision += 1

        case "agent.output":
            guard let messageId = message.messageId, let text = message.text else { return }
            let isDelta = message.delta ?? false
            if let index = assistantIndex(messageId) {
                guard case .assistant(var turn) = items[index] else { return }
                if isDelta {
                    guard turn.isStreaming else { return }
                    turn.text += text
                } else {
                    turn.text = text
                    turn.isStreaming = false
                }
                items[index] = .assistant(turn)
            } else {
                items.append(
                    .assistant(
                        AssistantTurn(
                            id: messageId,
                            text: text,
                            isStreaming: isDelta
                        )
                    )
                )
            }
            streamRevision += 1

        case "agent.tool":
            guard let toolUseId = message.toolUseId,
                  let name = message.name else { return }
            let input = message.input ?? .null
            if let index = toolIndex(toolUseId) {
                guard case .tool(var call) = items[index] else { return }
                call.name = name
                call.summary = message.summary ?? call.summary
                call.input = input
                items[index] = .tool(call)
            } else {
                items.append(
                    .tool(
                        ToolCall(
                            toolUseId: toolUseId,
                            name: name,
                            summary: message.summary ?? name,
                            input: input,
                            output: nil,
                            isError: false,
                            elapsedSeconds: nil,
                            isFinished: false
                        )
                    )
                )
            }
            streamRevision += 1

        case "agent.tool_result":
            guard let toolUseId = message.toolUseId else { return }
            if let index = toolIndex(toolUseId) {
                guard case .tool(var call) = items[index] else { return }
                call.output = message.output ?? ""
                call.isError = message.isError ?? false
                call.isFinished = true
                items[index] = .tool(call)
            } else {
                items.append(
                    .tool(
                        ToolCall(
                            toolUseId: toolUseId,
                            name: message.name ?? "Tool",
                            summary: "",
                            input: .null,
                            output: message.output ?? "",
                            isError: message.isError ?? false,
                            elapsedSeconds: nil,
                            isFinished: true
                        )
                    )
                )
            }
            streamRevision += 1

        case "agent.tool_progress":
            guard let toolUseId = message.toolUseId,
                  let index = toolIndex(toolUseId),
                  case .tool(var call) = items[index] else { return }
            call.elapsedSeconds = message.elapsedSeconds
            if let name = message.name, !name.isEmpty {
                call.name = name
            }
            items[index] = .tool(call)

        case "agent.status":
            guard let status = message.status else { return }
            session = session.updating(
                status: SessionStatus(serverValue: status),
                detail: message.detail
            )
            if let detail = message.detail, !detail.isEmpty {
                statusDetail = detail
            } else if status == "idle" || status == "running" {
                statusDetail = nil
            }

        case "agent.result":
            let errors = message.errors ?? []
            let errorText: String?
            if message.isError == true {
                errorText = errors.isEmpty ? message.text : errors.joined(separator: "\n")
            } else {
                errorText = nil
            }
            items.append(
                .result(
                    TurnResult(
                        id: UUID().uuidString,
                        durationMs: message.durationMs ?? 0,
                        totalCostUsd: message.totalCostUsd ?? 0,
                        numTurns: message.numTurns ?? 0,
                        isError: message.isError ?? false,
                        interrupted: message.interrupted ?? false,
                        errorText: errorText
                    )
                )
            )
            streamRevision += 1

        case "agent.notice":
            guard let text = message.text, !text.isEmpty else { return }
            items.append(
                .notice(
                    SystemNotice(
                        id: UUID().uuidString,
                        level: message.level ?? "info",
                        text: text,
                        createdAt: Date()
                    )
                )
            )
            streamRevision += 1

        case "approval.request":
            guard let id = message.id,
                  let tool = message.tool else { return }
            let requestedAt = message.requestedAt?.millisecondsDate ?? Date()
            let expiresAt = message.expiresAt?.millisecondsDate
                ?? requestedAt.addingTimeInterval(120)
            let newRecord = ApprovalRecord(
                id: id,
                sessionId: message.sessionId ?? session.id,
                toolUseId: message.toolUseId ?? "",
                tool: tool,
                summary: message.summary ?? tool,
                title: message.title,
                displayName: message.displayName,
                description: message.description,
                decisionReason: message.decisionReason,
                input: message.input ?? .null,
                requestedAt: requestedAt,
                expiresAt: expiresAt,
                decision: nil,
                automatic: false,
                reason: nil,
                isResolving: false
            )

            if let index = approvalIndex(id) {
                guard case .approval(var existing) = items[index] else { return }
                newRecord.approvalMerge(into: &existing)
                items[index] = .approval(existing)
            } else {
                items.append(.approval(newRecord))
            }

            if !fromHistory,
               activeApprovalID == nil,
               !newRecord.isExpired {
                activeApprovalID = id
            }
            streamRevision += 1

        case "approval.response":
            guard let id = message.id,
                  let index = approvalIndex(id),
                  case .approval(var record) = items[index] else { return }
            record.decision = message.decision.flatMap(ApprovalDecision.init(rawValue:))
            record.automatic = message.automatic ?? false
            record.reason = message.reason
            record.isResolving = false
            items[index] = .approval(record)

            if activeApprovalID == id {
                activeApprovalID = nil
                if !fromHistory {
                    activeApprovalID = pendingApprovals.first?.id
                }
            }
            streamRevision += 1

        case "session.updated":
            if let remoteSession = message.session {
                session = remoteSession
            }

        case "error":
            let text = message.message ?? "The server reported an error."
            errorMessage = text
            items.append(
                .notice(
                    SystemNotice(
                        id: UUID().uuidString,
                        level: "error",
                        text: text,
                        createdAt: Date()
                    )
                )
            )
            streamRevision += 1

        default:
            break
        }
    }

    private func assistantIndex(_ messageId: String) -> Int? {
        items.firstIndex {
            if case .assistant(let turn) = $0 { return turn.id == messageId }
            return false
        }
    }

    private func toolIndex(_ toolUseId: String) -> Int? {
        items.firstIndex {
            if case .tool(let call) = $0 { return call.toolUseId == toolUseId }
            return false
        }
    }

    private func approvalIndex(_ approvalId: String) -> Int? {
        items.firstIndex {
            if case .approval(let record) = $0 { return record.id == approvalId }
            return false
        }
    }

    private var approvalItems: [ApprovalRecord] {
        items.compactMap {
            if case .approval(let record) = $0 { return record }
            return nil
        }
    }

    private func replaceApproval(_ record: ApprovalRecord) {
        guard let index = approvalIndex(record.id) else { return }
        items[index] = .approval(record)
    }
}

private extension ApprovalRecord {
    /// A replayed/live request for an already-known approval should not erase a
    /// decision that already arrived.
    func approvalMerge(into existing: inout ApprovalRecord) {
        if existing.decision != nil {
            return
        }
        existing = ApprovalRecord(
            id: existing.id,
            sessionId: sessionId,
            toolUseId: toolUseId,
            tool: tool,
            summary: summary,
            title: title,
            displayName: displayName,
            description: description,
            decisionReason: decisionReason,
            input: input,
            requestedAt: existing.requestedAt,
            expiresAt: expiresAt,
            decision: existing.decision,
            automatic: existing.automatic,
            reason: existing.reason,
            isResolving: existing.isResolving
        )
    }
}
