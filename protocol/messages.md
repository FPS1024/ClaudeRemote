# Claude Remote Protocol — Version 1

This document is the contract between the iOS client and the Ubuntu agent server.
The implementations live in `ios/ClaudeRemote/Models/ProtocolMessages.swift` and
`server/src/network/protocol.ts`.

## Transport

- WebSocket endpoint: `/ws` on the configured server port (default `8787`).
- Development URL: `ws://<ubuntu-lan-ip>:8787/ws`.
- Frames are UTF-8 JSON objects with a `type` discriminator.
- Maximum WebSocket payload accepted by the server: **2 MiB**.
- Prompt/content text: **100,000 characters** maximum.
- Timestamps are Unix epoch milliseconds.
- The server accepts connections only from private/loopback addresses when
  `LAN_ONLY=true` (default).
- The first frame on every connection must be `auth`, within **5 seconds**.
  Failure closes the socket with code `4001` or `4003`.

Close codes:

| Code | Meaning |
|---|---|
| 4001 | Authentication timeout |
| 4002 | Invalid message during the unauthenticated phase |
| 4003 | Missing/invalid device token |
| 4004 | Non-local client rejected |
| 4005 | Unsupported protocol version |
| 1001 | Server shutting down |

## Authentication

Client:

```json
{
  "type": "auth",
  "token": "<DEVICE_TOKEN>",
  "deviceName": "iPhone",
  "protocolVersion": 1
}
```

Server:

```json
{
  "type": "auth.success",
  "protocolVersion": 1,
  "server": "ClaudeRemote",
  "version": "0.1.0",
  "model": "claude-opus-4-8",
  "agentConfigured": true
}
```

`agentConfigured` is false when the server has no `ANTHROPIC_API_KEY`. The phone can
connect, but agent turns fail with a clear error until the server is configured.

After `auth.success`, the server immediately sends unsolicited `project.list` and
`session.list` frames. A reconnecting client should treat those as its initial
bootstrap.

Authentication errors are sent as an `error` frame before the close:

```json
{ "type": "error", "code": "unauthorized", "message": "Invalid device token" }
```

## Client → Server Messages

| Type | Fields | Purpose |
|---|---|---|
| `auth` | `token`, `deviceName?`, `protocolVersion?` | Authenticate |
| `ping` | — | Application-level keepalive (server replies `pong`) |
| `project.list` | — | List allowed project directories |
| `session.list` | — | List stored sessions |
| `session.create` | `projectId`, `title?`, `requestId?` | Create a session |
| `session.history` | `sessionId`, `limit?` | Fetch a replayable transcript |
| `agent.start` | `sessionId`, `prompt`, `requestId?` | Submit the first/new prompt |
| `agent.message` | `sessionId`, `content`, `requestId?` | Submit a follow-up prompt |
| `agent.stop` | `sessionId` | Interrupt the current turn |
| `approval.response` | `id`, `decision`, `reason?` | Decide a pending approval |

`decision` is `"allow"` or `"deny"`.

`agent.start` and `agent.message` have identical execution semantics on the server;
the distinction is only semantic for clients.

## Server → Client Messages

### Lists and sessions

| Type | Key fields |
|---|---|
| `project.list` | `projects[]` |
| `session.list` | `sessions[]` |
| `session.created` | `session`, `requestId?` |
| `session.updated` | `session` |
| `session.history` | `sessionId`, `session`, `events[]` |
| `error` | `code`, `message`, `requestId?`, `sessionId?` |
| `pong` | `at` |

Project:

```json
{ "id": "my-app", "name": "my-app", "isGit": true, "modifiedAt": 1765000000000 }
```

`id` is a single path segment under `PROJECT_ROOT`. Absolute paths never cross the
wire.

Session:

```json
{
  "id": "6eef...",
  "projectId": "my-app",
  "projectName": "my-app",
  "title": "Fix the auth middleware",
  "status": "awaiting_approval",
  "createdAt": 1765000000000,
  "updatedAt": 1765000000500,
  "lastError": null
}
```

Statuses: `idle`, `starting`, `running`, `awaiting_approval`, `interrupting`,
`interrupted`, `error`.

The session title is auto-derived from the first prompt unless a title was supplied
at creation. A `session.updated` frame is sent when that happens.

### Agent execution

| Type | Direction | Purpose |
|---|---|---|
| `agent.user` | server → client | Canonical echo of a submitted user prompt |
| `agent.output` | server → client | Streaming assistant text (delta or final) |
| `agent.tool` | server → client | A tool call started |
| `agent.tool_result` | server → client | Tool output/failure |
| `agent.tool_progress` | server → client | Elapsed-time heartbeat for a running tool |
| `agent.status` | server → client | Live session status detail |
| `agent.result` | server → client | One agent turn completed |
| `agent.notice` | server → client | Informational/warning/error notice |
| `approval.request` | server → client | Tool needs a phone decision |
| `approval.response` | server → client | Approval was decided/timed out/cancelled |

User echo:

```json
{
  "type": "agent.user",
  "sessionId": "s1",
  "messageId": "u1",
  "text": "Run the tests",
  "createdAt": 1765000000000,
  "requestId": "client-request-id"
}
```

Assistant text:

```json
{
  "type": "agent.output",
  "sessionId": "s1",
  "messageId": "msg_abc",
  "text": "I'll run the test suite.",
  "delta": true
}
```

Rendering rules:

1. For `delta: true`, append `text` to the assistant item identified by `messageId`.
2. For `delta: false`, replace that item's text with the full `text`. This is the
   authoritative final value.
