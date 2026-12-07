import assert from "node:assert/strict";
import {
  buildPairingPayload,
  generatePairingQrSvg,
  generateTerminalQr,
  isLoopbackAddress,
  normalizePairingUrl,
  resolvePairingUrl,
} from "../dist/pairing.js";

let checks = 0;

function check(name, condition) {
  checks += 1;
  assert.ok(condition, name);
}

function equal(name, actual, expected) {
  checks += 1;
  assert.equal(actual, expected, name);
}

equal(
  "bare address normalization",
  normalizePairingUrl("192.168.1.20:8787", 8787),
  "ws://192.168.1.20:8787/ws",
);
equal(
  "bare host gets the configured port",
  normalizePairingUrl("192.168.1.20", 8787),
  "ws://192.168.1.20:8787/ws",
);
equal(
  "https is upgraded to wss",
  normalizePairingUrl("https://agent.example.lan", 8787),
  "wss://agent.example.lan/ws",
);
equal(
  "http is converted to ws",
  normalizePairingUrl("http://agent.example.lan:8787", 8787),
  "ws://agent.example.lan:8787/ws",
);
equal(
  "existing websocket path is preserved",
  normalizePairingUrl("wss://agent.example.lan/agent/", 8787),
  "wss://agent.example.lan/agent",
);
check(
  "unsupported schemes are rejected",
  (() => {
    try {
      normalizePairingUrl("ftp://agent.example.lan", 8787);
      return false;
    } catch {
      return true;
    }
  })(),
);
check(
  "URL credentials are rejected",
  (() => {
    try {
      normalizePairingUrl("wss://user:pass@agent.example.lan/ws", 8787);
      return false;
    } catch {
      return true;
    }
  })(),
);

const payload = buildPairingPayload(
  "ws://192.168.1.20:8787/ws",
  "pairing-test-token-0123456789abcdef",
);
const parsed = new URL(payload);
equal("payload scheme", parsed.protocol, "clauderemote:");
equal("payload host", parsed.hostname, "pair");
equal("payload version", parsed.searchParams.get("v"), "1");
equal("payload URL", parsed.searchParams.get("url"), "ws://192.168.1.20:8787/ws");
equal(
  "payload token",
  parsed.searchParams.get("token"),
  "pairing-test-token-0123456789abcdef",
);

equal(
  "configured pairing URL wins",
  resolvePairingUrl({
    configuredUrl: "wss://agent.example.lan/ws",
    host: "0.0.0.0",
    port: 8787,
  }),
  "wss://agent.example.lan/ws",
);
equal(
  "loopback host cannot produce a phone URL",
  resolvePairingUrl({ configuredUrl: null, host: "127.0.0.1", port: 8787 }),
  null,
);
equal(
  "bound LAN host is used",
  resolvePairingUrl({ configuredUrl: null, host: "192.168.1.20", port: 8787 }),
  "ws://192.168.1.20:8787/ws",
);

check("IPv4 loopback is accepted", isLoopbackAddress("127.0.0.1"));
check("IPv6 loopback is accepted", isLoopbackAddress("::1"));
check("mapped IPv4 loopback is accepted", isLoopbackAddress("::ffff:127.0.0.1"));
check("LAN clients are rejected", !isLoopbackAddress("192.168.1.20"));
check("missing socket addresses are rejected", !isLoopbackAddress(undefined));

const svg = await generatePairingQrSvg(payload);
check("SVG QR is generated", svg.includes("<svg") && svg.includes("</svg>"));
const terminal = await generateTerminalQr(payload);
check("terminal QR is generated", terminal.length > 200 && terminal.includes("\u001b"));

console.log(`Pairing tests passed (${checks} checks).`);
