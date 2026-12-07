import SwiftUI

struct ChatView: View {
    @ObservedObject var model: AppModel
    @StateObject private var viewModel: SessionViewModel
    @FocusState private var composerFocused: Bool
    @State private var draft = ""

    private let bottomID = "conversation-bottom"

    init(model: AppModel, session: RemoteSession) {
        self.model = model
        _viewModel = StateObject(
            wrappedValue: SessionViewModel(
                connection: model.connection,
                session: session
            )
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            conversation
            bottomArea
        }
        .background(Color(.systemBackground).ignoresSafeArea())
        .navigationTitle(viewModel.session.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(viewModel.session.title)
                        .font(.headline)
                        .foregroundColor(.primary)
                        .lineLimit(1)

                    HStack(spacing: 4) {
                        StatusDot(color: subtitleColor, size: 5)
                        Text(navigationSubtitle)
                            .font(.caption2)
                            .foregroundColor(.secondary)
                            .lineLimit(1)
                    }
                }
                .frame(maxWidth: 220)
            }

            ToolbarItem(placement: .navigationBarTrailing) {
                if viewModel.isBusy {
                    Button {
                        Haptics.warning()
                        viewModel.stop()
                    } label: {
                        if viewModel.session.statusValue == .interrupting {
                            ProgressView()
                                .scaleEffect(0.7)
                        } else {
                            Image(systemName: "stop.circle.fill")
                                .font(.title3)
                                .foregroundColor(.red)
                        }
                    }
                    .disabled(viewModel.session.statusValue == .interrupting)
                    .accessibilityLabel("Stop Claude")
                }
            }

            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") {
                    composerFocused = false
                }
            }
        }
        .sheet(isPresented: approvalSheetPresented) {
            if let approval = viewModel.activeApproval {
                ApprovalSheet(viewModel: viewModel, approval: approval)
            }
        }
        .onChange(of: viewModel.activeApprovalID) { id in
            if id != nil {
                composerFocused = false
            }
        }
        .onDisappear {
            composerFocused = false
        }
    }

    private var navigationSubtitle: String {
        if !viewModel.connectionState.isConnected {
            return viewModel.connectionState.isConnecting ? "Connecting" : "Offline"
        }
        switch viewModel.session.statusValue {
        case .awaitingApproval: return "Waiting for Approval"
        case .starting, .running: return "Working"
        case .interrupting: return "Stopping"
        case .error: return "Error"
        case .idle, .interrupted, .unknown: return viewModel.session.projectName
        }
    }

    private var subtitleColor: Color {
        if !viewModel.connectionState.isConnected {
            return viewModel.connectionState.isConnecting ? .orange : .red
        }
        switch viewModel.session.statusValue {
        case .awaitingApproval, .interrupting: return .orange
        case .starting, .running: return .green
        case .error: return .red
        case .idle, .interrupted, .unknown: return .secondary
        }
    }

    private var conversation: some View {
        ScrollViewReader { proxy in
            ScrollView(showsIndicators: false) {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if viewModel.items.isEmpty {
                        if viewModel.isLoadingHistory {
                            ProgressView("Loading conversation…")
                                .frame(maxWidth: .infinity)
                                .padding(.top, 56)
                        } else {
                            emptyConversation
                        }
                    } else {
                        ForEach(viewModel.items) { item in
                            ChatItemView(
                                item: item,
                                onReviewApproval: { approvalID in
                                    viewModel.openApproval(id: approvalID)
                                }
                            )
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .id(item.id)
                        }
                    }

                    Color.clear
                        .frame(height: 1)
                        .id(bottomID)
                }
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 12)
            }
            .onChange(of: viewModel.items.count) { _ in
                scrollToBottom(proxy: proxy, animated: true)
            }
            .onChange(of: viewModel.streamRevision) { _ in
                scrollToBottom(proxy: proxy, animated: false)
            }
            .onAppear {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                    scrollToBottom(proxy: proxy, animated: false)
                }
            }
        }
    }

    private var emptyConversation: some View {
        VStack(spacing: 14) {
            Image(systemName: "terminal")
                .font(.system(size: 40))
                .foregroundColor(.secondary)

            Text("Start a Conversation")
                .font(.title3)
                .fontWeight(.semibold)

            Text("Claude runs in \(viewModel.session.projectName) on your Ubuntu server.")
                .font(.subheadline)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)

            if viewModel.isBusy {
                HStack(spacing: 8) {
                    ProgressView()
                        .scaleEffect(0.7)
                    Text("Claude is working…")
                        .font(.subheadline)
                        .foregroundColor(.secondary)
                }
                .padding(.top, 8)
            } else {
                VStack(spacing: 8) {
                    suggestionButton(
                        "Explain this codebase",
                        systemImage: "doc.text.magnifyingglass"
                    ) {
                        sendSuggestion("Explain this codebase and its architecture.")
                    }
                    suggestionButton(
                        "Run the tests and fix failures",
                        systemImage: "checkmark.seal"
                    ) {
                        sendSuggestion("Run the tests and fix any failures.")
                    }
                    suggestionButton(
                        "Review my latest changes",
                        systemImage: "magnifyingglass"
                    ) {
                        sendSuggestion("Review my latest changes for bugs.")
                    }
                }
                .padding(.top, 10)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 56)
    }

    private func suggestionButton(
        _ title: String,
        systemImage: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack {
                Label(title, systemImage: systemImage)
                    .font(.subheadline)
                Spacer()
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered)
        .disabled(!viewModel.isReadyForInput)
    }

    @ViewBuilder
    private var bottomArea: some View {
        VStack(spacing: 0) {
            Divider()

            if !viewModel.connectionState.isConnected {
                connectionBanner
            }

            if let error = viewModel.errorMessage, !error.isEmpty {
                errorBanner(error)
            }

            if viewModel.pendingApprovalCount > 0, viewModel.activeApproval == nil {
                approvalBanner
            }

            composer
        }
        .background(Color(.systemBackground))
    }

    private var connectionBanner: some View {
        HStack(spacing: 8) {
            if viewModel.connectionState.isConnecting {
                ProgressView()
                    .scaleEffect(0.65)
            } else {
                Image(systemName: "wifi.slash")
                    .foregroundColor(.orange)
            }

            Text(
                viewModel.connectionState.isConnecting
                    ? "Reconnecting…"
                    : "You're offline"
            )
            .font(.footnote)

            Spacer()

            if !viewModel.connectionState.isConnecting {
                Button("Retry") {
                    Haptics.tap()
                    model.retryConnection()
                }
                .font(.footnote)
                .buttonStyle(.borderless)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 9)
        .background(Color(.secondarySystemGroupedBackground))
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.circle.fill")
                .foregroundColor(.red)
                .font(.footnote)
                .padding(.top, 1)

            Text(message)
                .font(.footnote)
                .foregroundColor(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            Spacer(minLength: 4)

            Button {
                viewModel.dismissError()
            } label: {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.semibold))
                    .foregroundColor(.secondary)
            }
            .buttonStyle(.borderless)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 9)
        .background(Color(.secondarySystemGroupedBackground))
    }

    private var approvalBanner: some View {
        HStack(spacing: 10) {
            Image(systemName: "lock.shield.fill")
                .foregroundColor(.orange)

            VStack(alignment: .leading, spacing: 1) {
                Text("Permission Required")
                    .font(.footnote.weight(.semibold))
                Text(
                    viewModel.pendingApprovalCount > 1
                        ? "\(viewModel.pendingApprovalCount) requests are waiting."
                        : "Claude is waiting for your decision."
                )
                .font(.caption)
                .foregroundColor(.secondary)
            }

            Spacer(minLength: 4)

            Button("Review") {
                guard let next = viewModel.pendingApprovals.first else { return }
                Haptics.tap()
                viewModel.openApproval(id: next.id)
            }
            .font(.footnote.weight(.semibold))
            .buttonStyle(.borderless)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 9)
        .background(Color(.secondarySystemGroupedBackground))
    }

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            ZStack(alignment: .topLeading) {
                TextEditor(text: $draft)
                    .font(.body)
                    .foregroundColor(.primary)
                    .focused($composerFocused)
                    .textInputAutocapitalization(.sentences)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .frame(height: 40)
                    .background(Color.clear)

                if draft.isEmpty {
                    Text("Message")
                        .font(.body)
                        .foregroundColor(.secondary)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .allowsHitTesting(false)
                }
            }
            .frame(height: 40)
            .background(Color(.systemBackground))
            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .stroke(Color(.separator), lineWidth: 1)
            )

            Button(action: sendDraft) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundColor(.white)
                    .frame(width: 34, height: 34)
                    .background(
                        Circle()
                            .fill(canSend ? Color.accentColor : Color(.tertiarySystemFill))
                    )
            }
            .buttonStyle(.plain)
            .disabled(!canSend)
            .accessibilityLabel("Send")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }

    private var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && viewModel.isReadyForInput
    }

    private var approvalSheetPresented: Binding<Bool> {
        Binding(
            get: { viewModel.activeApproval != nil },
            set: { presented in
                if !presented {
                    viewModel.dismissApprovalSheet()
                }
            }
        )
    }

    private func sendDraft() {
        guard canSend else { return }
        let text = draft
        if viewModel.send(text) {
            draft = ""
            Haptics.tap()
        } else {
            Haptics.error()
        }
    }

    private func sendSuggestion(_ text: String) {
        if viewModel.send(text) {
            Haptics.tap()
        } else {
            Haptics.error()
        }
    }

    private func scrollToBottom(proxy: ScrollViewProxy, animated: Bool) {
        if animated {
            withAnimation(.easeOut(duration: 0.18)) {
                proxy.scrollTo(bottomID, anchor: .bottom)
            }
        } else {
            proxy.scrollTo(bottomID, anchor: .bottom)
        }
    }
}
