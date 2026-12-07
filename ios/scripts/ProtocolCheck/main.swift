import Foundation

func expect(_ condition: @autoclosure () -> Bool, _ message: String) {
    if !condition() {
        print("FAIL: \(message)")
        exit(1)
    }
}

let decoder = JSONDecoder()

let authJSON = """
{"type":"auth.success","protocolVersion":1,"server":"ClaudeRemote","version":"0.1.0","model":"claude-opus-4-8","agentConfigured":true}
"""
let auth = try decoder.decode(ServerMessage.self, from: Data(authJSON.utf8))
expect(auth.type == "auth.success", "auth type")
expect(auth.agentConfigured == true, "agentConfigured")
expect(auth.model == "claude-opus-4-8", "model")

let sessionJSON = """
{"type":"session.created","requestId":"r1","session":{"id":"s1","projectId":"demo","projectName":"demo","title":"Explain code","status":"idle","createdAt":1765000000000,"updatedAt":1765000000000,"lastError":null}}
"""
let created = try decoder.decode(ServerMessage.self, from: Data(sessionJSON.utf8))
expect(created.requestId == "r1", "request id")
expect(created.session?.statusValue == .idle, "session status")
expect(created.session?.title == "Explain code", "session title")

let historyJSON = """
{"type":"session.history","sessionId":"s1","session":{"id":"s1","projectId":"demo","projectName":"demo","title":"Explain code","status":"awaiting_approval","createdAt":1765000000000,"updatedAt":1765000000000,"lastError":null},"events":[
 {"type":"agent.user","sessionId":"s1","messageId":"u1","text":"Run tests","createdAt":1765000000000},
 {"type":"agent.output","sessionId":"s1","messageId":"m1","text":"I'll run them.","delta":false,"final":true},
 {"type":"agent.tool","sessionId":"s1","toolUseId":"tu1","name":"Bash","summary":"npm test","input":{"command":"npm test"},"at":1765000000000},
 {"type":"approval.request","id":"a1","sessionId":"s1","toolUseId":"tu1","tool":"Bash","summary":"npm test","title":"Claude wants to run npm test","input":{"command":"npm test"},"requestedAt":1765000000000,"expiresAt":1765000120000},
 {"type":"agent.tool_result","sessionId":"s1","toolUseId":"tu1","name":"Bash","output":"2 passing","isError":false,"truncated":false},
 {"type":"agent.result","sessionId":"s1","subtype":"success","text":"Tests pass.","durationMs":1234,"durationApiMs":900,"numTurns":2,"totalCostUsd":0.012,"isError":false,"interrupted":false,"errors":[],"permissionDenials":0}
]}
"""
let history = try decoder.decode(ServerMessage.self, from: Data(historyJSON.utf8))
expect(history.events?.count == 6, "history event count")
expect(history.session?.statusValue == .awaitingApproval, "awaiting approval status")

if let request = history.events?.first(where: { $0.type == "approval.request" }) {
    expect(request.input?["command"]?.stringValue == "npm test", "approval input decode")
    expect(request.id == "a1", "approval id")
    expect(request.expiresAt != nil, "approval expiry")
} else {
    expect(false, "approval request present")
}

if let result = history.events?.first(where: { $0.type == "agent.result" }) {
    expect(result.totalCostUsd == 0.012, "cost decode")
    expect(result.isError == false, "result error decode")
    expect(result.numTurns == 2, "turns")
} else {
    expect(false, "result present")
}

let errorJSON = """
{"type":"error","code":"approval_not_pending","message":"Approval is no longer pending"}
"""
let errorMessage = try decoder.decode(ServerMessage.self, from: Data(errorJSON.utf8))
expect(errorMessage.code == "approval_not_pending", "error decode")

// URL normalization
expect(APIService.websocketURL(from: "192.168.1.10:8787")?.absoluteString == "ws://192.168.1.10:8787/ws", "bare host normalization")
expect(APIService.websocketURL(from: "192.168.1.10")?.absoluteString == "ws://192.168.1.10:8787/ws", "default port")
expect(APIService.websocketURL(from: "ws://mybox:8787")?.absoluteString == "ws://mybox:8787/ws", "ws path")
expect(APIService.websocketURL(from: "https://agent.example.com")?.absoluteString == "wss://agent.example.com/ws", "https upgrade")
expect(APIService.websocketURL(from: "http://127.0.0.1:8787/ws")?.absoluteString == "ws://127.0.0.1:8787/ws", "loopback")
expect(APIService.websocketURL(from: "ftp://example.com") == nil, "reject bad scheme")

// Pairing QR payload
let pairingPayload = "clauderemote://pair?v=1&url=ws%3A%2F%2F192.168.1.20%3A8787%2Fws&token=0123456789abcdef0123456789abcdef"
switch PairingCode.parse(pairingPayload) {
case .success(let pairing):
    expect(pairing.serverAddress == "ws://192.168.1.20:8787/ws", "pairing server")
    expect(pairing.token == "0123456789abcdef0123456789abcdef", "pairing token")
case .failure:
    expect(false, "pairing code parse")
}

if case .failure(let error) = PairingCode.parse("https://example.com") {
    expect(error == .invalidFormat, "pairing rejects non-pairing URL")
} else {
    expect(false, "pairing rejects non-pairing URL")
}

if case .failure(let error) = PairingCode.parse(
    "clauderemote://pair?v=2&url=ws%3A%2F%2F192.168.1.20%3A8787%2Fws&token=0123456789abcdef0123456789abcdef"
) {
    expect(error == .unsupportedVersion, "pairing rejects unsupported version")
} else {
    expect(false, "pairing rejects unsupported version")
}

if case .failure(let error) = PairingCode.parse(
    "clauderemote://pair?v=1&url=ws%3A%2F%2F192.168.1.20%3A8787%2Fws&token=short"
) {
    expect(error == .invalidToken, "pairing rejects short token")
} else {
    expect(false, "pairing rejects short token")
}

// Client encoding
let authCommand = try ClientCommand.auth(token: "abc", deviceName: "iPhone").encoded()
let authObject = try JSONSerialization.jsonObject(with: authCommand) as? [String: Any]
expect(authObject?["type"] as? String == "auth", "auth command type")
expect(authObject?["token"] as? String == "abc", "auth token")
expect(authObject?["protocolVersion"] as? Int == 1, "protocol version")

let startCommand = try ClientCommand.startAgent(sessionId: "s1", prompt: "hello", requestId: "r2").encoded()
let startObject = try JSONSerialization.jsonObject(with: startCommand) as? [String: Any]
expect(startObject?["prompt"] as? String == "hello", "start prompt")
expect(startObject?["sessionId"] as? String == "s1", "start session")

let approvalCommand = try ClientCommand.approvalResponse(id: "a1", decision: .allow, reason: nil).encoded()
let approvalObject = try JSONSerialization.jsonObject(with: approvalCommand) as? [String: Any]
expect(approvalObject?["decision"] as? String == "allow", "approval decision")
expect(approvalObject?["reason"] == nil, "nil reason omitted")

print("Swift protocol checks passed")
