import Foundation

struct PairingCode: Equatable {
    let serverAddress: String
    let token: String

    static func parse(_ rawValue: String) -> Result<PairingCode, PairingCodeError> {
        let text = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let components = URLComponents(string: text),
              components.scheme?.lowercased() == "clauderemote",
              components.host?.lowercased() == "pair" else {
            return .failure(.invalidFormat)
        }

        let items = components.queryItems ?? []
        func value(_ name: String) -> String? {
            items.first(where: { $0.name == name })?.value?
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }

        guard let version = value("v"), version == "1" else {
            return .failure(.unsupportedVersion)
        }
        guard let address = value("url"),
              !address.isEmpty,
              let normalizedURL = APIService.websocketURL(from: address) else {
            return .failure(.invalidServerAddress)
        }
        guard let token = value("token"), !token.isEmpty else {
            return .failure(.missingToken)
        }
        guard token.count >= 16 else {
            return .failure(.invalidToken)
        }

        return .success(
            PairingCode(
                serverAddress: normalizedURL.absoluteString,
                token: token
            )
        )
    }
}

enum PairingCodeError: Error, Equatable, LocalizedError {
    case invalidFormat
    case unsupportedVersion
    case invalidServerAddress
    case missingToken
    case invalidToken

    var errorDescription: String? {
        switch self {
        case .invalidFormat:
            return "This is not a Claude Remote pairing code."
        case .unsupportedVersion:
            return "This pairing code uses an unsupported version."
        case .invalidServerAddress:
            return "The pairing code does not contain a valid server address."
        case .missingToken:
            return "The pairing code does not contain a device token."
        case .invalidToken:
            return "The device token in this pairing code is too short."
        }
    }
}
