import os from "node:os";
import QRCode from "qrcode";

export const PAIRING_SCHEME = "clauderemote";
export const PAIRING_VERSION = 1;

const QR_OPTIONS = {
  errorCorrectionLevel: "M" as const,
  margin: 2,
};

/**
 * Normalize an operator-supplied pairing URL. Mirrors the iOS connection
 * normalization: http/https become ws/wss, a bare host gets the server port,
 * and an empty path becomes /ws.
 */
export function normalizePairingUrl(rawValue: string, defaultPort: number): string {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new Error("PAIRING_URL must not be empty");
  }

  const hadScheme = trimmed.includes("://");
  const candidate = hadScheme ? trimmed : `ws://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error(`PAIRING_URL is not a valid URL: "${trimmed}"`);
  }

  switch (url.protocol.toLowerCase()) {
    case "ws:":
    case "http:":
      url.protocol = "ws:";
      break;
    case "wss:":
    case "https:":
      url.protocol = "wss:";
      break;
    default:
      throw new Error(
        "PAIRING_URL must use ws://, wss://, http://, or https://",
      );
  }

  if (!url.hostname) {
    throw new Error("PAIRING_URL must include a host");
  }
  if (url.username || url.password) {
    throw new Error("PAIRING_URL must not contain credentials");
  }
  if (!hadScheme && !url.port) {
    url.port = String(defaultPort);
  }
  if (url.pathname === "" || url.pathname === "/") {
    url.pathname = "/ws";
  } else if (url.pathname.endsWith("/")) {
    url.pathname = url.pathname.slice(0, -1);
  }
  url.hash = "";
  return url.toString();
}

export function isLoopbackHost(host: string): boolean {
  const value = host.trim().toLowerCase();
  return (
    value === "localhost" ||
    value === "::1" ||
    value === "[::1]" ||
    value.startsWith("127.")
  );
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return (
    address === "::1" ||
    address.startsWith("127.") ||
    address.startsWith("::ffff:127.")
  );
}

function isWildcardHost(host: string): boolean {
  const value = host.trim().toLowerCase();
  return value === "0.0.0.0" || value === "::" || value === "[::]";
}

function addressScore(address: string, interfaceName: string): number {
  const name = interfaceName.toLowerCase();
  if (/^(docker|veth|br-|virbr|vmnet|vboxnet)/.test(name)) return 90;
  if (address.startsWith("192.168.")) return 0;
  if (address.startsWith("10.")) return 10;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 20;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address)) return 30;
  if (address.startsWith("169.254.")) return 80;
  return 40;
}

/** All reachable IPv4 WebSocket URLs, ordered by likely physical-LAN relevance. */
export function listLanWebSocketUrls(port: number): string[] {
  const addresses = new Map<string, string>();
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4") continue;
      addresses.set(entry.address, name);
    }
  }

  return [...addresses.entries()]
    .sort(([addressA, nameA], [addressB, nameB]) => {
      const score =
        addressScore(addressA, nameA) - addressScore(addressB, nameB);
      return score !== 0 ? score : addressA.localeCompare(addressB, "en");
    })
    .map(([address]) => `ws://${address}:${port}/ws`);
}

/**
 * Resolve the address that should be encoded in the pairing QR. An explicit
 * PAIRING_URL wins (for TLS proxies or hostnames); otherwise prefer the address
 * that HOST is actually bound to, then the best local interface.
 */
export function resolvePairingUrl(options: {
  configuredUrl: string | null;
  host: string;
  port: number;
}): string | null {
  if (options.configuredUrl) return options.configuredUrl;

  const host = options.host.trim();
  if (host && !isWildcardHost(host)) {
    if (isLoopbackHost(host)) return null;
    const hostPart =
      host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    return `ws://${hostPart}:${options.port}/ws`;
  }

  return listLanWebSocketUrls(options.port)[0] ?? null;
}

export function buildPairingPayload(pairingUrl: string, deviceToken: string): string {
  if (!pairingUrl.trim()) {
    throw new Error("Pairing URL is empty");
  }
  if (!deviceToken.trim()) {
    throw new Error("Device token is empty");
  }
  const query = new URLSearchParams({
    v: String(PAIRING_VERSION),
    url: pairingUrl,
    token: deviceToken,
  });
  return `${PAIRING_SCHEME}://pair?${query.toString()}`;
}

export function generatePairingQrSvg(pairingCode: string): Promise<string> {
  return QRCode.toString(pairingCode, {
    ...QR_OPTIONS,
    type: "svg",
    width: 512,
  });
}

export function generateTerminalQr(pairingCode: string): Promise<string> {
  return QRCode.toString(pairingCode, {
    ...QR_OPTIONS,
    type: "terminal",
    small: true,
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

export function pairingPageHtml(pairingUrl: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Pair iPhone · Claude Remote</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    background: #f2f2f7;
    color: #1d1d1f;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  main {
    width: min(100%, 460px);
    padding: 34px 30px 28px;
    background: #ffffff;
    border-radius: 24px;
    box-shadow: 0 18px 50px rgba(0, 0, 0, 0.1);
    text-align: center;
  }
  .eyebrow {
    margin: 0 0 6px;
    color: #6e6e73;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  h1 {
    margin: 0;
    font-size: 30px;
    line-height: 1.15;
    letter-spacing: -0.02em;
  }
  .subtitle {
    margin: 10px auto 24px;
    max-width: 320px;
    color: #6e6e73;
    font-size: 15px;
    line-height: 1.45;
  }
  .qr {
    width: min(100%, 320px);
    margin: 0 auto;
    padding: 14px;
    background: #ffffff;
    border: 1px solid #e5e5ea;
    border-radius: 20px;
  }
  .qr img { display: block; width: 100%; height: auto; }
  .address {
    margin: 22px 0 0;
    color: #6e6e73;
    font-size: 13px;
  }
  code {
    display: inline-block;
    margin-top: 6px;
    padding: 7px 10px;
    border-radius: 8px;
    background: #f2f2f7;
    color: #1d1d1f;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  .warning {
    margin: 22px 0 0;
    padding-top: 18px;
    border-top: 1px solid #e5e5ea;
    color: #6e6e73;
    font-size: 12px;
    line-height: 1.5;
  }
  .warning strong { color: #1d1d1f; }
  @media (prefers-color-scheme: dark) {
    body { background: #000000; color: #f5f5f7; }
    main { background: #1c1c1e; box-shadow: 0 18px 50px rgba(0, 0, 0, 0.5); }
    .eyebrow, .subtitle, .address, .warning { color: #a1a1a6; }
    .qr { border-color: #38383a; }
    code { background: #2c2c2e; color: #f5f5f7; }
    .warning { border-top-color: #38383a; }
    .warning strong { color: #f5f5f7; }
  }
</style>
</head>
<body>
<main>
  <p class="eyebrow">Claude Remote</p>
  <h1>Pair your iPhone</h1>
  <p class="subtitle">Open Claude Remote, tap <strong>Scan</strong>, and point the camera at this code.</p>
  <div class="qr"><img src="/pair/qr.svg" alt="Claude Remote pairing QR code"></div>
  <p class="address">Server address<br><code>${escapeHtml(pairingUrl)}</code></p>
  <p class="warning"><strong>The QR code contains your device token.</strong><br>Do not share this screen or screenshots. This page is available only from the server's loopback interface. If the address is wrong, set <code>PAIRING_URL</code> in <code>server/.env</code>.</p>
</main>
</body>
</html>`;
}
