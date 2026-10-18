import { Inject, Injectable, Logger } from "@nestjs/common";

import { PasswordService } from "./password.service";
import { MfaService } from "./mfa.service";
import { IpAllowlistService } from "./ip-allowlist.service";
import { emailVerificationIsEnforced } from "./email-verification";
import { AccountsService, type CreatedAccount } from "../accounts/accounts.service";
import { slugify } from "../../domain/accounts/account";
import { permissionsForRole, scopesForRole } from "./authorization";
import { TokenService } from "./token.service";
import { AppError } from "../../common/errors/app-error";
import { runWithRls } from "../../infrastructure/prisma/rls-context";
import { AppConfigService } from "../../config/config.service";
import {
  AUDIT_LOG,
  CLOCK,
  EMAIL_SENDER,
  ID_GENERATOR,
  SESSION_REPOSITORY,
  SETTINGS_REPOSITORY,
  USER_REPOSITORY,
  type AuditLog,
  type Clock,
  type EmailSender,
  type IdGenerator,
  type MembershipRecord,
  type SessionRecord,
  type SessionRepository,
  type SettingsRepository,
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

export interface AuthenticatedLogin extends SessionTokens {
  status: "authenticated";
  profile: AuthenticatedProfile;
}

export interface MfaChallengeLogin {
  status: "mfa_required" | "mfa_enrollment_required";
  mfaToken: string;
  expiresIn: number;
}

export interface EmailVerificationLogin {
  status: "email_verification_required";
}

export type LoginResult = AuthenticatedLogin | MfaChallengeLogin | EmailVerificationLogin;

export interface AuthenticatedProfile {
  user: {
    id: string;
    email: string;
    name: string;
    avatarTone: number;
    mfaEnabled: boolean;
    /** Whether `emailVerifiedAt` is set. Console sessions require this; API keys do not. */
    emailVerified: boolean;
  };
  /**
   * The tenant this session acts in, named rather than only identified.
   *
   * Null only if the organization vanished between authenticating and reading
   * it. The console shows this; without it, it was falling back to a mock list
   * and displaying somebody else's company name.
   */
  organization: {
    id: string;
    name: string;
    slug: string;
    plan: string;
    region: string;
  } | null;
  organizationId: string;
  role: string;
  team: string | null;
  scopes: string[];
  permissions: string[];
}

/**
 * What signup returns.
 *
 * No session: the address has not been proven yet, and a session here would
 * skip the gate login enforces. The API key and webhook secret exist exactly
 * once and are returned here. Verification mail is sent, not returned.
 */
export interface SignupResult {
  status: "email_verification_required";
  profile: AuthenticatedProfile;
  organization: CreatedAccount["organization"];
  apiKey: CreatedAccount["apiKey"];
  webhookSecret: string;
  emailVerification: { delivered: boolean; expiresAt: number };
}

/** Where a self-service tenant is created. Operators may pass their own. */
const DEFAULT_REGION = "eu-west-1";

/**
 * How many slugs to try before giving up.
 *
 * Bounded because this runs inside a request: a company name so common that six
 * tenants already hold it deserves an error the person can act on, not an
 * unbounded loop.
 */
const SLUG_ATTEMPTS = 6;

/**
 * How long a spent refresh token may still fetch the successor.
 *
 * Two Next proxy instances with the same cookie will spend the same token
 * within milliseconds of each other. Treating that as theft signs the whole
 * company out. After this window a replay is still compromise.
 */
const REFRESH_REUSE_GRACE_MS = 20_000;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly accounts: AccountsService,
    private readonly mfa: MfaService,
    private readonly ipAllowlist: IpAllowlistService,
    private readonly config: AppConfigService,
    @Inject(EMAIL_SENDER) private readonly email: EmailSender,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(SESSION_REPOSITORY) private readonly sessions: SessionRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(SETTINGS_REPOSITORY) private readonly settings: SettingsRepository,
  ) {}

  /**
   * Registration: an organization, its owner, and no session.
   *
   * Delegates the writing to `AccountsService` rather than reimplementing it, so
   * the two ways a tenant can come into existence — a person signing up and an
   * operator provisioning — cannot drift into producing different states. The
   * session waits for the address to be proven; login is what issues it.
   */
  async signup(input: {
    organizationName: string;
    owner: { name: string; email: string; password: string };
    origin: RequestOrigin;
  }): Promise<SignupResult> {
    const now = this.clock.now();

    const account = await this.createWithFreeSlug(input.organizationName, input.owner);

    const user = await this.users.findById(account.owner.userId);
    const membership = await this.users.findMembership(
      account.owner.userId,
      account.organization.id,
    );

    if (!user || !membership) {
      // The account write reported success, so this cannot happen without the
      // store having lied. Failing loudly beats returning a session for a tenant
      // that may not be whole.
      throw new Error("Account was created without a resolvable owner");
    }

    await this.recordAudit({
      organizationId: account.organization.id,
      actorUserId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      action: "auth.signup",
      resourceType: "organization",
      resourceId: account.organization.id,
      status: "success",
      origin: input.origin,
      metadata: { slug: account.organization.slug, plan: account.organization.plan },
      occurredAt: now,
    });

    return {
      status: "email_verification_required",
      profile: await this.profile(user, membership),
      organization: account.organization,
      apiKey: account.apiKey,
      webhookSecret: account.webhookSecret,
      emailVerification: account.emailVerification,
    };
  }

  /**
   * Creates the tenant, working around a slug another tenant already holds.
   *
   * Two companies are allowed to share a name — "Acme Logistics" is not scarce —
   * but the slug is a global namespace and cannot be. Refusing the second signup
   * would tell a legitimate customer that their own company name is unavailable,
   * so the suffix is added quietly instead; the name they typed is what they see
   * everywhere, and only the URL segment differs.
   *
   * The store still decides uniqueness. This retries against its answer rather
   * than checking first, because a check followed by a write is exactly the race
   * two concurrent signups for the same name would lose.
   */
  private async createWithFreeSlug(
    organizationName: string,
    owner: { name: string; email: string; password: string },
  ): Promise<CreatedAccount> {
    const base = slugify(organizationName);

    for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
      // First the plain slug, then `-2`, `-3`… A random suffix would be uglier
      // and would leak nothing useful; a counter reads like something a person
      // would have chosen.
      const slug = attempt === 0 ? base : `${base}-${attempt + 1}`;

      try {
        return await this.accounts.create({
          name: organizationName,
          slug,
          plan: "free",
          region: DEFAULT_REGION,
          owner,
        });
      } catch (error) {
        // Anything else — a taken address, an unusable name — is the caller's to
        // deal with and must not be retried behind their back.
        if (!(error instanceof AppError) || error.code !== "slug_taken") throw error;
      }
    }

    throw AppError.slugTaken(base);
  }

  /** Redeems a verification link. See `AccountsService.verifyEmail`. */
  async verifyEmail(token: string): Promise<void> {
    await this.accounts.verifyEmail(token);
  }

  /** Issues a fresh link, invalidating any outstanding one. */
  async reissueVerification(userId: string): Promise<{ delivered: boolean; expiresAt: number }> {
    const user = await this.users.findById(userId);
    if (!user) throw AppError.unauthenticated("The session is no longer active.");

    return this.accounts.issueVerification(user.id, user.email, this.clock.now());
  }

  /**
   * Exchanges credentials for a session.
   *
   * `organizationId` is optional: a person who belongs to exactly one
   * organization does not have to name it, and one who belongs to several must,
   * because the alternative — picking the first — silently decides which
   * tenant's data they are about to look at.
   *
   * A correct password is not enough when the address is unverified, when the
   * account has a second factor, or when the organization requires one: those
   * cases return a challenge, not tokens.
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

    const membership = await runWithRls({ userId: user.id }, () =>
      this.resolveMembership(user, input.organizationId),
    );

    // A password that verified against outdated parameters is re-hashed while
    // we hold the plaintext — the only moment it is available to do so.
    if (this.passwords.needsRehash(user.passwordHash)) {
      const upgraded = await this.passwords.hash(input.password);
      await this.users.updatePasswordHash(user.id, upgraded).catch((error: unknown) => {
        this.logger.warn({ error }, "password rehash failed");
      });
    }

    return runWithRls({ userId: user.id, organizationId: membership.organizationId }, () =>
      this.completeAuthentication(user, membership, input.origin, now, { method: "password" }),
    );
  }

  /**
   * Rotates a refresh token.
   *
   * Presenting a token that was already rotated away is usually two console
   * instances sharing a cookie, so a short grace window serves them the same
   * successor. After that window both copies are assumed compromised: every
   * session the user holds is revoked and they have to sign in again.
   */
  async refresh(input: { refreshToken: string; origin: RequestOrigin }): Promise<LoginResult> {
    const now = this.clock.now();
    const hash = this.tokens.hashRefreshToken(input.refreshToken);
    const session = await this.sessions.findByRefreshHash(hash);

    if (!session) throw AppError.unauthenticated("The refresh token is not valid.");

    return runWithRls({ organizationId: session.organizationId, userId: session.userId }, async () => {
    if (session.revokedAt !== null || session.rotatedToId !== null) {
      const replayed = await this.refreshWithinGrace(session, now);
      if (replayed) return replayed;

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

    /**
     * The organization's idle timeout.
     *
     * `lastUsedAt` is when this session was issued or last rotated, so the gap
     * since then is how long the client has gone without refreshing — which for
     * a console that refreshes on a short access-token cycle is a good proxy for
     * how long the person has been away.
     *
     * Revoked rather than merely refused: a session that has aged out must not
     * still be usable by whoever presents it next.
     */
    const settings = await this.settings.find(session.organizationId);
    const idleFor = now - session.lastUsedAt;

    if (idleFor > settings.sessionIdleMinutes * 60_000) {
      await this.sessions.revoke(session.id, now);

      await this.recordAudit({
        organizationId: session.organizationId,
        actorUserId: session.userId,
        actorEmail: null,
        actorName: "unknown",
        action: "auth.session_idle_timeout",
        resourceType: "session",
        resourceId: session.id,
        status: "denied",
        origin: input.origin,
        metadata: { idleMinutes: String(Math.round(idleFor / 60_000)) },
        occurredAt: now,
      });

      throw AppError.unauthenticated(
        `The session was idle for longer than this organization allows (${settings.sessionIdleMinutes} minutes).`,
      );
    }

    const user = await this.users.findById(session.userId);
    if (!user || user.status !== "active") throw AppError.unauthenticated("The account is not active.");

    if (user.emailVerifiedAt === null && this.mustVerifyEmail()) {
      throw AppError.unauthenticated("The account is not active.");
    }

    const membership = await this.users.findMembership(user.id, session.organizationId);
    if (!membership || membership.status !== "active") {
      await this.sessions.revoke(session.id, now);
      throw AppError.unauthenticated("The account has no access to this organization.");
    }

    await this.ipAllowlist.assertAllowed(membership.organizationId, input.origin.ip);

    const issued = await this.issueSession(user, membership, input.origin, now);
    await this.sessions.markRotated(
      session.id,
      issued.sessionId,
      now,
      issued.refreshToken,
      now + REFRESH_REUSE_GRACE_MS,
    );

    return {
      accessToken: issued.accessToken,
      refreshToken: issued.refreshToken,
      expiresIn: issued.expiresIn,
      tokenType: "Bearer",
      status: "authenticated",
      profile: await this.profile(user, membership),
    };
    });
  }

  /**
   * Issues a session for a user whose identity has already been established.
   *
   * Used by sign-in paths that do not involve a password — today, OAuth. It
   * deliberately takes a user id rather than credentials: the caller has already
   * proved who this is, and re-checking a password here would be impossible
   * anyway. Everything after that point is identical to a password sign-in,
   * including membership resolution and the audit entry, so the two cannot drift
   * into issuing differently-shaped sessions.
   */
  async issueForUser(userId: string, origin: RequestOrigin): Promise<LoginResult> {
    const now = this.clock.now();
    const user = await this.users.findById(userId);

    if (!user || user.status !== "active") {
      throw AppError.unauthenticated("The account is not active.");
    }

    const membership = await runWithRls({ userId: user.id }, () => this.resolveMembership(user, undefined));
    return runWithRls({ userId: user.id, organizationId: membership.organizationId }, () =>
      this.completeAuthentication(user, membership, origin, now, { method: "federated" }),
    );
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

  private mustVerifyEmail(): boolean {
    return emailVerificationIsEnforced(this.email, this.config);
  }

  /**
   * Password or federated identity has already been proven. Issues a session,
   * or a short-lived challenge if a second factor is required, or asks the
   * person to confirm their address first.
   */
  private async completeAuthentication(
    user: UserRecord,
    membership: MembershipRecord,
    origin: RequestOrigin,
    now: number,
    metadata: Record<string, string>,
  ): Promise<LoginResult> {
    await this.ipAllowlist.assertAllowed(membership.organizationId, origin.ip);

    if (user.emailVerifiedAt === null && this.mustVerifyEmail()) {
      await this.accounts.issueVerification(user.id, user.email, now);
      return { status: "email_verification_required" };
    }

    const settings = await this.settings.find(membership.organizationId);

    if (user.mfaEnabled) {
      const challenge = await this.mfa.issueChallenge({
        userId: user.id,
        organizationId: membership.organizationId,
        purpose: "verify",
        ip: origin.ip,
        now,
      });
      return { status: "mfa_required", mfaToken: challenge.token, expiresIn: challenge.expiresIn };
    }

    if (settings.requireMfa) {
      const challenge = await this.mfa.issueChallenge({
        userId: user.id,
        organizationId: membership.organizationId,
        purpose: "enroll",
        ip: origin.ip,
        now,
      });
      return {
        status: "mfa_enrollment_required",
        mfaToken: challenge.token,
        expiresIn: challenge.expiresIn,
      };
    }

    return this.finishLogin(user, membership, origin, now, metadata);
  }

  async verifyMfa(input: {
    mfaToken: string;
    code: string;
    origin: RequestOrigin;
  }): Promise<AuthenticatedLogin> {
    const now = this.clock.now();
    const challenge = await this.mfa.readChallenge(input.mfaToken, now);
    if (challenge.purpose !== "verify") {
      throw AppError.unauthenticated("This sign-in step has expired. Sign in again.");
    }

    return runWithRls(
      { userId: challenge.userId, organizationId: challenge.organizationId },
      () => this.finishMfaVerify(challenge, input, now),
    );
  }

  private async finishMfaVerify(
    challenge: { id: string; userId: string; organizationId: string; purpose: string },
    input: { mfaToken: string; code: string; origin: RequestOrigin },
    now: number,
  ): Promise<AuthenticatedLogin> {
    const user = await this.users.findById(challenge.userId);
    const membership = await this.users.findMembership(challenge.userId, challenge.organizationId);
    if (!user || user.status !== "active" || !membership || membership.status !== "active") {
      throw AppError.unauthenticated("The verification code is not valid.");
    }

    const accepted = await this.mfa.verifyCode(user.id, input.code, now);
    if (!accepted) {
      await this.recordAudit({
        organizationId: membership.organizationId,
        actorUserId: user.id,
        actorEmail: user.email,
        actorName: user.name,
        action: "auth.mfa_verify",
        resourceType: "session",
        status: "failure",
        origin: input.origin,
        metadata: { reason: "invalid_code" },
        occurredAt: now,
      });
      throw AppError.unauthenticated("The verification code is not valid.");
    }

    await this.mfa.consumeChallenge(challenge.id, now);
    return this.finishLogin(user, membership, input.origin, now, { method: "mfa" });
  }

  async beginLoginEnrolment(mfaToken: string, now = this.clock.now()): Promise<{ secret: string; otpauthUrl: string }> {
    const challenge = await this.mfa.readChallenge(mfaToken, now);
    if (challenge.purpose !== "enroll") {
      throw AppError.unauthenticated("This sign-in step has expired. Sign in again.");
    }
    const user = await this.users.findById(challenge.userId);
    if (!user) throw AppError.unauthenticated("This sign-in step has expired. Sign in again.");
    return this.mfa.beginEnrolment(user.id, user.email, now);
  }

  async confirmLoginEnrolment(input: {
    mfaToken: string;
    code: string;
    origin: RequestOrigin;
  }): Promise<AuthenticatedLogin & { backupCodes: string[] }> {
    const now = this.clock.now();
    const challenge = await this.mfa.readChallenge(input.mfaToken, now);
    if (challenge.purpose !== "enroll") {
      throw AppError.unauthenticated("This sign-in step has expired. Sign in again.");
    }

    return runWithRls({ userId: challenge.userId, organizationId: challenge.organizationId }, async () => {
    const user = await this.users.findById(challenge.userId);
    const membership = await this.users.findMembership(challenge.userId, challenge.organizationId);
    if (!user || !membership) {
      throw AppError.unauthenticated("This sign-in step has expired. Sign in again.");
    }

    let enrolment;
    try {
      enrolment = await this.mfa.confirmEnrolment(user.id, input.code, now);
    } catch (error) {
      // Enrolment during login has no session yet, so a wrong code is a 401
      // like every other failed sign-in step — not a 422 that would imply
      // the request was malformed.
      if (error instanceof AppError && error.code === "invalid_payload") {
        throw AppError.unauthenticated("The verification code is not valid.");
      }
      throw error;
    }
    await this.mfa.consumeChallenge(challenge.id, now);

    const enabled = await this.users.findById(user.id);
    const session = await this.finishLogin(enabled ?? user, membership, input.origin, now, {
      method: "mfa_enrolment",
    });

    await this.recordAudit({
      organizationId: membership.organizationId,
      actorUserId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      action: "auth.mfa_enrolled",
      resourceType: "user",
      resourceId: user.id,
      status: "success",
      origin: input.origin,
      occurredAt: now,
    });

    return { ...session, backupCodes: enrolment.backupCodes };
    });
  }

  async beginEnrolment(userId: string): Promise<{ secret: string; otpauthUrl: string }> {
    const user = await this.users.findById(userId);
    if (!user) throw AppError.unauthenticated("The session is no longer active.");
    return this.mfa.beginEnrolment(user.id, user.email, this.clock.now());
  }

  async confirmEnrolment(
    userId: string,
    code: string,
    origin: RequestOrigin,
  ): Promise<{ backupCodes: string[]; mfaEnabled: true }> {
    const now = this.clock.now();
    const user = await this.users.findById(userId);
    if (!user) throw AppError.unauthenticated("The session is no longer active.");

    const enrolment = await this.mfa.confirmEnrolment(user.id, code, now);

    await this.recordAudit({
      organizationId: null,
      actorUserId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      action: "auth.mfa_enrolled",
      resourceType: "user",
      resourceId: user.id,
      status: "success",
      origin,
      occurredAt: now,
    });

    return { backupCodes: enrolment.backupCodes, mfaEnabled: true };
  }

  async disableMfa(
    userId: string,
    organizationId: string,
    code: string,
    origin: RequestOrigin,
  ): Promise<{ mfaEnabled: false }> {
    const now = this.clock.now();
    const settings = await this.settings.find(organizationId);
    if (settings.requireMfa) {
      throw new AppError(
        "invalid_state",
        "This organization requires a second factor",
        409,
        "Disable the organization requirement before removing MFA from your account.",
      );
    }

    const accepted = await this.mfa.verifyCode(userId, code, now);
    if (!accepted) {
      throw AppError.invalidPayload("The verification code is not valid.");
    }

    const user = await this.users.findById(userId);
    await this.mfa.disable(userId, now);

    await this.recordAudit({
      organizationId,
      actorUserId: userId,
      actorEmail: user?.email ?? null,
      actorName: user?.name ?? "unknown",
      action: "auth.mfa_disabled",
      resourceType: "user",
      resourceId: userId,
      status: "success",
      origin,
      occurredAt: now,
    });

    return { mfaEnabled: false };
  }

  private async finishLogin(
    user: UserRecord,
    membership: MembershipRecord,
    origin: RequestOrigin,
    now: number,
    metadata: Record<string, string>,
  ): Promise<AuthenticatedLogin> {
    if (user.emailVerifiedAt === null && this.mustVerifyEmail()) {
      throw AppError.emailNotVerified();
    }

    await this.ipAllowlist.assertAllowed(membership.organizationId, origin.ip);

    const tokens = await this.issueSession(user, membership, origin, now);

    // Success audit is not on the response path: a slow write must not hold the
    // session. Failures still await, because they have nothing else to return.
    void this.recordAudit({
      organizationId: membership.organizationId,
      actorUserId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      action: "auth.login",
      resourceType: "session",
      status: "success",
      origin,
      metadata: { role: membership.role, ...metadata },
      occurredAt: now,
    });

    return {
      status: "authenticated",
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresIn: tokens.expiresIn,
      tokenType: "Bearer",
      profile: await this.profile(user, membership),
    };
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

  /**
   * Serves the successor pair when a spent refresh is presented inside the
   * grace window. Returns null when the window has closed or the successor is
   * gone — the caller then treats the replay as theft.
   */
  private async refreshWithinGrace(
    session: SessionRecord,
    now: number,
  ): Promise<AuthenticatedLogin | null> {
    if (
      session.rotatedToId === null ||
      session.graceRefreshToken === null ||
      session.graceExpiresAt === null ||
      session.graceExpiresAt <= now
    ) {
      return null;
    }

    const successor = await this.sessions.findById(session.rotatedToId);
    if (!successor || successor.revokedAt !== null || successor.expiresAt <= now) {
      return null;
    }

    const user = await this.users.findById(session.userId);
    if (!user || user.status !== "active") return null;
    if (user.emailVerifiedAt === null && this.mustVerifyEmail()) return null;

    const membership = await this.users.findMembership(user.id, session.organizationId);
    if (!membership || membership.status !== "active") return null;

    const accessToken = this.tokens.issueAccessToken({
      userId: user.id,
      organizationId: membership.organizationId,
      sessionId: successor.id,
      role: membership.role,
      now,
    });

    return {
      accessToken,
      refreshToken: session.graceRefreshToken,
      expiresIn: this.tokens.accessTtlSeconds,
      tokenType: "Bearer",
      status: "authenticated",
      profile: await this.profile(user, membership),
    };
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
      graceRefreshToken: null,
      graceExpiresAt: null,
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

  private async profile(
    user: UserRecord,
    membership: MembershipRecord,
  ): Promise<AuthenticatedProfile> {
    const organization = await this.accounts
      .findOrganization(membership.organizationId)
      // A profile is worth returning without the tenant's display name; it is
      // not worth failing a sign-in over.
      .catch(() => null);

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatarTone: user.avatarTone,
        mfaEnabled: user.mfaEnabled,
        emailVerified: user.emailVerifiedAt !== null,
      },
      organization: organization
        ? {
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
            plan: organization.plan,
            region: organization.region,
          }
        : null,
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
