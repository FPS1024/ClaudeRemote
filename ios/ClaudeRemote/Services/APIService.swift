import Foundation

enum APIService {
    static let defaultPort = 8787
    static let historyLimit = 400

    /// Accepts "192.168.1.10:8787", "ws://host/ws" or "https://host/ws".
    /// Bare LAN addresses get the default server port automatically.
    static func websocketURL(from rawValue: String) -> URL? {
        var text = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }

        let hadScheme = text.contains("://")
        if !hadScheme {
            text = "ws://\(text)"
        }

        guard var components = URLComponents(string: text),
              let host = components.host,
              !host.isEmpty,
              let scheme = components.scheme?.lowercased() else {
            return nil
        }

        let websocketScheme: String
        switch scheme {
        case "ws", "wss":
            websocketScheme = scheme
        case "http":
            websocketScheme = "ws"
        case "https":
            websocketScheme = "wss"
        default:
            return nil
        }
        components.scheme = websocketScheme

        if !hadScheme && components.port == nil {
            components.port = defaultPort
        }

        if components.path.isEmpty || components.path == "/" {
            components.path = "/ws"
        } else if components.path.hasSuffix("/") {
            components.path.removeLast()
        }

        return components.url
    }

    static func displayAddress(from rawValue: String) -> String {
        guard let url = websocketURL(from: rawValue),
              let host = url.host else {
            return rawValue
        }
        if let port = url.port {
            return "\(host):\(port)"
        }
        return host
    }

    static func maskedToken(_ token: String) -> String {
        guard token.count > 8 else {
            return token.isEmpty ? "No token" : "••••••••"
        }
        let prefix = token.prefix(4)
        let suffix = token.suffix(4)
        return "\(prefix)••••\(suffix)"
    }

    static func relativeTime(from date: Date) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .short
        return formatter.localizedString(for: date, relativeTo: Date())
    }

    static func shortClock(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm"
        return formatter.string(from: date)
    }

    static func currency(_ value: Double) -> String {
        if value <= 0 { return "$0.00" }
        if value < 0.01 { return "<$0.01" }
        return String(format: "$%.2f", value)
    }

    static func duration(_ milliseconds: Double) -> String {
        let seconds = max(0, milliseconds / 1000)
        if seconds < 60 {
            return String(format: "%.1fs", seconds)
        }
        let minutes = Int(seconds) / 60
        let remainder = Int(seconds) % 60
        return "\(minutes)m \(remainder)s"
    }
}