3. A `delta: false` output without a prior delta is a complete message (common on
   history replay and fallback execution paths).
4. Store only final outputs in history. Deltas are live-only.

Tool call:

```json
{
  "type": "agent.tool",
  "sessionId": "s1",
  "toolUseId": "toolu_123",
  "name": "Bash",
  "summary": "npm test",
  "input": { "command": "npm test", "description": "Run tests" },
  "at": 1765000000000
}
```

Tool result:

```json
{
  "type": "agent.tool_result",
  "sessionId": "s1",
  "toolUseId": "toolu_123",
  "name": "Bash",
  "output": "2 passing",
  "isError": false,
  "truncated": false
}
```

Tool output and inputs are size-bounded server-side. `truncated` indicates that the
output preview was cut; the agent itself still received the complete tool result.

Turn completion:

```json
{
  "type": "agent.result",
  "sessionId": "s1",
  "subtype": "success",
  "text": "All tests pass.",
  "durationMs": 9123,
  "durationApiMs": 7000,
  "numTurns": 3,
  "totalCostUsd": 0.041,
  "isError": false,
  "interrupted": false,
  "errors": [],
  "permissionDenials": 0
}
```

`totalCostUsd` is cumulative for the underlying streaming query, not per-turn.
`interrupted: true` marks a user-requested stop; the SDK reports this as an
`error_during_execution` subtype, but the server intentionally normalizes it to a
non-error result for the UI. A turn-level error still leaves the session resumable.

Status detail:

```json
{ "type": "agent.status", "sessionId": "s1", "status": "running", "detail": "Compacting context…" }
```

### Approvals

Request:

```json
{
  "type": "approval.request",
  "id": "approval_01",
  "sessionId": "s1",
  "toolUseId": "toolu_123",
  "tool": "Bash",
  "summary": "npm install",
  "title": "Claude wants to run npm install",
  "description": "Install dependencies",
  "decisionReason": "Tool requires approval",
  "input": { "command": "npm install" },
  "requestedAt": 1765000000000,
  "expiresAt": 1765000120000
}
```

Decision:

```json
{
  "type": "approval.response",
  "id": "approval_01",
  "sessionId": "s1",
  "decision": "allow",
  "automatic": false,
  "decidedAt": 1765000005000
}
```

Security invariants enforced by the server:

- Approval is bound to a unique server-generated `id`, the session, the SDK
  `toolUseId`, and the exact original tool input. There is no global allow flag.
- The phone cannot submit replacement tool input. An "allow" reuses the server-held
  original input and applies only to this one call.
- An unanswered request is denied after `APPROVAL_TIMEOUT_MS` (default 120s).
- If no device is connected when a tool asks for permission, it is denied
  immediately. If the last device disconnects while requests are pending, they are
  denied automatically.
- If the agent turn is interrupted/aborted, pending approvals are denied.
- The server re-sends still-pending `approval.request` frames after a reconnecting
  client fetches `session.history`. Clients must deduplicate by `id`.
- Responses that name an unknown, expired or already-settled approval are rejected
  with `error.code = "approval_not_pending"`.

Note: `canUseTool` only runs for permission prompts the Agent SDK chooses to
surface. Tools auto-approved by the SDK's defaults or by project/user permission
rules do not produce `approval.request`. See the README's security section.

### History and reconnect

Request:

```json
{ "type": "session.history", "sessionId": "s1", "limit": 400 }
```

Response:

```json
{
  "type": "session.history",
  "sessionId": "s1",
  "session": { "...": "current session summary" },
  "events": [
    { "type": "agent.user", "...": "..." },
    { "type": "agent.output", "...": "..." },
    { "type": "agent.tool", "...": "..." }
  ]
}
```

History is a list of replayable server frames, oldest first, limited to
`MAX_HISTORY_EVENTS` (default 400). Durable events are:

- `agent.user`
- final `agent.output`
- `agent.tool`
- `agent.tool_result`
- `agent.result`
- `approval.request`
- `approval.response`

Live-only frames (streaming deltas, status, tool progress, notices) are not stored.
After a reconnect:

1. Authenticate again.
2. Request `session.list` / `project.list` as needed.
3. Request `session.history` for the open session and replace the local replay.
4. Accept re-sent pending approvals and show a fresh approval prompt.
5. Resume normal live event handling.

Session IDs are server-owned. The underlying Claude Code session ID is persisted
server-side and is not exposed to the phone.

## Errors

Generic shape:

```json
{
  "type": "error",
  "code": "agent_not_configured",
  "message": "ANTHROPIC_API_KEY is not configured on the server…",
  "requestId": "optional-client-request-id",
  "sessionId": "optional-session-id"
}
```

Request-scoped errors echo the client's `requestId` so the UI can fail the matching
operation. Common codes:

| Code | Meaning |
|---|---|
| `invalid_message` | Malformed/unsupported frame |
| `unauthorized` | Authentication failed |
| `auth_timeout` | No auth within 5s |
| `unsupported_protocol` | Protocol version mismatch |
| `project_error` | Project root cannot be read |
| `session_create_failed` | Invalid project or database failure |
| `session_not_found` | Unknown session |
| `agent_not_configured` | Missing `ANTHROPIC_API_KEY` |
| `agent_error` | Generic agent/runtime failure |
| `approval_not_pending` | Stale/already-decided approval |
| `internal_error` | Unexpected server failure |

## Versioning

`protocolVersion` is currently `1`. Any incompatible field/shape change must bump
the version; both sides reject an explicitly mismatched version at authentication.
Additive optional fields may be introduced without a version bump.
