import SwiftUI

struct ChatItemView: View {
    let item: ChatItem
    var onReviewApproval: (String) -> Void = { _ in }

    var body: some View {
        switch item {
        case .user(let turn):
            UserMessageView(turn: turn)
        case .assistant(let turn):
            AssistantMessageView(turn: turn)
        case .tool(let call):
            ToolCallView(call: call)
        case .approval(let record):
            ApprovalRowView(record: record) {
                onReviewApproval(record.id)
            }
        case .result(let result):
            TurnResultView(result: result)
        case .notice(let notice):
            NoticeRow(notice: notice)
        }
    }
}

struct UserMessageView: View {
    let turn: UserTurn

    var body: some View {
        HStack(alignment: .bottom) {
            Spacer(minLength: 56)

            Text(turn.text)
                .font(.body)
                .foregroundColor(.white)
                .lineSpacing(2)
                .multilineTextAlignment(.leading)
                .textSelection(.enabled)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .fill(Color.accentColor)
                )
        }
    }
}

struct AssistantMessageView: View {
    let turn: AssistantTurn

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("Claude", systemImage: "sparkles")
                .font(.caption.weight(.semibold))
                .foregroundColor(.secondary)

            if turn.text.isEmpty && turn.isStreaming {
                HStack(spacing: 8) {
                    ProgressView()
                        .scaleEffect(0.7)
                    Text("Thinking…")
                        .font(.subheadline)
                        .foregroundColor(.secondary)
                }
                .padding(.vertical, 2)
            } else {
                MarkdownCodeView(text: turn.text)

                if turn.isStreaming {
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(Color.accentColor)
                        .frame(width: 7, height: 15)
                        .opacity(0.75)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct ToolCallView: View {
    let call: ToolCall
    @State private var expanded = false

    private var tint: Color {
        if call.isError { return .red }
        if call.isFinished { return .green }
        return .accentColor
    }

    private var icon: String {
        switch call.name {
        case "Bash", "PowerShell": return "terminal"
        case "Read": return "doc.text"
        case "Write", "Edit", "NotebookEdit": return "pencil"
        case "Glob", "Grep", "LSP": return "magnifyingglass"
        case "WebFetch", "WebSearch": return "globe"
        case "Task", "Agent": return "person.2"
        default: return "wrench.and.screwdriver"
        }
    }

    private var accessibilityState: String {
        if call.isError { return "Failed" }
        if call.isFinished { return "Completed" }
        return "Running"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    expanded.toggle()
                }
            } label: {
                HStack(alignment: .center, spacing: 10) {
                    Image(systemName: icon)
                        .font(.body)
                        .foregroundColor(tint)
                        .frame(width: 22)

                    VStack(alignment: .leading, spacing: 2) {
                        Text(call.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundColor(.primary)
                        Text(call.summary)
                            .font(.caption)
                            .foregroundColor(.secondary)
                            .lineLimit(expanded ? 4 : 2)
                            .multilineTextAlignment(.leading)
                    }

                    Spacer(minLength: 4)

                    if !call.isFinished && !call.isError {
                        ProgressView()
                            .scaleEffect(0.65)
                    } else {
                        Image(
                            systemName: call.isError
                                ? "exclamationmark.circle.fill"
                                : "checkmark.circle.fill"
                        )
                        .font(.footnote)
                        .foregroundColor(tint)
                    }

                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundColor(.secondary)
                        .rotationEffect(.degrees(expanded ? 180 : 0))
                }
                .padding(12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(accessibilityState)

            if expanded {
                Divider()
                    .padding(.horizontal, 12)

                VStack(alignment: .leading, spacing: 12) {
                    toolInput

                    if let output = call.output, !output.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(call.isError ? "Error" : "Output")
                                .font(.caption.weight(.semibold))
                                .foregroundColor(.secondary)
                            CodeBlockView(
                                code: output,
                                isError: call.isError
                            )
                        }
                    }
                }
                .padding(12)
            }
        }
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Color(.secondarySystemGroupedBackground))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color(.separator).opacity(0.55), lineWidth: 0.5)
        )
        .onChange(of: call.isError) { isError in
            if isError {
                withAnimation(.easeInOut(duration: 0.18)) {
                    expanded = true
                }
            }
        }
    }

    @ViewBuilder
    private var toolInput: some View {
        if let command = call.input["command"]?.stringValue, !command.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("Command")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(.secondary)
                CodeBlockView(code: command, language: "sh")
            }

            if let descriptionValue = call.input["description"]?.stringValue,
               !descriptionValue.isEmpty {
                Text(descriptionValue)
                    .font(.footnote)
                    .foregroundColor(.secondary)
            }
        } else if let path = call.input["file_path"]?.stringValue
                    ?? call.input["path"]?.stringValue
                    ?? call.input["notebook_path"]?.stringValue {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "doc.text")
                    .font(.caption)
                    .foregroundColor(.secondary)
                Text(path)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundColor(.secondary)
                    .textSelection(.enabled)
            }
        }

        if !call.input.isEmptyObject {
            VStack(alignment: .leading, spacing: 6) {
                Text("Parameters")
                    .font(.caption.weight(.semibold))
                    .foregroundColor(.secondary)
                CodeBlockView(code: call.input.prettyString, language: "json")
            }
        }
    }
}

