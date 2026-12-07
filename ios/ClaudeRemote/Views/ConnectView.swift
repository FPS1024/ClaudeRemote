import SwiftUI

struct ConnectView: View {
    @ObservedObject var model: AppModel

    private enum Field: Hashable {
        case server
        case token
    }

    @State private var serverAddress = ""
    @State private var token = ""
    @State private var revealToken = false
    @State private var showScanner = false
    @State private var localError: String?
    @State private var prefilled = false
    @FocusState private var focusedField: Field?

    private var isConnecting: Bool {
        model.connectionState.isConnecting
    }

    private var errorText: String? {
        if let localError, !localError.isEmpty {
            return localError
        }
        if let banner = model.banner, !banner.isEmpty {
            return banner
        }
        if case .failed = model.connectionState {
            return model.connectionError
        }
        return nil
    }

    var body: some View {
        NavigationView {
            ZStack {
                Color(.systemGroupedBackground)
                    .ignoresSafeArea()

                VStack(spacing: 0) {
                    topBar

                    ScrollView {
                        VStack(spacing: 0) {
                            header
                            form
                            privacyNote
                        }
                        .padding(.horizontal, 24)
                        .padding(.bottom, 40)
                    }
                }
            }
            .navigationBarHidden(true)
            .toolbar {
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") {
                        focusedField = nil
                    }
                }
            }
        }
        .navigationViewStyle(StackNavigationViewStyle())
        .onAppear(perform: prefill)
        .sheet(isPresented: $showScanner) {
            QRScannerSheet(onScanned: handleScannedPairing)
        }
    }

    private var topBar: some View {
        HStack {
            Spacer()

            Button(action: openScanner) {
                Label("Scan", systemImage: "qrcode.viewfinder")
                    .font(.subheadline.weight(.semibold))
                    .foregroundColor(.primary)
                    .padding(.horizontal, 14)
                    .frame(height: 38)
                    .background(
                        Capsule()
                            .fill(Color(.secondarySystemGroupedBackground))
                    )
            }
            .buttonStyle(.plain)
            .disabled(isConnecting)
            .accessibilityHint("Scan a pairing QR code from the server")
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
    }

    private var header: some View {
        VStack(spacing: 14) {
            BrandMark(size: 76)

            VStack(spacing: 7) {
                Text("Claude Remote")
                    .font(.largeTitle)
                    .fontWeight(.bold)
                    .foregroundColor(.primary)

                Text("Run Claude Code on your Ubuntu machine\nand supervise it from your iPhone.")
                    .font(.subheadline)
                    .foregroundColor(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.top, 26)
        .padding(.bottom, 36)
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 18) {
            field(title: "Server Address") {
                TextField("192.168.1.10:8787", text: $serverAddress)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .disableAutocorrection(true)
                    .focused($focusedField, equals: .server)
                    .submitLabel(.next)
                    .onSubmit {
                        focusedField = .token
                    }
            }

            field(title: "Device Token") {
                HStack(spacing: 8) {
                    Group {
                        if revealToken {
                            TextField("Paste your device token", text: $token)
                        } else {
                            SecureField("Paste your device token", text: $token)
                        }
                    }
                    .textInputAutocapitalization(.never)
                    .disableAutocorrection(true)
                    .focused($focusedField, equals: .token)
                    .submitLabel(.go)
                    .onSubmit(connectTapped)

                    Button {
                        Haptics.tap()
                        revealToken.toggle()
                    } label: {
                        Image(systemName: revealToken ? "eye.slash" : "eye")
                            .foregroundColor(.secondary)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(revealToken ? "Hide token" : "Show token")
                }
            }

            if let errorText, !errorText.isEmpty {
                Label(errorText, systemImage: "exclamationmark.circle.fill")
                    .font(.footnote)
                    .foregroundColor(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(spacing: 10) {
                Button(action: connectTapped) {
                    HStack(spacing: 8) {
                        if isConnecting {
                            ProgressView()
                                .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        }
                        Text(isConnecting ? "Connecting…" : "Connect")
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(isConnecting)

                if isConnecting {
                    Button("Cancel") {
                        Haptics.tap()
                        focusOut()
                        model.cancelConnection()
                    }
                    .font(.subheadline)
                    .foregroundColor(.secondary)
                }
            }
            .padding(.top, 2)
        }
    }

    private var privacyNote: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "lock.fill")
                .font(.caption2)
                .foregroundColor(.secondary)
                .padding(.top, 2)

            Text("Your Anthropic credentials never leave the Ubuntu server. Pairing QR codes contain your device token, which is stored securely in the iOS Keychain.")
                .font(.footnote)
                .foregroundColor(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 28)
    }

    private func field<Content: View>(
        title: String,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title)
                .font(.footnote)
                .foregroundColor(.secondary)

            content()
                .font(.body)
                .foregroundColor(.primary)
                .padding(.horizontal, 14)
                .frame(height: 48)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Color(.secondarySystemGroupedBackground))
                )
        }
    }

    private func prefill() {
        guard !prefilled else { return }
        prefilled = true
        serverAddress = model.savedServerAddress
        token = model.savedToken
    }

    private func connectTapped() {
        guard !isConnecting else { return }
        focusOut()
        localError = nil

        let connected = model.connect(
            serverAddress: serverAddress,
            token: token,
            deviceName: model.savedDeviceName,
            saveCredentials: true
        )
        if !connected {
            localError = model.banner ?? AppError.invalidServerAddress.errorDescription
            model.dismissBanner()
        } else {
            Haptics.tap()
        }
    }

    private func openScanner() {
        guard !isConnecting else { return }
        focusOut()
        Haptics.tap()
        showScanner = true
    }

    private func handleScannedPairing(_ rawCode: String) -> String? {
        switch PairingCode.parse(rawCode) {
        case .failure(let error):
            return error.errorDescription ?? "This pairing code is invalid."

        case .success(let pairing):
            serverAddress = pairing.serverAddress
            token = pairing.token
            localError = nil
            focusOut()

            let connected = model.connect(
                serverAddress: pairing.serverAddress,
                token: pairing.token,
                deviceName: model.savedDeviceName,
                saveCredentials: true
            )
            guard connected else {
                let message = model.banner ?? "Could not start the connection."
                model.dismissBanner()
                localError = message
                return message
            }
            return nil
        }
    }

    private func focusOut() {
        focusedField = nil
    }
}
