import { randomBytes, timingSafeEqual } from "node:crypto";

import { Injectable, type OnModuleDestroy } from "@nestjs/common";

import { ScryptPool } from "./scrypt.pool";

/**
 * Password hashing.
 *
 * scrypt from the Node standard library, deliberately: it is memory-hard, it is
 * available without adding a native dependency to a container that would then
 * need a compiler, and the parameters below put a single verification at roughly
 * 100ms on commodity hardware — expensive enough to make offline guessing of a
 * human-chosen password impractical.
 *
 * Derivation runs on a dedicated worker-thread pool (`scryptSync` per worker),
 * not on the process libuv pool, so a burst of logins does not stall `fs` or
 * DNS. `PASSWORD_SCRYPT_WORKERS` sizes that pool (default: min(4, CPUs)).
 *
 * This is the opposite of the reasoning behind `ApiKeyService`, which hashes
 * with plain SHA-256. The difference is entropy, not inconsistency: an API key
 * carries 160 random bits and cannot be guessed, whereas a password carries
 * whatever its owner thought of, and that gap is what a slow KDF pays for.
 *
 * The encoded form carries its own parameters — `scrypt$N$r$p$salt$digest` — so
 * raising the cost later re-hashes on next login instead of invalidating every
 * stored password at once.
 */

const ALGORITHM = "scrypt";
const COST = 2 ** 15;
const BLOCK_SIZE = 8;
const PARALLELISM = 1;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
/** scrypt needs roughly 128 * N * r bytes; the default 32MB cap is below that. */
const MAX_MEMORY = 128 * COST * BLOCK_SIZE * 2;

export const MIN_PASSWORD_LENGTH = 12;

@Injectable()
export class PasswordService implements OnModuleDestroy {
  private readonly pool = new ScryptPool();

  async onModuleDestroy(): Promise<void> {
    await this.pool.close();
  }

  async hash(plaintext: string): Promise<string> {
    const salt = randomBytes(SALT_BYTES);
    const digest = await this.derive(plaintext, salt, COST, BLOCK_SIZE, PARALLELISM);

    return [
      ALGORITHM,
      COST,
      BLOCK_SIZE,
      PARALLELISM,
      salt.toString("base64url"),
      digest.toString("base64url"),
    ].join("$");
  }

  /**
   * Verifies a candidate against an encoded hash.
   *
   * Returns false rather than throwing on a malformed stored value: a corrupt
   * row must fail closed as "wrong password", not as a 500 that tells the caller
   * their guess hit an account whose record is broken.
   */
  async verify(plaintext: string, encoded: string): Promise<boolean> {
    const parts = encoded.split("$");
    if (parts.length !== 6) return false;

    const [algorithm, costRaw, blockRaw, parallelRaw, saltRaw, digestRaw] = parts as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    if (algorithm !== ALGORITHM) return false;

    const cost = Number(costRaw);
    const blockSize = Number(blockRaw);
    const parallelism = Number(parallelRaw);
    if (!Number.isSafeInteger(cost) || !Number.isSafeInteger(blockSize) || !Number.isSafeInteger(parallelism)) {
      return false;
    }
    // A stored value is trusted input, but a corrupted one must not be able to
    // turn verification into a memory-exhaustion primitive.
    if (cost > COST * 4 || blockSize > 32 || parallelism > 8) return false;

    let expected: Buffer;
    let candidate: Buffer;
    try {
      expected = Buffer.from(digestRaw, "base64url");
      candidate = await this.derive(plaintext, Buffer.from(saltRaw, "base64url"), cost, blockSize, parallelism, expected.length);
    } catch {
      return false;
    }

    if (expected.length === 0 || expected.length !== candidate.length) return false;
    return timingSafeEqual(expected, candidate);
  }

  /** True when a stored hash was produced with weaker parameters than current. */
  needsRehash(encoded: string): boolean {
    const [algorithm, cost, blockSize, parallelism] = encoded.split("$");
    return (
      algorithm !== ALGORITHM ||
      Number(cost) < COST ||
      Number(blockSize) < BLOCK_SIZE ||
      Number(parallelism) < PARALLELISM
    );
  }

  private async derive(
    plaintext: string,
    salt: Buffer,
    cost: number,
    blockSize: number,
    parallelism: number,
    length: number = KEY_BYTES,
  ): Promise<Buffer> {
    // Normalised so that the same password typed on two devices with different
    // unicode composition still verifies.
    const normalised = plaintext.normalize("NFKC");

    return this.pool.derive({
      password: normalised,
      salt,
      keylen: length,
      N: cost,
      r: blockSize,
      p: parallelism,
      maxmem: MAX_MEMORY,
    });
  }
}
