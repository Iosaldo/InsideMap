import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";

import type { Role } from "./permissions";

/**
 * Session tokens.
 *
 * Two tokens with different jobs, and the split is the security property:
 *
 * **The access token is a short-lived bearer assertion**, verified by signature
 * alone so authorizing a request costs no database round trip. That speed is
 * bought with staleness — a role change or a revoked session is not visible until
 * it expires — which is why it lives for minutes, not days.
 *
 * **The refresh token is a long-lived opaque secret**, stored as a digest and
 * checked against the database on every use. It is the only thing that can be
 * revoked immediately, so it is the only thing allowed to live long.
 */

export interface AccessClaims {
  /** Subject: the user id. */
  sub: string;
  organizationId: string;
  role: Role;
  email: string;
  name: string;
}

export interface IssuedRefreshToken {
  /** Given to the client. Never stored. */
  plaintext: string;
  /** Stored. A leaked database must not yield usable sessions. */
  hash: string;
  /** Chains every token descended from one login, for reuse detection. */
  familyId: string;
}

const REFRESH_TOKEN_BYTES = 32;

export function signAccessToken(
  claims: AccessClaims,
  secret: string,
  ttlSeconds: number,
): string {
  return jwt.sign(claims, secret, {
    expiresIn: ttlSeconds,
    issuer: "insightos",
    audience: "insightos-console",
    algorithm: "HS256",
  });
}

/**
 * Verifies an access token.
 *
 * Returns null for anything that does not verify, rather than surfacing which
 * check failed. "Expired" versus "bad signature" is useful to an attacker
 * probing for a signing key and to nobody else.
 *
 * The algorithm is pinned. Accepting whatever the header declares is the
 * `alg: none` family of vulnerabilities, and the fix is exactly this line.
 */
export function verifyAccessToken(token: string, secret: string): AccessClaims | null {
  try {
    const payload = jwt.verify(token, secret, {
      algorithms: ["HS256"],
      issuer: "insightos",
      audience: "insightos-console",
    });

    if (typeof payload === "string") return null;

    const { sub, organizationId, role, email, name } = payload as Record<string, unknown>;
    if (
      typeof sub !== "string" ||
      typeof organizationId !== "string" ||
      typeof role !== "string" ||
      typeof email !== "string" ||
      typeof name !== "string"
    ) {
      return null;
    }

    return { sub, organizationId, role: role as Role, email, name };
  } catch {
    return null;
  }
}

export function issueRefreshToken(familyId?: string): IssuedRefreshToken {
  const plaintext = randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");

  return {
    plaintext,
    hash: hashRefreshToken(plaintext),
    familyId: familyId ?? randomBytes(16).toString("hex"),
  };
}

/**
 * SHA-256, not Argon2 — the same reasoning as API keys.
 *
 * A 256-bit random token is already infeasible to guess, so the expense of a
 * memory-hard KDF would buy nothing and would be paid on every token refresh.
 */
export function hashRefreshToken(plaintext: string): string {
  return createHash("sha256").update(plaintext, "utf8").digest("hex");
}

/** Constant-time comparison, for the paths that compare digests directly. */
export function digestsMatch(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
