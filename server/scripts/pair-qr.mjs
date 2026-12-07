#!/usr/bin/env node
/**
 * Print a terminal QR code for pairing the iPhone. The QR contains DEVICE_TOKEN,
 * so treat the terminal output as a secret.
 */
import { config } from "../dist/config.js";
import {
  buildPairingPayload,
  generateTerminalQr,
  listLanWebSocketUrls,
  resolvePairingUrl,
} from "../dist/pairing.js";

const pairingUrl = resolvePairingUrl({
  configuredUrl: config.pairingUrl,
  host: config.host,
  port: config.port,
});

if (!pairingUrl) {
  console.error(
    "No LAN address is available for pairing.\n" +
      "Set PAIRING_URL=ws://<host>:<port>/ws in server/.env and try again.",
  );
  process.exit(1);
}

const pairingCode = buildPairingPayload(pairingUrl, config.deviceToken);
const alternatives = listLanWebSocketUrls(config.port).filter(
  (url) => url !== pairingUrl,
);

console.log("Claude Remote pairing");
console.log(`Address: ${pairingUrl}`);
if (alternatives.length > 0) {
  console.log(`Other LAN addresses: ${alternatives.join(", ")}`);
}
console.log(
  "\nThe QR code contains DEVICE_TOKEN. Do not share this terminal or screenshots.\n",
);
process.stdout.write(`${await generateTerminalQr(pairingCode)}\n`);
console.log(
  "If the address is wrong, set PAIRING_URL in server/.env and run this command again.",
);
