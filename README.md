# Claude Remote

A local-first remote console for supervising Claude Code agents running on Ubuntu from an iPhone.

Claude Remote is not an SSH client. It provides session management, real-time streaming output, tool-call inspection, per-call permission approvals, interrupts, reconnect handling, and persisted transcripts.

- **iPhone:** iOS 15.6+, native SwiftUI, adaptive light/dark system design
- **Ubuntu:** Node.js 22+, TypeScript, WebSocket, SQLite
- **Agent runtime:** Claude Agent SDK with the bundled Claude Code CLI
- **Transport:** JSON WebSocket protocol over the local network
- **Secrets:** Anthropic credentials stay on the server; the iPhone only receives a separate pairing token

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
- API-key authentication by default, with opt-in gateway/bearer overrides isolated to the Claude Code subprocess
- Server-generated pairing QR codes with camera scanning and automatic connection on iPhone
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
|  Claude Code subprocess + Anthropic API or gateway           |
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
│   │   ├── index.ts           HTTP health/pairing endpoints and WebSocket router
│   │   ├── config.ts          Environment, LAN policy, subprocess isolation
│   │   ├── pairing.ts         Pairing URLs, QR payloads, and loopback page
│   │   ├── network/           WebSocket transport, auth, protocol
│   │   ├── agent/             Agent runner, session service, event mapping
│   │   ├── approvals/         Approval queue and pending requests
│   │   ├── projects/          PROJECT_ROOT allowlist
│   │   └── database/          SQLite persistence
│   ├── scripts/               Configuration, pairing, approval, and WebSocket tests
│   ├── .env.example
│   └── package.json
├── ios/
│   ├── project.yml            XcodeGen project definition
│   ├── ClaudeRemote.xcodeproj
│   ├── ClaudeRemote/          SwiftUI app sources and QR pairing scanner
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
- An Anthropic API key, or a bearer token for a trusted gateway endpoint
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

Authentication modes:

- **Official Anthropic API (recommended):** set `ANTHROPIC_API_KEY`. This is the only credential passed to the agent by default.
- **Gateway or bearer auth (advanced):** set `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, and `ALLOW_PROVIDER_OVERRIDES=true`. When both credential forms are configured, the API key takes precedence and the auth token is not passed.

Important distinctions:

- The Anthropic credential authenticates the server to its model provider and is never sent to iOS.
- `DEVICE_TOKEN` authenticates the iPhone to this server and is typed into the app.
- These are different secrets. Changing `DEVICE_TOKEN` invalidates existing pairings.
- `DEVICE_TOKEN` and other server-only values are stripped from the Claude Code subprocess environment.

Model precedence is `CLAUDE_MODEL` → `ANTHROPIC_MODEL` → the built-in fallback (`claude-opus-4-8`). Set `CLAUDE_MODEL=default` to disable the SDK model option and let the bundled Claude Code CLI choose; the CLI may still honor `ANTHROPIC_MODEL`.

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

### 4. Generate a pairing QR code

The server can encode its chosen WebSocket address and `DEVICE_TOKEN` into a versioned QR code:

```bash
cd server
npm run pair:qr
```

The command prints the address and a terminal QR code. You can also open the loopback-only pairing page:

```text
http://127.0.0.1:8787/pair
```

The page and its `/pair/qr.svg` image accept requests only from the server's loopback interface. To view the page from another machine without exposing the server, use an SSH tunnel:

```bash
ssh -L 8787:127.0.0.1:8787 <user>@<ubuntu-server>
```

Then open `http://127.0.0.1:8787/pair` locally.

The QR contains the device token. Treat it like a password: do not share screenshots, and change `DEVICE_TOKEN` if it is exposed. By default the QR uses the best LAN IPv4 address and `PORT`. Set `PAIRING_URL` in `.env` when using a hostname, a TLS reverse proxy (`wss://.../ws`), or a specific interface.

Do not reverse proxy `/pair` or `/pair/qr.svg`; they are intentionally loopback-only.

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

Pairing methods:

- **Scan:** tap **Scan** at the top-right of the Connect screen, allow camera access, and point the camera at the server's pairing QR code. The app validates the code, fills both fields, stores the token in the Keychain, and connects automatically.
- **Manual:** enter the server address and device token, then tap **Connect**.

Pairing fields:

- **Server Address:** for example `ws://192.168.1.10:8787/ws`. A bare `IP:port` also works; the app adds `ws://` and `/ws` when possible.
- **Device Token:** the `DEVICE_TOKEN` value from the server's `.env`.

