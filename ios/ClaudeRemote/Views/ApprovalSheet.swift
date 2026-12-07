import Combine
import SwiftUI

struct ApprovalSheet: View {
    @ObservedObject var viewModel: SessionViewModel
    let approval: ApprovalRecord

    @Environment(\.presentationMode) private var presentationMode
    @State private var now = Date()
    @State private var showParameters = false
    @State private var submitting: ApprovalDecision?
    @State private var localError: String?

    private let timer = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    private var isExpired: Bool {
        approval.decision == nil && now >= approval.expiresAt
    }

    private var canDecide: Bool {
        approval.decision == nil && !isExpired && submitting == nil
    }

    private var remainingText: String {
        guard approval.decision == nil else { return "Decided" }
        let seconds = Int(max(0, approval.expiresAt.timeIntervalSince(now)).rounded())
        if seconds == 0 { return "Expired" }
        return String(format: "%d:%02d", seconds / 60, seconds % 60)
    }

    var body: some View {
        NavigationView {
            Form {
                Section {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: "lock.shield.fill")
                            .font(.title2)
                            .foregroundColor(.orange)

                        VStack(alignment: .leading, spacing: 4) {
                            Text(approval.title ?? approval.summary)
                                .font(.headline)
                                .foregroundColor(.primary)
                                .fixedSize(horizontal: false, vertical: true)

                            if let description = approval.description,
                               !description.isEmpty {
                                Text(description)
                                    .font(.subheadline)
                                    .foregroundColor(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    .padding(.vertical, 3)
                }

                Section {
                    detailRow(label: "Tool", value: approval.tool)
                    HStack {
                        Text("Time Remaining")
                        Spacer()
                        Text(remainingText)
                            .monospacedDigit()
                            .foregroundColor(isExpired ? .red : .secondary)
                    }
                    if let reason = approval.decisionReason, !reason.isEmpty {
                        Text(reason)
                            .font(.footnote)
                            .foregroundColor(.secondary)
                    }
                } header: {
                    Text("Request")
                } footer: {
                    Text("Approval applies to this single tool call. If you do not respond, the request is denied automatically.")
                }

                if let command = approval.commandPreview, !command.isEmpty {
                    Section {
                        Text(command)
                            .font(.system(.footnote, design: .monospaced))
                            .textSelection(.enabled)
                    } header: {
                        Text("Command")
                    }
                } else if let path = approval.pathPreview, !path.isEmpty {
                    Section {
                        Text(path)
                            .font(.system(.footnote, design: .monospaced))
                            .textSelection(.enabled)
                    } header: {
                        Text("Path")
                    }
                }

                if !isParameterPreviewEmpty {
                    Section {
                        DisclosureGroup("Show Parameters", isExpanded: $showParameters) {
                            Text(approval.input.prettyString)
                                .font(.system(.footnote, design: .monospaced))
                                .textSelection(.enabled)
                                .padding(.vertical, 4)
                        }
                    }
                }

                if let localError, !localError.isEmpty {
                    Section {
                        Label(localError, systemImage: "exclamationmark.circle.fill")
                            .font(.footnote)
                            .foregroundColor(.red)
                    }
                }
            }
            .navigationTitle("Permission Request")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Later") {
                        Haptics.tap()
                        dismiss()
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                actionBar
            }
        }
        .navigationViewStyle(StackNavigationViewStyle())
        .onReceive(timer) { date in
            now = date
        }
    }

    private var isParameterPreviewEmpty: Bool {
        approval.input.prettyString.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var actionBar: some View {
        VStack(spacing: 0) {
            Divider()

            if isExpired || approval.decision != nil {
                Text(
                    isExpired
                        ? "This request expired and will be denied."
                        : "This request has already been decided."
                )
                .font(.footnote)
                .foregroundColor(isExpired ? .red : .secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
            } else {
                HStack(spacing: 12) {
                    Button {
                        decide(.deny)
                    } label: {
                        HStack(spacing: 6) {
                            if submitting == .deny {
                                ProgressView()
                                    .scaleEffect(0.65)
                            }
                            Text("Deny")
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .disabled(!canDecide)

                    Button {
                        decide(.allow)
                    } label: {
                        HStack(spacing: 6) {
                            if submitting == .allow {
                                ProgressView()
                                    .scaleEffect(0.65)
                            }
                            Text("Allow Once")
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(!canDecide)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
            }
        }
        .background(Color(.systemBackground))
    }

    private func detailRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
            Spacer()
            Text(value)
                .foregroundColor(.secondary)
                .lineLimit(1)
        }
    }

    private func decide(_ decision: ApprovalDecision) {
        guard canDecide else { return }
        submitting = decision
        localError = nil

        if viewModel.respondToApproval(id: approval.id, decision: decision) {
            if decision == .allow {
                Haptics.success()
            } else {
                Haptics.warning()
            }
            dismiss()
        } else {
            submitting = nil
            localError = viewModel.errorMessage
                ?? "This request is no longer pending."
        }
    }

    private func dismiss() {
        viewModel.dismissApprovalSheet()
        presentationMode.wrappedValue.dismiss()
    }
}
