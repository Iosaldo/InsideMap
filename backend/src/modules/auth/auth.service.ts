<<<<<<< HEAD
import { Inject, Injectable } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import {
  DUMMY_PASSWORD_HASH,
  verifyPassword,
} from "../../domain/identity/password";
import { permissionsFor, type Permission, type Role } from "../../domain/identity/permissions";
import {
  hashRefreshToken,
  issueRefreshToken,
  signAccessToken,
} from "../../domain/identity/tokens";
import { AppConfigService } from "../../config/config.service";
import { resolveAccessSecret } from "./access-secret";
import {
  CLOCK,
  ID_GENERATOR,
  REFRESH_TOKEN_REPOSITORY,
  USER_REPOSITORY,
  type Clock,
  type IdGenerator,
  type MembershipRecord,
  type RefreshTokenRepository,
  type UserRecord,
  type UserRepository,
} from "../../ports";
import { AuditService } from "../audit/audit.service";

export interface SessionContext {
  ip: string | null;
  userAgent: string | null;
}

export interface Session {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
=======
import { Inject, Injectable, Logger } from "@nestjs/common";

import { PasswordService } from "./password.service";
import { permissionsForRole, scopesForRole } from "./authorization";
import { TokenService } from "./token.service";
import { AppError } from "../../common/errors/app-error";
import {
  AUDIT_LOG,
  CLOCK,
  ID_GENERATOR,
  SESSION_REPOSITORY,
  USER_REPOSITORY,
  type AuditLog,
  type Clock,
  type IdGenerator,
  type MembershipRecord,
  type SessionRepository,
  type UserRecord,
  type UserRepository,
} from "../../ports";

/**
 * Sessions for human callers.
 *
 * Refresh tokens rotate: every refresh issues a new token and revokes the one
 * presented. That makes theft detectable — a stolen token is used once, and the
 * legitimate client's next refresh presents a token that is already spent, at
 * which point every session for that user is revoked rather than guessing which
 * of the two holders is genuine.
 */

export interface RequestOrigin {
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  /** Seconds until `accessToken` expires; the client refreshes before then. */
  expiresIn: number;
  tokenType: "Bearer";
}

export interface AuthenticatedProfile {
>>>>>>> origin/main
  user: {
    id: string;
    email: string;
    name: string;
<<<<<<< HEAD
    role: Role;
    organizationId: string;
    permissions: Permission[];
  };
}

/**
 * Sessions.
 *
 * The rules this service exists to hold, all of which are easy to get subtly
 * wrong and expensive to get wrong:
 *
 * **Login does not disclose whether an account exists.** Wrong password and
 * unknown email produce the same error and take the same time — the dummy hash
 * is verified against on the miss path, so Argon2's cost is paid either way.
 *
 * **Refresh rotates.** Every use issues a new token and revokes the presented
 * one, so a stolen token is useful only until the legitimate holder refreshes.
 *
 * **A reused token revokes its whole family.** Presenting an already-rotated
 * token means two parties hold it. Which one is the attacker is unknowable, so
 * both are logged out.
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
  ) {}

  async login(
    email: string,
    password: string,
    context: SessionContext,
    organizationId?: string,
  ): Promise<Session> {
    const user = await this.users.findByEmail(email);

    // Verified even when no user was found, against a hash nothing matches, so
    // that a miss and a wrong password are indistinguishable in both content and
    // timing. Returning early here would turn login into a user-enumeration API.
    const matches = await verifyPassword(user?.passwordHash ?? DUMMY_PASSWORD_HASH, password);

    if (!user || !matches || user.disabledAt !== null) {
      /**
       * Where a failed attempt is recorded.
       *
       * Against a known account it belongs in that account's workspace log —
       * "someone is trying to get into Dana's account" is exactly what an
       * operator opens the audit log to find, and filing it under a tenant
       * nobody can read makes the record worthless.
       *
       * Against an unknown email there is no workspace to attribute it to. It
       * is kept under `unknown` rather than dropped, so a platform operator
       * reading the table directly can still see the attempt.
       */
      const attributed = user
        ? ((await this.users.membershipsOf(user.id)).find(
            (entry) => entry.status === "active",
          )?.organizationId ?? organizationId ?? "unknown")
        : (organizationId ?? "unknown");

      await this.audit.record({
        organizationId: attributed,
        actorUserId: user?.id ?? null,
        actorEmail: email.toLowerCase(),
        actorName: user?.name ?? "unknown",
        action: "auth.login",
        resourceType: "session",
        resource: email.toLowerCase(),
        status: "failure",
        context,
      });

      throw AppError.unauthenticated("Email or password is incorrect.");
    }

    const membership = await this.resolveMembership(user, organizationId);
    const session = await this.createSession(user, membership);

    await this.audit.record({
=======
    avatarTone: number;
    mfaEnabled: boolean;
  };
  organizationId: string;
  role: string;
  team: string | null;
  scopes: string[];
  permissions: string[];
}

