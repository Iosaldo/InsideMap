import { hash, verify, Algorithm } from "@node-rs/argon2";

/**
 * Password hashing.
 *
 * Argon2id, deliberately — and deliberately *not* the SHA-256 used for API keys.
 * The distinction is the whole point: a 160-bit random API key is infeasible to
 * guess, so a memory-hard KDF on every ingestion request would be a self-inflicted
 * denial of service. A password is low-entropy and chosen by a human, so the
 * expense is the defence.
 */

/**
 * Parameters.
 *
 * 19 MiB and three passes is the OWASP-recommended second configuration for
 * Argon2id. Memory cost is what makes GPU cracking expensive; iterations alone
 * are cheap to parallelise, which is why the memory figure leads.
 */
const OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 3,
  parallelism: 1,
} as const;

/**
 * A verification target for accounts that do not exist.
 *
 * Returning early on an unknown email makes login timing a user-enumeration
 * oracle: the "no such user" path returns in microseconds and the real one takes
 * as long as Argon2 does. Verifying against this constant costs the same as a
 * genuine failure.
 */
export const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=3,p=1$c29tZXNhbHR2YWx1ZQ$RdescudvJCsgt3ub+b+dWRWJTmaaJObG";

export async function hashPassword(plaintext: string): Promise<string> {
  return hash(plaintext, OPTIONS);
}

/**
 * Verifies a password, returning false rather than throwing on a malformed hash.
 *
 * A corrupt stored hash is an operational problem, not an authentication
 * success, and it must not be able to become one through an unhandled rejection
 * somewhere up the stack.
 */
export async function verifyPassword(storedHash: string, plaintext: string): Promise<boolean> {
  try {
    return await verify(storedHash, plaintext);
  } catch {
    return false;
  }
}

/**
 * The rule for what may be chosen.
 *
 * Length is the only requirement that reliably buys entropy. Composition rules —
 * one upper, one digit, one symbol — measurably push people towards `Password1!`
 * and are not imposed here.
 */
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;

export function passwordComplaint(plaintext: string): string | null {
  if (plaintext.length < MIN_PASSWORD_LENGTH) {
    return `Passwords must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (plaintext.length > MAX_PASSWORD_LENGTH) {
    // Bounded because Argon2's cost is a function of input the caller controls.
    return `Passwords must be at most ${MAX_PASSWORD_LENGTH} characters.`;
  }
  return null;
}
