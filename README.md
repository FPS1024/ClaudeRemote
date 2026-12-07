# Claude Remote

A local-first remote console for supervising Claude Code agents running on Ubuntu from an iPhone.

Claude Remote is not an SSH client. It provides session management, real-time streaming output, tool-call inspection, per-call permission approvals, interrupts, reconnect handling, and persisted transcripts.

- **iPhone:** iOS 15.6+, native SwiftUI, adaptive light/dark system design
- **Ubuntu:** Node.js 22+, TypeScript, WebSocket, SQLite
- **Agent runtime:** Claude Agent SDK with the bundled Claude Code CLI
- **Transport:** JSON WebSocket protocol over the local network
- **Secrets:** the Anthropic API key stays on the server; the iPhone only receives a separate pairing token

> The built-in WebSocket server is plaintext in V1. Use it only on a trusted LAN. Put a TLS reverse proxy in front of it and connect with `wss://` before exposing it to any untrusted network.

---

## Features

- Long-lived, multi-turn Agent SDK sessions with one Claude Code subprocess per remote session
- Live assistant text, tool calls, tool results, progress, and turn summaries
- Remote tool approvals bound to the session, tool-use id, and original tool input
- Automatic denial on approval timeout, device disconnect, or session interruption
- Interrupt and resume support, including recovery after a server restart
- SQLite-backed session metadata and replayable transcripts
- Project allowlist restricted to direct children of `PROJECT_ROOT`
- Device authentication with timing-safe token comparison and a private-network boundary
- Native SwiftUI interface with system navigation, grouped lists and forms, SF typography, native sheets, and automatic light/dark appearance

---

## Architecture

```text
+--------------------------- iPhone ----------------------------+
|  Claude Remote (SwiftUI)                                     |
|  Connect -> Sessions -> Chat -> Approval Sheet               |
|  URLSessionWebSocketTask - Keychain device token             |
+-----------------------------+--------------------------------+
                              | ws://<server>:8787/ws
                              | JSON protocol v1
+-----------------------------v--------------------------------+
|                     Ubuntu Agent Server                      |
|  WebSocket transport / auth / message router                 |
|  Project allowlist   SQLite sessions and transcripts         |
|  Approval queue      Agent manager                           |
|       |                                                      |
|       +-- AgentRunner (one SDK query per active session)     |
|       +-- canUseTool -> phone -> allow / deny / timeout-deny |
+-----------------------------+--------------------------------+
                              | Claude Agent SDK
+-----------------------------v--------------------------------+
|  Claude Code subprocess + Anthropic API                      |
|  cwd = authorized project directory                          |
+--------------------------------------------------------------+
```

Each remote session starts its own Claude Code process. It has its own conversation context and does not share the current desktop Claude Code conversation.

---

## Repository layout

```text
ClaudeRemote/
├── server/                    Node.js + TypeScript agent server
│   ├── src/
│   │   ├── index.ts           HTTP health endpoint and WebSocket router
│   │   ├── config.ts          Environment, LAN policy, subprocess isolation
│   │   ├── network/           WebSocket transport, auth, protocol
│   │   ├── agent/             Agent runner, session service, event mapping
│   │   ├── approvals/         Approval queue and pending requests
│   │   ├── projects/          PROJECT_ROOT allowlist
│   │   └── database/          SQLite persistence
│   ├── scripts/               Approval and WebSocket smoke tests
│   ├── .env.example
│   └── package.json
├── ios/
│   ├── project.yml            XcodeGen project definition
│   ├── ClaudeRemote.xcodeproj
│   ├── ClaudeRemote/          SwiftUI app sources
│   └── scripts/               Protocol decoding checks
├── protocol/
│   └── messages.md            WebSocket protocol v1
└── README.md
```

---

## Requirements

### Server

- Ubuntu with Node.js 22 LTS and npm 10+
- Git
- An Anthropic API key with API access
- A persistent directory containing the projects the agent may work in

The Agent SDK package includes the matching Claude Code executable as an optional platform dependency. Install normally; do not use `npm ci --omit=optional` unless a compatible Claude Code CLI is installed separately.

### iPhone app