export interface LoginResult extends SessionTokens {
  profile: AuthenticatedProfile;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SESSION_REPOSITORY) private readonly sessions: SessionRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  /**
   * Exchanges credentials for a session.
   *
   * `organizationId` is optional: a person who belongs to exactly one
   * organization does not have to name it, and one who belongs to several must,
   * because the alternative — picking the first — silently decides which
   * tenant's data they are about to look at.
   */
  async login(input: {
    email: string;
    password: string;
    organizationId?: string;
    origin: RequestOrigin;
  }): Promise<LoginResult> {
    const now = this.clock.now();
    const user = await this.users.findByEmail(input.email);

    // Verify against a decoy hash when the account does not exist, so that a
    // wrong address and a wrong password cost the same and the endpoint cannot
    // be used to enumerate who has an account here.
    const storedHash = user?.passwordHash ?? DECOY_HASH;
    const passwordMatches = await this.passwords.verify(input.password, storedHash);

    if (!user || !passwordMatches) {
      await this.recordAudit({
        // Null rather than a placeholder: a failed sign-in may not belong to
        // any tenant, and inventing one would either break the foreign key or
        // file the attempt under an organization that had nothing to do with it.
        organizationId: input.organizationId ?? null,
        actorUserId: user?.id ?? null,
        actorEmail: normaliseEmail(input.email),
        actorName: user?.name ?? "unknown",
        action: "auth.login",
        resourceType: "session",
        status: "failure",
        origin: input.origin,
        metadata: { reason: "invalid_credentials" },
        occurredAt: now,
      });
      throw AppError.unauthenticated("Email or password is incorrect.");
    }

    if (user.status !== "active") {
      await this.recordAudit({
        organizationId: input.organizationId ?? null,
        actorUserId: user.id,
        actorEmail: user.email,
        actorName: user.name,
        action: "auth.login",
        resourceType: "session",
        status: "denied",
        origin: input.origin,
        metadata: { reason: `account_${user.status}` },
        occurredAt: now,
      });
      // Deliberately the same message as a wrong password: whether an address
      // belongs to a suspended account is not the caller's business to learn.
      throw AppError.unauthenticated("Email or password is incorrect.");
    }

    const membership = await this.resolveMembership(user, input.organizationId);

    // A password that verified against outdated parameters is re-hashed while
    // we hold the plaintext — the only moment it is available to do so.
    if (this.passwords.needsRehash(user.passwordHash)) {
      const upgraded = await this.passwords.hash(input.password);
      await this.users.updatePasswordHash(user.id, upgraded).catch((error: unknown) => {
        this.logger.warn({ error }, "password rehash failed");
      });
    }

    const tokens = await this.issueSession(user, membership, input.origin, now);

    await this.recordAudit({
>>>>>>> origin/main
      organizationId: membership.organizationId,
      actorUserId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      action: "auth.login",
      resourceType: "session",
<<<<<<< HEAD
      resource: user.email,
      status: "success",
      context,
    });

    await this.users.touchLastActive(user.id, this.clock.now());
    return session;
  }

  async refresh(presented: string, context: SessionContext): Promise<Session> {
    const now = this.clock.now();
    const stored = await this.refreshTokens.findByHash(hashRefreshToken(presented));

    if (!stored) throw AppError.unauthenticated("The session could not be refreshed.");

    if (stored.revokedAt !== null) {
      /**
       * Reuse detection.
       *
       * This token was already rotated, so two parties hold it and one of them
       * stole it. There is no way to tell which, so the entire family is
       * revoked: the legitimate user is logged out, which is the right trade
       * against leaving an attacker with a live session.
       */
      await this.refreshTokens.revokeFamily(stored.familyId, now);

      const user = await this.users.findById(stored.userId);
      await this.audit.record({
        organizationId: stored.organizationId,
        actorUserId: stored.userId,
        actorEmail: user?.email ?? "unknown",
        actorName: user?.name ?? "unknown",
        action: "auth.refresh.reuse-detected",
        resourceType: "session",
        resource: stored.familyId,
        status: "denied",
        context,
        metadata: { familyId: stored.familyId },
      });

      throw AppError.unauthenticated("The session could not be refreshed.");
    }

    if (stored.expiresAt <= now) {
      throw AppError.unauthenticated("The session has expired.");
    }

    const user = await this.users.findById(stored.userId);
    if (!user || user.disabledAt !== null) {
      throw AppError.unauthenticated("The session could not be refreshed.");
    }

    const membership = await this.users.membership(user.id, stored.organizationId);
    if (!membership || membership.status !== "active") {
      // Access is re-checked on every rotation. This is what makes a suspended
      // member lose access within one refresh interval rather than whenever
      // their long-lived token happens to expire.
      throw AppError.permissionDenied("an active membership of this organization");
    }

    await this.refreshTokens.revoke(stored.id, now);
    return this.createSession(user, membership, stored.familyId);
  }

  async logout(presented: string, context: SessionContext): Promise<void> {
    const stored = await this.refreshTokens.findByHash(hashRefreshToken(presented));
    // Unknown or already-revoked tokens are accepted silently: logout is
    // idempotent, and reporting "no such session" tells a caller whether a token
    // they hold is real.
    if (!stored) return;

    await this.refreshTokens.revokeFamily(stored.familyId, this.clock.now());

    const user = await this.users.findById(stored.userId);
    await this.audit.record({
      organizationId: stored.organizationId,
      actorUserId: stored.userId,
      actorEmail: user?.email ?? "unknown",
      actorName: user?.name ?? "unknown",
      action: "auth.logout",
      resourceType: "session",
      resource: user?.email ?? stored.userId,
      status: "success",
      context,
    });
  }

  private async resolveMembership(
    user: UserRecord,
    organizationId?: string,
  ): Promise<MembershipRecord> {
    const memberships = await this.users.membershipsOf(user.id);
    const active = memberships.filter((entry) => entry.status === "active");

    if (active.length === 0) {
      throw AppError.permissionDenied("an active membership of any organization");
    }

    if (organizationId === undefined) return active[0]!;

    const requested = active.find((entry) => entry.organizationId === organizationId);
    // Reported as denied rather than not-found: the caller has authenticated, so
    // there is nothing to protect by pretending the organization is absent.
    if (!requested) throw AppError.permissionDenied("access to that organization");

    return requested;
  }

  private async createSession(
    user: UserRecord,
    membership: MembershipRecord,
    familyId?: string,
  ): Promise<Session> {
    const now = this.clock.now();
    const accessTtl = this.config.get("JWT_ACCESS_TTL_SECONDS");
    const refreshTtl = this.config.get("JWT_REFRESH_TTL_SECONDS");

    const accessToken = signAccessToken(
      {
        sub: user.id,
        organizationId: membership.organizationId,
        role: membership.role,
        email: user.email,
        name: user.name,
      },
      resolveAccessSecret(this.config),
      accessTtl,
    );

    const refresh = issueRefreshToken(familyId);

    await this.refreshTokens.create({
      id: this.ids.generate("rt"),
      userId: user.id,
      organizationId: membership.organizationId,
      tokenHash: refresh.hash,
      familyId: refresh.familyId,
      issuedAt: now,
      expiresAt: now + refreshTtl * 1000,
      revokedAt: null,
    });

    return {
      accessToken,
      refreshToken: refresh.plaintext,
      expiresInSeconds: accessTtl,
=======
      status: "success",
      origin: input.origin,
      metadata: { role: membership.role },
      occurredAt: now,
    });

    return { ...tokens, profile: this.profile(user, membership) };
  }

  /**
   * Rotates a refresh token.
   *
   * Presenting a token that was already rotated away is treated as compromise,
   * not as a retry: both copies are assumed to be in circulation, so every
   * session the user holds is revoked and they have to sign in again.
   */
  async refresh(input: { refreshToken: string; origin: RequestOrigin }): Promise<LoginResult> {
    const now = this.clock.now();
    const hash = this.tokens.hashRefreshToken(input.refreshToken);
    const session = await this.sessions.findByRefreshHash(hash);

    if (!session) throw AppError.unauthenticated("The refresh token is not valid.");

    if (session.revokedAt !== null || session.rotatedToId !== null) {
      await this.sessions.revokeAllForUser(session.userId, now);
      await this.recordAudit({
        organizationId: session.organizationId,
        actorUserId: session.userId,
        actorEmail: null,
        actorName: "unknown",
        action: "auth.refresh_reuse",
        resourceType: "session",
        resourceId: session.id,
        status: "denied",
        origin: input.origin,
        metadata: { reason: "refresh_token_reuse" },
        occurredAt: now,
      });
      throw AppError.unauthenticated("The refresh token is not valid.");
    }

    if (session.expiresAt <= now) {
      throw AppError.unauthenticated("The session has expired.");
    }

    const user = await this.users.findById(session.userId);
    if (!user || user.status !== "active") throw AppError.unauthenticated("The account is not active.");

    const membership = await this.users.findMembership(user.id, session.organizationId);
    if (!membership || membership.status !== "active") {
      await this.sessions.revoke(session.id, now);
      throw AppError.unauthenticated("The account has no access to this organization.");
    }

    const issued = await this.issueSession(user, membership, input.origin, now);
    await this.sessions.markRotated(session.id, issued.sessionId, now);

    return {
      accessToken: issued.accessToken,
      refreshToken: issued.refreshToken,
      expiresIn: issued.expiresIn,
      tokenType: "Bearer",
      profile: this.profile(user, membership),
    };
  }

  /** Ends one session. Idempotent: logging out twice is not an error. */
  async logout(sessionId: string, origin: RequestOrigin): Promise<void> {
    const now = this.clock.now();
    const session = await this.sessions.findById(sessionId);
    if (!session) return;

    await this.sessions.revoke(sessionId, now);
    await this.recordAudit({
      organizationId: session.organizationId,
      actorUserId: session.userId,
      actorEmail: null,
      actorName: "unknown",
      action: "auth.logout",
      resourceType: "session",
      resourceId: sessionId,
      status: "success",
      origin,
      occurredAt: now,
    });
  }

  async profileFor(userId: string, organizationId: string): Promise<AuthenticatedProfile> {
    const user = await this.users.findById(userId);
    const membership = await this.users.findMembership(userId, organizationId);
    if (!user || !membership) throw AppError.unauthenticated("The session is no longer active.");

    return this.profile(user, membership);
  }

  private async resolveMembership(
    user: UserRecord,
    requested: string | undefined,
  ): Promise<MembershipRecord> {
    if (requested) {
      const membership = await this.users.findMembership(user.id, requested);
      if (!membership || membership.status !== "active") {
        throw AppError.unauthenticated("Email or password is incorrect.");
      }
      return membership;
    }

    const memberships = (await this.users.listMemberships(user.id)).filter(
      (membership) => membership.status === "active",
    );

    if (memberships.length === 0) {
      throw AppError.unauthenticated("This account is not a member of any organization.");
    }
    if (memberships.length > 1) {
      throw AppError.validation(
        "Specify which organization to sign in to",
        `This account belongs to ${memberships.length} organizations; include organizationId.`,
      );
    }

    return memberships[0]!;
  }

  private async issueSession(
    user: UserRecord,
    membership: MembershipRecord,
    origin: RequestOrigin,
    now: number,
  ): Promise<SessionTokens & { sessionId: string }> {
    const sessionId = this.ids.generate("ses");
    const refresh = this.tokens.issueRefreshToken();

    await this.sessions.create({
      id: sessionId,
      userId: user.id,
      organizationId: membership.organizationId,
      refreshTokenHash: refresh.hash,
      ip: origin.ip,
      userAgent: origin.userAgent,
      createdAt: now,
      lastUsedAt: now,
      expiresAt: now + this.tokens.refreshTtlSeconds * 1000,
      revokedAt: null,
      rotatedToId: null,
    });

    const accessToken = this.tokens.issueAccessToken({
      userId: user.id,
      organizationId: membership.organizationId,
      sessionId,
      role: membership.role,
      now,
    });

    return {
      sessionId,
      accessToken,
      refreshToken: refresh.token,
      expiresIn: this.tokens.accessTtlSeconds,
      tokenType: "Bearer",
    };
  }

  private profile(user: UserRecord, membership: MembershipRecord): AuthenticatedProfile {
    return {
>>>>>>> origin/main
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
<<<<<<< HEAD
        role: membership.role,
        organizationId: membership.organizationId,
        permissions: permissionsFor(membership.role),
      },
    };
  }
}
=======
        avatarTone: user.avatarTone,
        mfaEnabled: user.mfaEnabled,
      },
      organizationId: membership.organizationId,
      role: membership.role,
      team: membership.team,
      scopes: scopesForRole(membership.role),
      permissions: permissionsForRole(membership.role),
    };
  }

  /**
   * Audit writes never fail the request they describe. A log that can take
   * authentication down with it would be a worse outcome than a missing row,
   * so failures are logged and swallowed.
   */
  private async recordAudit(input: {
    organizationId: string | null;
    actorUserId: string | null;
    actorEmail: string | null;
    actorName: string;
    action: string;
    resourceType: string;
    resourceId?: string;
    status: "success" | "failure" | "denied";
    origin: RequestOrigin;
    metadata?: Record<string, string>;
    occurredAt: number;
  }): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
        actorApiKeyId: null,
        actorEmail: input.actorEmail,
        actorName: input.actorName,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId ?? null,
        status: input.status,
        ip: input.origin.ip,
        userAgent: input.origin.userAgent,
        requestId: input.origin.requestId,
        metadata: input.metadata ?? {},
        occurredAt: input.occurredAt,
      });
    } catch (error) {
      this.logger.warn({ error }, "audit write failed");
    }
  }
}

function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * A syntactically valid scrypt hash of a value nobody knows, so verification
 * against a non-existent account does the same work as a real one.
 */
const DECOY_HASH =
  "scrypt$32768$8$1$Y2FuYXJ5c2FsdGNhbmFyeXNh$" +
  "ZGVjb3lkaWdlc3RkZWNveWRpZ2VzdGRlY295ZGlnZXN0MDA";
>>>>>>> origin/main
