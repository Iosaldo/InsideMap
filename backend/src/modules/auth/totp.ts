import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * TOTP (RFC 6238) and backup codes, over `node:crypto`.
 *
 * No extra dependency: the algorithm is small, fully specified, and the two
 * mistakes that make a second factor worthless — a predictable secret, and a
 * comparison that leaks how many digits matched — are visible here as not
 * being made. Authenticators speak SHA-1, 6 digits, 30-second steps; that is
 * what we generate, so a code that works in Google Authenticator works here.
 */

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** 160 bits. The RFC's minimum, and what most authenticators expect. */
const SECRET_BYTES = 20;
const DIGITS = 6;
const PERIOD_SECONDS = 30;
/** Accept the previous and next step, so a slow typer and a skewed clock both work. */
const DEFAULT_WINDOW = 1;
/** Crockford-ish: no 0/O/1/I, so a code read over the phone is not ambiguous. */
const BACKUP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const BACKUP_CODE_COUNT = 8;
const BACKUP_CODE_CHARS = 8;

export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(SECRET_BYTES));
}

export function otpauthUrl(account: string, secret: string, issuer = "InsideMap"): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const query = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: String(DIGITS),
    period: String(PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

/** Six-digit code for the 30-second window containing `atMs`. */
export function totpCode(secret: string, atMs: number): string {
  return hotp(decodeBase32(secret), counterAt(atMs));
}

/**
 * Verifies a presented code against the current window and its neighbours.
 *
 * Every candidate in the window is compared, even after a match, so the time
 * taken does not reveal which step matched. A malformed code is rejected
 * without HMAC work that would distinguish "not 6 digits" from "wrong".
 */
export function verifyTotp(secret: string, code: string, atMs: number, window = DEFAULT_WINDOW): boolean {
  const normalised = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(normalised)) return false;

  let key: Buffer;
  try {
    key = decodeBase32(secret);
  } catch {
    return false;
  }

  const presented = Buffer.from(normalised, "utf8");
  const centre = counterAt(atMs);
  let matched = false;

  for (let delta = -window; delta <= window; delta += 1) {
    const candidate = Buffer.from(hotp(key, centre + delta), "utf8");
    if (candidate.length === presented.length && timingSafeEqual(candidate, presented)) {
      matched = true;
    }
  }

  return matched;
}

export function generateBackupCodes(count = BACKUP_CODE_COUNT): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = randomBytes(BACKUP_CODE_CHARS);
    let compact = "";
    for (const byte of bytes) {
      compact += BACKUP_ALPHABET[byte % BACKUP_ALPHABET.length];
    }
    codes.push(`${compact.slice(0, 4)}-${compact.slice(4)}`);
  }
  return codes;
}

export function normaliseBackupCode(code: string): string {
  return code.replace(/[\s-]/g, "").toUpperCase();
}

export function hashBackupCode(code: string): string {
  return createHash("sha256").update(normaliseBackupCode(code), "utf8").digest("hex");
}

function counterAt(atMs: number): number {
  return Math.floor(Math.floor(atMs / 1000) / PERIOD_SECONDS);
}

function hotp(key: Buffer, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", key).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const truncated =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(truncated % 10 ** DIGITS).padStart(DIGITS, "0");
}

function encodeBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32[(value << (5 - bits)) & 31];
  }

  return output;
}

function decodeBase32(input: string): Buffer {
  const cleaned = input.replace(/=+$/g, "").toUpperCase().replace(/\s/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const char of cleaned) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error("invalid base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}
