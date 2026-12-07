import SwiftUI

struct ConsoleView: View {
    @ObservedObject var model: AppModel

    @State private var newSession: RemoteSession?
    @State private var showNewChat = false
    @State private var creatingProjectID: String?
    @State private var showSettings = false
    @State private var actionError: String?
    @State private var showActionError = false

    var body: some View {
        NavigationView {
            List {
                errorSection
                connectionSection
                serverWarningSection
                sessionsSection
                projectsSection
            }
            .listStyle(.insetGrouped)
            .navigationTitle("Claude Remote")
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItemGroup(placement: .navigationBarTrailing) {
                    if !model.projects.isEmpty {
                        Menu {
                            ForEach(model.projects) { project in
                                Button(project.name) {
                                    start(project)
                                }
                            }
                        } label: {
                            Image(systemName: "square.and.pencil")
                        }
                        .disabled(creatingProjectID != nil || !model.connectionState.isConnected)
                        .accessibilityLabel("New session")
                    }

                    Button {
                        Haptics.tap()
                        showSettings = true
                    } label: {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel("Connection settings")
                }
            }
            .refreshable {
                model.refresh()
            }
            .background(newSessionLink)
            .sheet(isPresented: $showSettings) {
                ConnectionDetailsView(model: model)
            }
            .alert("Unable to Start Session", isPresented: $showActionError) {
                Button("OK", role: .cancel) {}
            } message: {
                Text(actionError ?? "Unknown error")
            }
        }
        .navigationViewStyle(StackNavigationViewStyle())
    }

    private var newSessionLink: some View {
        NavigationLink(
            destination: Group {
                if let newSession {
                    ChatView(model: model, session: newSession)
                }
            },
            isActive: $showNewChat
        ) {
            EmptyView()
        }
        .hidden()
    }

    @ViewBuilder
    private var errorSection: some View {
        if let banner = model.banner, !banner.isEmpty {
            Section {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "exclamationmark.circle.fill")
                        .foregroundColor(.red)
                    Text(banner)
                        .font(.footnote)
                        .foregroundColor(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    Button("Dismiss") {
                        model.dismissBanner()
                    }
                    .font(.footnote)
                    .buttonStyle(.borderless)
                }
            }
        }
    }

    @ViewBuilder
    private var connectionSection: some View {
        if !model.connectionState.isConnected {
            Section {
                HStack(alignment: .center, spacing: 12) {
                    if model.connectionState.isConnecting {
                        ProgressView()
                            .scaleEffect(0.8)
                    } else {
                        Image(systemName: "wifi.exclamationmark")
                            .foregroundColor(.orange)
                    }

                    VStack(alignment: .leading, spacing: 2) {
                        Text(
                            model.connectionState.isConnecting
                                ? "Connecting…"
                                : "Server Unavailable"
                        )
                        .font(.body)

                        if let error = model.connectionError, !error.isEmpty {
                            Text(error)
                                .font(.footnote)
                                .foregroundColor(.secondary)
                                .lineLimit(2)
                        }
                    }

                    Spacer(minLength: 4)

                    if !model.connectionState.isConnecting {
                        Button("Retry") {
                            Haptics.tap()
                            model.retryConnection()
                        }
                        .buttonStyle(.borderless)
                    }
                }
            } header: {
                Text("Server")
            }
        }
    }

    @ViewBuilder
    private var serverWarningSection: some View {
        if model.serverInfo?.agentConfigured == false {
            Section {
                Label {
                    Text("Anthropic API key is missing")
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundColor(.orange)
                }
            } footer: {
                Text("Add ANTHROPIC_API_KEY to server/.env and restart the Claude Remote server before starting a session.")
            }
        }
    }

    private var sessionsSection: some View {
        Section {
            if model.sessions.isEmpty {
                EmptyStateView(
                    systemImage: "bubble.left.and.bubble.right",
                    title: "No Sessions",
                    message: "Start a session from a project below."
                )
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            } else {
                ForEach(model.sessions) { session in
                    NavigationLink(
                        destination: ChatView(model: model, session: session)
                    ) {
                        SessionRowView(session: session)
                    }
                }
            }
        } header: {
            Text("Sessions")
        }
    }

    private var projectsSection: some View {
        Section {
            if model.projects.isEmpty {
                EmptyStateView(
                    systemImage: "folder",
                    title: "No Projects",
                    message: "Add folders under PROJECT_ROOT on your Ubuntu server, then pull to refresh."
                )
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            } else {
                ForEach(model.projects) { project in
                    ProjectRowView(
                        project: project,
                        isStarting: creatingProjectID == project.id,
                        isDisabled: creatingProjectID != nil || !model.connectionState.isConnected
                    ) {
                        start(project)
                    }
                }
            }
        } header: {
            Text("Projects")
        } footer: {
            Text("Choose a project to start a new Claude Code session on your server.")
        }
    }

    private func start(_ project: RemoteProject) {
        guard model.connectionState.isConnected, creatingProjectID == nil else {
            return
        }
        Haptics.tap()
        creatingProjectID = project.id

        Task { @MainActor in
            do {
                let session = try await model.createSession(in: project)
                creatingProjectID = nil
                newSession = session
                showNewChat = true
            } catch {
                creatingProjectID = nil
                actionError = error.localizedDescription
                showActionError = true
                Haptics.error()
            }
        }
    }
}

private struct ProjectRowView: View {
    let project: RemoteProject
    let isStarting: Bool
    let isDisabled: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: "folder")
                    .font(.title3)
                    .foregroundColor(.accentColor)
                    .frame(width: 28)

                VStack(alignment: .leading, spacing: 2) {
                    Text(project.name)
                        .font(.body)
                        .foregroundColor(.primary)
                        .lineLimit(1)

                    Text(
                        project.isGit
                            ? "Git repository · \(APIService.relativeTime(from: project.modifiedDate))"
                            : "Directory · \(APIService.relativeTime(from: project.modifiedDate))"
                    )
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .lineLimit(1)
                }

                Spacer(minLength: 4)

                if isStarting {
                    ProgressView()
                        .scaleEffect(0.8)
                } else {
                    Image(systemName: "plus.circle.fill")
                        .font(.title3)
                        .foregroundColor(.accentColor)
                }
            }
            .padding(.vertical, 3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .opacity(isDisabled && !isStarting ? 0.5 : 1)
    }
}

private struct SessionRowView: View {
    let session: RemoteSession

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            StatusDot(color: statusColor)

            VStack(alignment: .leading, spacing: 3) {
                Text(session.title)
                    .font(.body)
                    .foregroundColor(.primary)
                    .lineLimit(1)

                HStack(spacing: 4) {
                    Text(session.projectName)
                    Text("·")
                    Text(APIService.relativeTime(from: session.updatedDate))
                }
                .font(.caption)
                .foregroundColor(.secondary)
                .lineLimit(1)

                if session.statusValue == .awaitingApproval {
                    Text("Waiting for approval")
                        .font(.caption)
                        .foregroundColor(.orange)
                } else if session.statusValue == .error,
                          let error = session.lastError,
                          !error.isEmpty {
                    Text(error)
                        .font(.caption)
                        .foregroundColor(.red)
                        .lineLimit(1)
                }
            }

            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
    }

    private var statusColor: Color {
        switch session.statusValue {
        case .running, .starting:
            return .green
        case .awaitingApproval:
            return .orange
        case .interrupting:
            return .orange
        case .error:
            return .red
        case .idle, .interrupted, .unknown:
            return .secondary
        }
    }
}
