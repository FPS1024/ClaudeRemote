#!/bin/bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$HERE/../ClaudeRemote"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

swiftc -o "$TMP/protocol-check" \
  "$APP/Models/JSONValue.swift" \
  "$APP/Models/RemoteModels.swift" \
  "$APP/Models/ProtocolMessages.swift" \
  "$APP/Models/ChatModels.swift" \
  "$APP/Models/PairingCode.swift" \
  "$APP/Services/APIService.swift" \
  "$HERE/ProtocolCheck/main.swift"

"$TMP/protocol-check"
