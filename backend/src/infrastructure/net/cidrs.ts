import { BlockList, isIP } from "node:net";

/**
 * CIDR / address parsing for organization IP allowlists.
 *
 * Empty allowlists mean "no restriction". An unknown or unparseable client
 * address is a refusal when a list is set — fail closed rather than let a
 * missing `req.ip` through.
 */

export interface ParsedCidr {
  address: string;
  prefix: number;
  family: 4 | 6;
}

/** IPv4-mapped IPv6 (`::ffff:127.0.0.1`) is the usual Express view of localhost. */
export function normalizeClientIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const trimmed = ip.trim();
  if (trimmed.startsWith("::ffff:")) {
    const mapped = trimmed.slice(7);
    if (isIP(mapped) === 4) return mapped;
  }
  return isIP(trimmed) === 0 ? null : trimmed;
}

export function parseCidr(entry: string): ParsedCidr | null {
  const trimmed = entry.trim();
  if (!trimmed) return null;

  const slash = trimmed.indexOf("/");
  const address = slash === -1 ? trimmed : trimmed.slice(0, slash);
  const family = isIP(address);
  if (family !== 4 && family !== 6) return null;

  const max = family === 4 ? 32 : 128;
  const prefix = slash === -1 ? max : Number(trimmed.slice(slash + 1));
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return null;

  return { address, prefix, family };
}

/** Canonical `address/prefix` forms, or null if any entry is not a CIDR. */
export function canonicalizeCidrs(entries: readonly string[]): string[] | null {
  const result: string[] = [];
  for (const entry of entries) {
    const parsed = parseCidr(entry);
    if (!parsed) return null;
    result.push(`${parsed.address}/${parsed.prefix}`);
  }
  return result;
}

/**
 * Whether `ip` is inside any of `cidrs`.
 *
 * An empty list is unrestricted. A missing client address against a non-empty
 * list is not allowed.
 */
export function ipAllowed(ip: string | null | undefined, cidrs: readonly string[]): boolean {
  if (cidrs.length === 0) return true;

  const normalized = normalizeClientIp(ip);
  if (!normalized) return false;

  const family = isIP(normalized);
  if (family !== 4 && family !== 6) return false;

  const list = new BlockList();
  for (const entry of cidrs) {
    const parsed = parseCidr(entry);
    if (!parsed) continue;
    list.addSubnet(parsed.address, parsed.prefix, parsed.family === 4 ? "ipv4" : "ipv6");
  }

  return list.check(normalized, family === 4 ? "ipv4" : "ipv6");
}
