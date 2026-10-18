import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

import { AppError } from "../../common/errors/app-error";

/**
 * Outbound URL checks that refuse to let this process become an HTTP client
 * against itself.
 *
 * Hostname-string matching is not enough: `169.254.169.254` via a public name,
 * IPv6 loopback, and a DNS record that flips after the check all look like
 * ordinary HTTPS. Resolve A/AAAA, then allow only addresses that cannot be
 * this machine, a neighbour, or a cloud metadata endpoint.
 *
 * `lookup` is injectable so deny-tests do not depend on the network.
 */

export type DnsLookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.google.com",
  "metadata.aws.internal",
]);

export async function assertPublicHttpsUrl(
  raw: string,
  lookup: DnsLookup = (hostname, options) => dnsLookup(hostname, options),
): Promise<void> {
  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    throw AppError.validation("That is not a valid URL", "Use an absolute https:// URL.");
  }

  if (url.protocol !== "https:") {
    throw AppError.validation(
      "Delivery destinations must use HTTPS",
      "A signal summary in plaintext over the network is a leak, so http:// is refused.",
    );
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "0:0:0:0:0:0:0:1"
  ) {
    throw blockedDestination();
  }

  if (isIP(host)) {
    if (isBlockedAddress(host)) throw blockedDestination();
    return;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw blockedDestination();
  }

  if (records.length === 0 || records.some((record) => isBlockedAddress(record.address))) {
    throw blockedDestination();
  }
}

/** The host alone — the path of an incoming-webhook URL is the credential. */
export function hostnameOf(raw: string): string {
  try {
    return new URL(raw).hostname;
  } catch {
    return "webhook";
  }
}

function blockedDestination(): AppError {
  return AppError.validation(
    "That destination is not reachable from InsideMap",
    "Internal and loopback addresses are refused: the platform would be delivering to itself.",
  );
}

export function isBlockedAddress(address: string): boolean {
  const ipv4 = asIpv4(address);
  if (ipv4 !== null) return isBlockedIpv4(ipv4);

  const ipv6 = parseIpv6(address);
  if (ipv6 === null) return true;

  if (isIpv4Mapped(ipv6)) return isBlockedIpv4(ipv6[6]! * 65536 + ipv6[7]!);

  if (isUnspecified(ipv6) || isLoopback(ipv6)) return true;
  // Unique local (fc00::/7) and link-local (fe80::/10).
  if ((ipv6[0]! & 0xfe00) === 0xfc00) return true;
  if ((ipv6[0]! & 0xffc0) === 0xfe80) return true;
  // AWS IMDS: fd00:ec2::254
  if (
    ipv6[0] === 0xfd00 &&
    ipv6[1] === 0x0ec2 &&
    ipv6[2] === 0 &&
    ipv6[3] === 0 &&
    ipv6[4] === 0 &&
    ipv6[5] === 0 &&
    ipv6[6] === 0 &&
    ipv6[7] === 0x0254
  ) {
    return true;
  }

  return false;
}

function asIpv4(address: string): number | null {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  const dotted = mapped ? mapped[1]! : /^\d{1,3}(?:\.\d{1,3}){3}$/.test(address) ? address : null;
  if (!dotted) return null;

  const parts = dotted.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }

  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function isBlockedIpv4(ip: number): boolean {
  const b0 = ip >>> 24;
  const b1 = (ip >>> 16) & 0xff;

  if (b0 === 0 || b0 === 10 || b0 === 127) return true;
  if (b0 === 169 && b1 === 254) return true;
  if (b0 === 172 && b1 >= 16 && b1 <= 31) return true;
  if (b0 === 192 && b1 === 168) return true;
  if (b0 === 100 && b1 >= 64 && b1 <= 127) return true;
  if (ip === 0xffffffff) return true;

  return false;
}

function parseIpv6(address: string): number[] | null {
  const trimmed = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (!trimmed.includes(":")) return null;

  const halves = trimmed.split("::");
  if (halves.length > 2) return null;

  const parseGroup = (group: string): number[] =>
    group.length === 0 ? [] : group.split(":").map((part) => Number.parseInt(part, 16));

  let head = parseGroup(halves[0]!);
  let tail = halves.length === 2 ? parseGroup(halves[1]!) : [];
  if (head.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  if (tail.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;

  // Dotted IPv4 in the last group of a mapped address: ::ffff:127.0.0.1
  const last = (halves.length === 2 ? tail : head).at(-1);
  if (last === undefined && trimmed.includes(".")) return null;

  const dottedTail = trimmed.match(/:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dottedTail) {
    const ipv4 = asIpv4(dottedTail[1]!);
    if (ipv4 === null) return null;
    const hi = ipv4 >>> 16;
    const lo = ipv4 & 0xffff;
    if (halves.length === 2) {
      tail = tail.slice(0, -1).concat([hi, lo]);
    } else {
      head = head.slice(0, -1).concat([hi, lo]);
    }
  }

  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  if (halves.length === 1 && missing !== 0) return null;

  return head.concat(Array.from({ length: missing }, () => 0), tail);
}

function isIpv4Mapped(groups: number[]): boolean {
  return (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  );
}

function isUnspecified(groups: number[]): boolean {
  return groups.every((group) => group === 0);
}

function isLoopback(groups: number[]): boolean {
  return (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 1
  );
}