- macOS with Xcode 15+
- [XcodeGen](https://github.com/yonaskolb/XcodeGen)
- iPhone on iOS 15.6 or later
- The iPhone and the server on the same trusted LAN for V1

---

## Server setup

### 1. Install dependencies

```bash
cd server
npm ci
```

### 2. Configure the server

```bash
cp .env.example .env
chmod 600 .env
```

Edit `.env` and set at least:

```dotenv
ANTHROPIC_API_KEY=sk-ant-...
DEVICE_TOKEN=<output of: openssl rand -hex 32>
PROJECT_ROOT=/home/<your-user>/Projects
```

The full `.env.example` documents every supported option.

Important distinctions:

- `ANTHROPIC_API_KEY` authenticates the server to Anthropic and is never sent to iOS.
- `DEVICE_TOKEN` authenticates the iPhone to this server and is typed into the app.
- These are different secrets. Changing `DEVICE_TOKEN` invalidates existing pairings.

### 3. Build and run

```bash
npm run build
npm start
```

For development with automatic restarts:

```bash
npm run dev
```

Health check:

```bash
curl http://127.0.0.1:8787/health
```

Find the LAN address to use on the iPhone:

```bash
hostname -I
```

The server prints the available `ws://<ip>:8787/ws` addresses at startup.

---

## iPhone setup

Generate and open the Xcode project:

```bash
cd ios
xcodegen generate
open ClaudeRemote.xcodeproj
```

In Xcode:

1. Select the `ClaudeRemote` target.
2. Choose your development team under Signing & Capabilities.
3. Select a connected iPhone and run the app.
4. Allow Local Network access when iOS prompts.

The deployment target is iOS 15.6. The app is iPhone-only and portrait-only.

Pairing fields:

- **Server Address:** for example `ws://192.168.1.10:8787/ws`. A bare `IP:port` also works; the app adds `ws://` and `/ws` when possible.
- **Device Token:** the `DEVICE_TOKEN` value from the server's `.env`.

The device token is stored in the iOS Keychain. The server address is stored in UserDefaults. The Anthropic API key is never stored on the phone.

To read the server's pairing token:

```bash
cd ~/Projects/ClaudeRemote/server
grep '^DEVICE_TOKEN=' .env
```

Use the token from the server you are actually connecting to. A token generated on another machine will not match.

### Building an IPA

A normal installable IPA requires your own Apple signing identity and provisioning profile. Select a development team in Xcode and use **Product > Archive**. The repository does not ship a signing identity or a prebuilt IPA.

An unsigned IPA can be packaged from a device build for workflows that install their own signature, but it cannot be installed on a stock iPhone by itself.

---

## Configuration reference

| Variable | Default | Description |
|---|---|---|
| `HOST` | `0.0.0.0` | HTTP/WebSocket listen address |
| `PORT` | `8787` | Server port |
| `DEVICE_TOKEN` | required | iPhone pairing token |
| `ANTHROPIC_API_KEY` | empty | Required for agent execution |
| `PROJECT_ROOT` | `~/Projects` | Root containing allowed project directories |
| `DATABASE_PATH` | `./data/claude-remote.db` | SQLite database path |
| `CLAUDE_MODEL` | `claude-opus-4-8` | Model passed to the Agent SDK; `default` uses the CLI default |
| `CLAUDE_SETTING_SOURCES` | `project` | `none`, `project`, or `user,project` |
| `CLAUDE_CONFIG_DIR` | `./data/claude-config` | Dedicated Claude Code config and transcript directory |
| `APPROVAL_TIMEOUT_MS` | `120000` | Unanswered approvals become denials after this timeout |
| `LAN_ONLY` | `true` | Reject non-private WebSocket client addresses |
| `MAX_HISTORY_EVENTS` | `400` | Recent transcript events returned when opening a session |
| `ALLOW_PROVIDER_OVERRIDES` | `false` | Preserve host `ANTHROPIC_BASE_URL` / Bedrock / Vertex / Foundry settings |

---

## Agent isolation and settings

By default, Claude Remote deliberately isolates remote agents from the operator's personal Claude Code environment:

- `CLAUDE_CONFIG_DIR=./data/claude-config` is a dedicated directory for the server's Claude Code configuration and transcripts.
- `CLAUDE_SETTING_SOURCES=project` loads only the selected project's `.claude/` settings and `CLAUDE.md`.
- The subprocess environment removes `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, and alternate provider overrides.
- The server uses `ANTHROPIC_API_KEY` from its own `.env`.
- Each remote session has its own Claude Code process and conversation history.

As a result, personal `~/.claude` settings, plugins, MCP servers, and login credentials are not visible to the remote agent unless you explicitly configure them.

To load user-level settings, set `CLAUDE_SETTING_SOURCES=user,project` and make the required user settings available in the configured `CLAUDE_CONFIG_DIR` (or intentionally point it at `~/.claude`). Pointing the service at your personal `~/.claude` directory mixes credentials and transcripts with the remote service and is not recommended.

Project-level permission rules and hooks may auto-approve operations before `canUseTool` runs. Review `.claude` configuration in every project before exposing it to the remote agent.

---

## Approvals and security

Every tool permission prompt is bound to:

- a server-generated approval id
- the remote session
- the SDK tool-use id
- the exact original tool input

The iPhone can allow or deny the call, but cannot replace the tool input. There is no global "approved" flag.

Safety behavior:

- Unanswered approvals are denied after `APPROVAL_TIMEOUT_MS`.
- If no device is connected when a tool requests permission, the request is denied immediately.
- If the last device disconnects while approvals are pending, they are denied.
- Interrupting a turn denies pending approvals for that session.
- Approval decisions apply to one tool call only.

`canUseTool` only handles permission requests that the Agent SDK surfaces. Tools automatically approved by SDK defaults or project/user permission rules do not produce a remote approval.

Other security boundaries:

- `PROJECT_ROOT` exposes only direct child directories. Absolute phone-supplied paths and shell commands are not accepted.
- The WebSocket connection uses a timing-safe device-token comparison.
- `LAN_ONLY=true` rejects non-private socket addresses. This is not a substitute for a firewall.
- V1 uses `ws://`; the token and traffic are not encrypted. Use a TLS reverse proxy and `wss://` for any nontrivial deployment.
- Run the server as a dedicated, least-privilege user. The agent can execute commands approved by the operator.

---

## Testing

Server tests do not require an Anthropic API key:

```bash
cd server
npm test
```

Coverage includes:

- TypeScript build
- Approval binding, allow/deny, unknown ids, timeout denial, no-device denial, abort handling
- WebSocket health, authentication failure, project allowlist, `../` traversal rejection, session creation, history, and missing-key behavior

Individual checks:

```bash
npm run test:approvals
npm run smoke
```

iOS protocol decoding checks (no simulator required):

```bash
./ios/scripts/protocol-check.sh
```

A device build without signing:

```bash
cd ios
xcodebuild \
  -project ClaudeRemote.xcodeproj \
  -scheme ClaudeRemote \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -configuration Release \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
  build
```

---

## Production service

Example systemd unit:

```ini
# /etc/systemd/system/claude-remote.service
[Unit]
Description=Claude Remote Agent Server
After=network-online.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/home/ubuntu/Projects/ClaudeRemote/server
Environment=HOME=/home/ubuntu
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=/usr/bin/node dist/index.js
Restart=on-failure
RestartSec=3
UMask=0077

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now claude-remote
sudo journalctl -u claude-remote -f
```

Restrict the port to your LAN with the host firewall. For example:

```bash
sudo ufw allow from 192.168.0.0/16 to any port 8787 proto tcp
sudo ufw enable
```

### TLS

Terminate TLS in a reverse proxy and forward to `127.0.0.1:8787`. Then connect the app with:

```text
wss://agent.example.lan/ws
```

Example Caddy configuration:

```caddyfile
agent.example.lan {
    reverse_proxy 127.0.0.1:8787
}
```

Do not expose port 8787 directly once the reverse proxy is in use.

---

## Troubleshooting

**The phone cannot connect**

- Confirm both devices are on the same LAN.
- Check the server firewall for port 8787.
- Verify `curl http://<server-ip>:8787/health` from another machine.
- Use the server's LAN address, not `127.0.0.1`.
- Allow Local Network access for the app in iOS Settings.
- If `LAN_ONLY=true`, non-private addresses are rejected; inspect the server log.

**The server connects but agent turns fail**

- Check `/health` for `agentConfigured`.
- Set a valid `ANTHROPIC_API_KEY` in `server/.env`, then restart the server.
- Claude Remote is intended to use API-key access, not a claude.ai consumer login.

**A tool ran without a remote approval**

- The SDK or a project/user permission rule may have auto-approved it.
- `canUseTool` only receives requests that reach the interactive permission flow.

**A session cannot resume**

- Keep the `CLAUDE_CONFIG_DIR` directory across restarts.
- Resume requires the project directory to still exist at the same path.
- After a restart, active sessions are marked `interrupted`; sending a new message attempts to resume.

---

## Limitations

- One shared device token; no multi-device pairing or revocation UI
- Plaintext WebSocket in V1; TLS requires a reverse proxy
- No APNs or background notifications
- Foreground real-time supervision only; iOS can suspend the socket in the background
- One Claude Code subprocess per active session; plan memory and API usage accordingly
- Approval applies once per tool call; no persistent "always allow" from the phone
- No built-in file browser or editor; code is reviewed through assistant output, code blocks, and tool details
- A single server host; no multi-host scheduling in V1

The full message contract is documented in [`protocol/messages.md`](protocol/messages.md).

---

## Maintainer

Claude Remote is maintained solely by [@FPS1024](https://github.com/FPS1024).
