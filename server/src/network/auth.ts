import net from "node:net";
import { timingSafeEqual } from "node:crypto";

/** Constant-time token comparison that is safe for differently-sized inputs. */
export function verifyToken(value: unknown, expected: string): boolean {
  if (typeof value !== "string") return false;
  const provided = Buffer.from(value);
  const required = Buffer.from(expected);
  if (provided.length !== required.length) return false;
  return timingSafeEqual(provided, required);
}

function parseIPv4(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => Number(part));
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return null;
  }
  return octets;
}

function isPrivateIPv4(address: string): boolean {
  const octets = parseIPv4(address);
  if (!octets) return false;
  const [a = 0, b = 0] = octets;

  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    // RFC 6598 shared address space, commonly used by Tailscale.
    (a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * Returns true only for loopback, RFC1918, link-local, CGNAT and IPv6
 * unique-local addresses. Used as a best-effort LAN boundary in addition to
 * the device token. `LAN_ONLY=false` disables this check.
 */
export function isPrivateOrLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;

  let normalized = address.trim().toLowerCase();
  const zoneIndex = normalized.indexOf("%");
  if (zoneIndex >= 0) normalized = normalized.slice(0, zoneIndex);

  if (normalized.startsWith("::ffff:")) {
    return isPrivateIPv4(normalized.slice("::ffff:".length));
  }

  if (net.isIPv4(normalized)) return isPrivateIPv4(normalized);

  if (net.isIPv6(normalized)) {
    if (normalized === "::1" || normalized === "::") return true;
    const firstGroup = normalized.split(":")[0] ?? "";
    const firstByte = Number.parseInt(firstGroup.slice(0, 2), 16);
    if (Number.isInteger(firstByte)) {
      // fc00::/7 unique-local, fe80::/10 link-local
      if ((firstByte & 0xfe) === 0xfc) return true;
      if (firstByte === 0xfe && (firstGroup.startsWith("fe8") || firstGroup.startsWith("fe9") || firstGroup.startsWith("fea") || firstGroup.startsWith("feb"))) {
        return true;
      }
    }
  }

  return false;
}
