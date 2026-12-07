import SwiftUI

struct ConnectionDetailsView: View {
    @ObservedObject var model: AppModel
    @Environment(\.presentationMode) private var presentationMode

    var body: some View {
        NavigationView {
            Form {
                Section {
                    HStack(spacing: 8) {
                        if model.connectionState.isConnecting {
                            ProgressView()
                                .scaleEffect(0.7)
                        } else {
                            StatusDot(color: statusColor)
                        }
                        Text(model.connectionState.label)
                    }

                    detailRow(
                        label: "Server",
                        value: APIService.displayAddress(from: model.savedServerAddress)
                    )
                    detailRow(
                        label: "Device Token",
                        value: APIService.maskedToken(model.savedToken)
                    )
                    detailRow(label: "Device", value: model.savedDeviceName)

                    if let error = model.connectionError,
                       !error.isEmpty,
                       !model.connectionState.isConnected {
                        Text(error)
                            .font(.footnote)
                            .foregroundColor(.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } header: {
                    Text("Connection")
                } footer: {
                    Text("The device token is stored securely in the iOS Keychain.")
                }

                if let info = model.serverInfo {
                    Section {
                        detailRow(label: "Version", value: info.version)
                        detailRow(label: "Model", value: info.model ?? "Default")
                        detailRow(label: "Protocol", value: "v\(info.protocolVersion)")
                        HStack {
                            Text("Anthropic API Key")
                            Spacer()
                            Text(info.agentConfigured ? "Configured" : "Missing")
                                .foregroundColor(info.agentConfigured ? .secondary : .red)
                        }
                    } header: {
                        Text("Agent")
                    } footer: {
                        if !info.agentConfigured {
                            Text("Add ANTHROPIC_API_KEY to server/.env and restart the server.")
                        }
                    }
                }

                Section {
                    if !model.connectionState.isConnected {
                        Button {
                            Haptics.tap()
                            model.retryConnection()
                        } label: {
                            HStack {
                                Image(systemName: "arrow.clockwise")
                                Text("Retry Connection")
                            }
                        }
                    }

                    Button(role: .destructive) {
                        Haptics.warning()
                        model.disconnectAndEdit()
                        presentationMode.wrappedValue.dismiss()
                    } label: {
                        HStack {
                            Image(systemName: "rectangle.portrait.and.arrow.right")
                            Text("Disconnect & Edit Connection")
                        }
                    }
                }
            }
            .navigationTitle("Connection")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        presentationMode.wrappedValue.dismiss()
                    }
                }
            }
        }
        .navigationViewStyle(StackNavigationViewStyle())
    }

    private var statusColor: Color {
        switch model.connectionState {
        case .connected:
            return .green
        case .connecting, .reconnecting:
            return .orange
        case .failed:
            return .red
        case .disconnected:
            return .secondary
        }
    }

    private func detailRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
            Spacer()
            Text(value)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.trailing)
        }
    }
}