The device token is stored in the iOS Keychain. The server address is stored in UserDefaults. Anthropic credentials are never stored on the phone. If camera access was denied, enable it in the iOS Settings app and reopen the scanner.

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
| `PAIRING_URL` | empty | Optional ws/wss URL embedded in the pairing QR; auto-detected LAN address when empty |
| `DEVICE_TOKEN` | required | iPhone pairing token; never exposed to the agent |
| `ANTHROPIC_API_KEY` | empty | Anthropic API key; enables agent execution and wins over auth-token mode |
| `ANTHROPIC_BASE_URL` | empty | Custom API base URL; requires `ALLOW_PROVIDER_OVERRIDES=true` |
| `ANTHROPIC_AUTH_TOKEN` | empty | Bearer token for a gateway; requires `ALLOW_PROVIDER_OVERRIDES=true` |
| `PROJECT_ROOT` | `~/Projects` | Root containing allowed project directories |
| `DATABASE_PATH` | `./data/claude-remote.db` | SQLite database path |
| `CLAUDE_MODEL` | empty | Primary model; empty falls back to `ANTHROPIC_MODEL`, then `claude-opus-4-8`; `default` disables the SDK model option |
| `ANTHROPIC_MODEL` | empty | Fallback model when `CLAUDE_MODEL` is empty; passed to the CLI when `CLAUDE_MODEL=default` |
| `ANTHROPIC_DEFAULT_OPUS_MODEL` | empty | Optional Claude Code alias, passed through when non-empty |
| `ANTHROPIC_DEFAULT_SONNET_MODEL` | empty | Optional Claude Code alias, passed through when non-empty |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL` | empty | Optional Claude Code alias, passed through when non-empty |
| `CLAUDE_CODE_SUBAGENT_MODEL` | empty | Optional subagent model, passed through when non-empty |
| `CLAUDE_CODE_EFFORT_LEVEL` | empty | Optional Claude Code effort level, passed through when non-empty |
| `CLAUDE_CODE_AUTO_COMPACT_WINDOW` | empty | Optional auto-compact window, passed through when non-empty |
| `CLAUDE_SETTING_SOURCES` | `project` | `none`, `project`, or `user,project` |
| `CLAUDE_CONFIG_DIR` | `./data/claude-config` | Dedicated Claude Code config and transcript directory |
| `APPROVAL_TIMEOUT_MS` | `120000` | Unanswered approvals become denials after this timeout |
| `LAN_ONLY` | `true` | Reject non-private WebSocket client addresses |
| `MAX_HISTORY_EVENTS` | `400` | Recent transcript events returned when opening a session |
| `ALLOW_PROVIDER_OVERRIDES` | `false` | Allow `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` and preserve host Bedrock/Vertex/Foundry switches |

Credential resolution: `ANTHROPIC_API_KEY` if present; otherwise `ANTHROPIC_AUTH_TOKEN` when provider overrides are allowed. A custom `ANTHROPIC_BASE_URL` is ignored unless overrides are allowed.

Model resolution: `CLAUDE_MODEL` → `ANTHROPIC_MODEL` → `claude-opus-4-8` for the SDK option. `CLAUDE_MODEL=default` disables that option and lets the CLI choose; `ANTHROPIC_MODEL` may still apply there. An explicit `CLAUDE_MODEL` removes `ANTHROPIC_MODEL` from the subprocess environment. Empty optional model variables are also removed so the bundled CLI keeps its defaults.

---

## Agent isolation and settings

By default, Claude Remote deliberately isolates remote agents from the operator's personal Claude Code environment:

- `CLAUDE_CONFIG_DIR=./data/claude-config` is a dedicated directory for the server's Claude Code configuration and transcripts.
- `CLAUDE_SETTING_SOURCES=project` loads only the selected project's `.claude/` settings and `CLAUDE.md`.
- The subprocess environment strips inherited Anthropic credentials, `CLAUDE_CODE_OAUTH_TOKEN`, `DEVICE_TOKEN`, and server-only configuration. It re-adds only the configured provider credential.
- By default, that credential is `ANTHROPIC_API_KEY` from the server's `.env`. Custom `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` settings require `ALLOW_PROVIDER_OVERRIDES=true`.
- Each remote session has its own Claude Code process and conversation history.

Model selection is resolved in this order: `CLAUDE_MODEL`, then `ANTHROPIC_MODEL`, then the built-in fallback. Optional `ANTHROPIC_DEFAULT_*_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_EFFORT_LEVEL`, and `CLAUDE_CODE_AUTO_COMPACT_WINDOW` values are passed through only when non-empty.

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
- Gateway overrides are opt-in. Enabling `ALLOW_PROVIDER_OVERRIDES` trusts the configured endpoint with prompts and tool output.
- The pairing token and server-only configuration values are never passed to agent tools.
- Pairing QR codes contain the device token. The generator page and SVG endpoint are loopback-only; do not expose or reverse proxy them.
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
- Configuration precedence for API-key/gateway auth, model resolution, optional model pass-through, and subprocess secret sanitization
- Pairing URL normalization, versioned payloads, SVG/terminal QR generation, and loopback pairing endpoints
- Approval binding, allow/deny, unknown ids, timeout denial, no-device denial, abort handling
- WebSocket health, authentication failure, project allowlist, `../` traversal rejection, session creation, history, and missing-key behavior

Individual checks:

```bash
npm run test:config
npm run test:pairing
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
- To use a gateway token instead, set `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`, set `ALLOW_PROVIDER_OVERRIDES=true`, and check the server log for the provider-override warning.
- Claude Remote uses server-side API credentials, not a claude.ai consumer login.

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
- Pairing QR codes contain the long-lived device token; rotate `DEVICE_TOKEN` to revoke all paired phones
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
