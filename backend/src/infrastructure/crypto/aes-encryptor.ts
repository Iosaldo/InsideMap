import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../../config/config.service";
import type { Encryptor } from "../../ports";

/**
 * AES-256-GCM for credentials at rest.
 *
 * GCM rather than CBC because the credential has to be *authenticated*, not just
 * hidden: without a tag, an attacker with write access to the row can flip bits
 * in the ciphertext and the application decrypts the result into a value nobody
 * chose. With one, tampering fails loudly at `decrypt`.
 *
 * The nonce is random per encryption and stored alongside the ciphertext.
 * Reusing a nonce under one key is the single catastrophic mistake available in
 * GCM — it leaks the keystream and, worse, the authentication subkey — so it is
 * generated here, never derived from anything about the plaintext, and never
 * cached.
 */

/** GCM's standard nonce length. Not 16: a 12-byte IV is used verbatim, longer ones are hashed. */
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

/** Distinguishes this format from whatever replaces it, so old rows stay readable. */
const VERSION = "v1";

@Injectable()
export class AesEncryptor implements Encryptor {
  private readonly logger = new Logger(AesEncryptor.name);
  private readonly key: Buffer;

  constructor(config: AppConfigService) {
    this.key = this.resolveKey(config);
  }

  encrypt(plaintext: string): string {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce);

    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();

    // Version first so a reader can dispatch on format before trying to parse
    // anything after it.
    return [VERSION, nonce.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(
      ".",
    );
  }

  decrypt(ciphertext: string): string {
    const parts = ciphertext.split(".");
    if (parts.length !== 4 || parts[0] !== VERSION) {
      throw new Error("Encrypted value is not in a recognised format");
    }

    const nonce = Buffer.from(parts[1]!, "base64");
    const tag = Buffer.from(parts[2]!, "base64");
    const payload = Buffer.from(parts[3]!, "base64");

    // Node's base64 decoder is lenient, so a truncated field decodes to a short
    // buffer instead of failing. Checking the lengths turns that into an error
    // here rather than an obscure one inside the cipher.
    if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) {
      throw new Error("Encrypted value has a malformed nonce or tag");
    }

    const decipher = createDecipheriv("aes-256-gcm", this.key, nonce);
    decipher.setAuthTag(tag);

    // `final()` is what verifies the tag, so this throws on a tampered or
    // wrong-key value. Deliberately not caught: a credential that will not open
    // is a fault to surface, and returning null here would let a caller quietly
    // carry on with no credential at all.
    return Buffer.concat([decipher.update(payload), decipher.final()]).toString("utf8");
  }

  /**
   * Outside production a missing key becomes an ephemeral one, matching how
   * `TokenService` treats `JWT_SECRET`: local development works with no setup,
   * and the consequence — values do not survive a restart — is stated rather
   * than hidden. In production `configuration.ts` has already refused to boot.
   */
  private resolveKey(config: AppConfigService): Buffer {
    const configured = config.get("ENCRYPTION_KEY");

    if (configured) {
      const key = Buffer.from(configured, "base64");
      if (key.length !== KEY_BYTES) {
        throw new Error("ENCRYPTION_KEY must decode to exactly 32 bytes");
      }
      return key;
    }

    if (config.isProduction) {
      throw new Error("ENCRYPTION_KEY is required in production");
    }

    this.logger.warn(
      "ENCRYPTION_KEY is not set — using an ephemeral key; stored credentials will not survive a restart.",
    );
    return randomBytes(KEY_BYTES);
  }
}

/**
 * Whether two encrypted values came from the same plaintext.
 *
 * Cannot be answered by comparing ciphertexts — a fresh nonce makes every
 * encryption of the same value different, which is the point. Exported because
 * the alternative, decrypting both at the call site and using `===`, compares
 * secrets in variable time.
 */
export function plaintextEquals(encryptor: Encryptor, ciphertext: string, candidate: string): boolean {
  let decrypted: Buffer;
  try {
    decrypted = Buffer.from(encryptor.decrypt(ciphertext), "utf8");
  } catch {
    return false;
  }

  const expected = Buffer.from(candidate, "utf8");
  // `timingSafeEqual` throws on a length mismatch, which would itself leak the
  // length through the exception path.
  if (decrypted.length !== expected.length) return false;
  return timingSafeEqual(decrypted, expected);
}
