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
  user: {
    id: string;
    email: string;
    name: string;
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
      organizationId: membership.organizationId,
      actorUserId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      action: "auth.login",
      resourceType: "session",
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
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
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
