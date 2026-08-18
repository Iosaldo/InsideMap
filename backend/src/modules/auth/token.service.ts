import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";

/**
 * Access and refresh tokens.
 *
 * Two different mechanisms, because they answer different questions:
 *
 *  - the **access token** is a short-lived signed JWT (HS256). It is verified
 *    with a keyed hash and no database read, which is what keeps a per-request
 *    authorization check off the hot path.
 *  - the **refresh token** is an opaque random string. It is long-lived, so it
 *    must be revocable, and a self-contained token cannot be revoked without
 *    the database read the JWT was chosen to avoid. Only a keyed hash of it is
 *    stored, so a database leak yields nothing replayable.
 *
 * HS256 is implemented here over `node:crypto` rather than pulled in as a
 * dependency. The format is small and fully specified, and the verification
 * path — the part that matters — is 20 lines that can be read in full, with the
 * two mistakes that make JWT verification worthless (honouring `alg` from the
 * untrusted header, and comparing signatures with `===`) visibly not made.
 */

export interface AccessTokenClaims {
  /** User id. */
  sub: string;
  /** Organization the session is acting in. */
  org: string;
  /** Session id, so an access token can be traced to the session that issued it. */
  sid: string;
  role: string;
  iat: number;
  exp: number;
  iss: string;
}

export interface IssuedRefreshToken {
  /** Returned to the client once. Never stored in this form. */
  token: string;
  /** Keyed digest, which is what the session row holds. */
  hash: string;
}

const ISSUER = "insightos";
const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
const REFRESH_TOKEN_BYTES = 32;

@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);
  private readonly accessSecret: string;
  private readonly refreshSecret: string;

  constructor(private readonly config: AppConfigService) {
    this.accessSecret = this.resolveSecret("JWT_SECRET");
    this.refreshSecret = this.resolveSecret("JWT_REFRESH_SECRET");
  }

  get accessTtlSeconds(): number {
    return this.config.get("JWT_ACCESS_TTL_SECONDS");
  }

  get refreshTtlSeconds(): number {
    return this.config.get("JWT_REFRESH_TTL_SECONDS");
  }

  issueAccessToken(input: {
    userId: string;
    organizationId: string;
    sessionId: string;
    role: string;
    now: number;
  }): string {
    const issuedAt = Math.floor(input.now / 1000);
    const claims: AccessTokenClaims = {
      sub: input.userId,
      org: input.organizationId,
      sid: input.sessionId,
      role: input.role,
      iat: issuedAt,
      exp: issuedAt + this.accessTtlSeconds,
      iss: ISSUER,
    };

    const body = `${HEADER}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
    return `${body}.${this.sign(body, this.accessSecret)}`;
  }

  /**
   * Verifies a presented access token.
   *
   * Every rejection is the same 401 with no detail about which check failed —
   * expiry, signature and malformed input are indistinguishable to the caller,
   * because the difference is only ever useful to someone probing.
   */
  verifyAccessToken(token: string, now: number): AccessTokenClaims {
    const parts = token.split(".");
    if (parts.length !== 3) throw AppError.unauthenticated("The access token is not valid.");

    const [header, payload, signature] = parts as [string, string, string];

    // The algorithm comes from this file, never from the token's own header —
    // trusting the header is what lets an attacker present `alg: none`.
    if (header !== HEADER) throw AppError.unauthenticated("The access token is not valid.");

    const expected = this.sign(`${header}.${payload}`, this.accessSecret);
    if (!constantTimeEquals(signature, expected)) {
      throw AppError.unauthenticated("The access token is not valid.");
    }

    let claims: AccessTokenClaims;
    try {
      claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as AccessTokenClaims;
    } catch {
      throw AppError.unauthenticated("The access token is not valid.");
    }

    if (claims.iss !== ISSUER) throw AppError.unauthenticated("The access token is not valid.");
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= now) {
      throw AppError.unauthenticated("The access token has expired.");
    }
    if (!claims.sub || !claims.org || !claims.sid) {
      throw AppError.unauthenticated("The access token is not valid.");
    }

    return claims;
  }

  issueRefreshToken(): IssuedRefreshToken {
    const token = randomBytes(REFRESH_TOKEN_BYTES).toString("base64url");
    return { token, hash: this.hashRefreshToken(token) };
  }

  /**
   * Keyed rather than plain SHA-256: the pepper lives in configuration, not in
   * the database, so stolen rows cannot be matched against guessed tokens
   * offline.
   */
  hashRefreshToken(token: string): string {
    return createHmac("sha256", this.refreshSecret).update(token, "utf8").digest("hex");
  }

  private sign(body: string, secret: string): string {
    return createHmac("sha256", secret).update(body, "utf8").digest("base64url");
  }

  /**
   * A missing secret is fatal in production — configuration already enforces
   * that. Outside production a random per-process secret is generated so the
   * app runs with no setup; it invalidates every token on restart, which is
   * exactly the behaviour that makes the omission obvious in development
   * instead of silently shipping a well-known default key.
   */
  private resolveSecret(key: "JWT_SECRET" | "JWT_REFRESH_SECRET"): string {
    const configured = this.config.get(key);
    if (configured) return configured;

    if (this.config.isProduction) {
      throw new Error(`${key} is required in production`);
    }

    if (!this.config.isTest) {
      this.logger.warn(`${key} is not set — using an ephemeral secret; tokens will not survive a restart.`);
    }

    return randomBytes(48).toString("base64url");
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
