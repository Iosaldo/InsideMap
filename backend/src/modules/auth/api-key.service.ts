import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { Injectable } from "@nestjs/common";

/**
 * API key issuing and verification.
 *
 * Keys look like `iok_<prefix>_<secret>`. The prefix is a non-secret lookup
 * handle so verification is a single indexed read rather than a scan over every
 * key hashed against the candidate.
 *
 * Keys are hashed with plain SHA-256, deliberately, and this is the one place
 * where "just use Argon2" is the wrong instinct. Argon2 exists to make guessing
 * *low-entropy* human passwords expensive. An API key here carries 160 bits of
 * cryptographic randomness, so guessing it is already infeasible and a slow KDF
 * buys nothing — while costing 50–100ms of CPU on every single ingestion
 * request, which on a hot webhook path is a self-inflicted denial of service.
 * User passwords, which are low-entropy, get Argon2 instead.
 */

const KEY_PREFIX = "iok";
const PREFIX_BYTES = 6;
const SECRET_BYTES = 20;

export interface IssuedApiKey {
  /** Shown to the user exactly once and never stored. */
  plaintext: string;
  prefix: string;
  hash: string;
}

@Injectable()
export class ApiKeyService {
  issue(): IssuedApiKey {
    const prefix = randomBytes(PREFIX_BYTES).toString("hex");
    const secret = randomBytes(SECRET_BYTES).toString("base64url");
    const plaintext = `${KEY_PREFIX}_${prefix}_${secret}`;

    return { plaintext, prefix, hash: this.hash(plaintext) };
  }

  hash(plaintext: string): string {
    return createHash("sha256").update(plaintext, "utf8").digest("hex");
  }

  /**
   * Extracts the lookup prefix from a presented key.
   *
   * Parsed by locating the first two separators rather than by splitting on
   * every `_`, because the secret is base64url and that alphabet *contains*
   * `_`. Splitting naively rejects roughly a third of the keys this service
   * issues, depending on which random bytes were drawn — an intermittent
   * authentication failure, and close to the worst possible bug to diagnose in
   * production.
   *
   * Returns null for anything not shaped like one of our keys, so a malformed
   * header never reaches the database.
   */
  parsePrefix(plaintext: string): string | null {
    const firstSeparator = plaintext.indexOf("_");
    if (firstSeparator < 0) return null;

    const secondSeparator = plaintext.indexOf("_", firstSeparator + 1);
    if (secondSeparator < 0) return null;

    const scheme = plaintext.slice(0, firstSeparator);
    const prefix = plaintext.slice(firstSeparator + 1, secondSeparator);
    const secret = plaintext.slice(secondSeparator + 1);

    if (scheme !== KEY_PREFIX) return null;
    if (prefix.length !== PREFIX_BYTES * 2) return null;
    if (secret.length === 0) return null;

    return prefix;
  }

  /** Constant-time comparison; a length mismatch alone must not leak early. */
  verify(plaintext: string, expectedHash: string): boolean {
    const candidate = Buffer.from(this.hash(plaintext), "utf8");
    const expected = Buffer.from(expectedHash, "utf8");

    if (candidate.length !== expected.length) return false;
    return timingSafeEqual(candidate, expected);
  }
}
