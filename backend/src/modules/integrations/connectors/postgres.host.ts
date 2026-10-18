import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

import { isBlockedAddress } from "../../../infrastructure/net/ssrf";
import { ConnectorError } from "./connector";

/**
 * Where a customer Postgres may be reached from this process.
 *
 * Distinct from webhook SSRF: that path refuses every private address because
 * the destination is something *we* deliver to. This path is an operator asking
 * us to pull from *their* database — which, on a self-hosted deployment, is
 * often RFC1918. Metadata and (in SaaS production) loopback stay refused.
 */

export type DnsLookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

const METADATA_HOSTS = new Set([
  "metadata.google.internal",
  "metadata.google.com",
  "metadata.aws.internal",
  "169.254.169.254",
]);

export interface PostgresHostPolicy {
  allowPrivate: boolean;
  allowLoopback: boolean;
}

export async function assertPostgresHost(
  host: string,
  policy: PostgresHostPolicy,
  lookup: DnsLookup = (hostname, options) => dnsLookup(hostname, options),
): Promise<void> {
  const trimmed = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!trimmed) {
    throw new ConnectorError("A hostname is required.");
  }

  if (
    METADATA_HOSTS.has(trimmed) ||
    trimmed.endsWith(".internal") ||
    trimmed === "metadata"
  ) {
    throw blockedHost();
  }

  if (isLoopbackName(trimmed) && !policy.allowLoopback) {
    throw blockedHost();
  }

  if (isIP(trimmed)) {
    assertAddress(trimmed, policy);
    return;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(trimmed, { all: true, verbatim: true });
  } catch {
    throw blockedHost();
  }

  if (records.length === 0) throw blockedHost();
  for (const record of records) assertAddress(record.address, policy);
}

function assertAddress(address: string, policy: PostgresHostPolicy): void {
  if (isMetadataAddress(address)) throw blockedHost();

  const blocked = isBlockedAddress(address);
  if (!blocked) return;

  if (isLoopbackAddress(address)) {
    if (!policy.allowLoopback) throw blockedHost();
    return;
  }

  if (!policy.allowPrivate) throw blockedHost();
}

function isLoopbackName(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || host === "::1";
}

function isLoopbackAddress(address: string): boolean {
  return (
    address === "127.0.0.1" ||
    address.startsWith("127.") ||
    address === "::1" ||
    address === "0:0:0:0:0:0:0:1" ||
    address.toLowerCase() === "::ffff:127.0.0.1"
  );
}

function isMetadataAddress(address: string): boolean {
  return address === "169.254.169.254" || address.toLowerCase() === "fd00:ec2::254";
}

function blockedHost(): ConnectorError {
  return new ConnectorError(
    "That host is not reachable from InsideMap. Use a hostname the worker can " +
      "reach — a public address, or a private one only on a self-hosted deployment.",
  );
}