struct ApprovalRowView: View {
    let record: ApprovalRecord
    let onReview: () -> Void

    private var stateColor: Color {
        if record.decision == .allow { return .green }
        if record.decision == .deny { return .red }
        if record.isExpired { return .secondary }
        return .orange
    }

    private var stateLabel: String {
        if let decision = record.decision {
            if record.automatic && decision == .deny {
                return "Auto-denied"
            }
            return decision == .allow ? "Allowed" : "Denied"
        }
        if record.isExpired { return "Expired" }
        if record.isResolving { return "Submitting…" }
        return "Review"
    }

    private var canReview: Bool {
        record.decision == nil && !record.isExpired && !record.isResolving
    }

    var body: some View {
        Group {
            if canReview {
                Button {
                    Haptics.tap()
                    onReview()
                } label: {
                    content
                }
                .buttonStyle(.plain)
            } else {
                content
            }
        }
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Color(.secondarySystemGroupedBackground))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color(.separator).opacity(0.55), lineWidth: 0.5)
        )
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "lock.shield.fill")
                    .font(.footnote)
                    .foregroundColor(stateColor)
                Text("Permission Required")
                    .font(.subheadline.weight(.semibold))
                    .foregroundColor(.primary)
                Spacer(minLength: 4)
                Text(stateLabel)
                    .font(.caption)
                    .foregroundColor(canReview ? .accentColor : .secondary)
            }

            Text(record.summary)
                .font(.subheadline)
                .foregroundColor(.primary)
                .fixedSize(horizontal: false, vertical: true)
                .multilineTextAlignment(.leading)

            if let reason = record.reason, !reason.isEmpty {
                Text(reason)
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .multilineTextAlignment(.leading)
            }

            HStack(spacing: 4) {
                Text(record.tool)
                Text("·")
                Text(
                    record.decision == nil
                        ? "Expires \(APIService.relativeTime(from: record.expiresAt))"
                        : (record.automatic ? "Decided automatically" : "Decided")
                )
            }
            .font(.caption2)
            .foregroundColor(.secondary)
        }
        .padding(12)
        .contentShape(Rectangle())
    }
}

struct TurnResultView: View {
    let result: TurnResult

    private var icon: String {
        if result.isError { return "xmark.circle" }
        if result.interrupted { return "stop.circle" }
        return "checkmark.circle"
    }

    private var label: String {
        if result.isError { return "Failed" }
        if result.interrupted { return "Stopped" }
        return "Completed"
    }

    private var tint: Color {
        if result.isError { return .red }
        if result.interrupted { return .orange }
        return .secondary
    }

    var body: some View {
        VStack(spacing: 6) {
            HStack(spacing: 5) {
                Image(systemName: icon)
                Text(label)
                Text("·")
                Text(APIService.duration(result.durationMs))
                if result.totalCostUsd > 0 {
                    Text("·")
                    Text(APIService.currency(result.totalCostUsd))
                }
            }
            .font(.caption)
            .foregroundColor(tint)
            .frame(maxWidth: .infinity)

            if let errorText = result.errorText, !errorText.isEmpty {
                Text(errorText)
                    .font(.footnote)
                    .foregroundColor(.red)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 2)
    }
}

struct NoticeRow: View {
    let notice: SystemNotice

    private var icon: String {
        switch notice.level {
        case "error": return "exclamationmark.circle.fill"
        case "warning": return "exclamationmark.triangle.fill"
        default: return "info.circle.fill"
        }
    }

    private var color: Color {
        switch notice.level {
        case "error": return .red
        case "warning": return .orange
        default: return .secondary
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: icon)
                .font(.footnote)
                .foregroundColor(color)
                .padding(.top, 2)
            Text(notice.text)
                .font(.footnote)
                .foregroundColor(color)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            Spacer(minLength: 0)
        }
    }
}

private extension JSONValue {
    var isEmptyObject: Bool {
        if case .object(let value) = self {
            return value.isEmpty
        }
        return false
    }
}
