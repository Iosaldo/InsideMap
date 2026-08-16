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
  user: {
    id: string;
    email: string;
    name: string;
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
      organizationId: membership.organizationId,
      actorUserId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      action: "auth.login",
      resourceType: "session",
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
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: membership.role,
        organizationId: membership.organizationId,
        permissions: permissionsFor(membership.role),
      },
    };
  }
}
