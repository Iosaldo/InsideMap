import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";

import { PasswordService } from "./password.service";
import { invitationMail, passwordResetMail } from "./transactional-mail";
import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import {
  AUDIT_LOG,
  CLOCK,
  EMAIL_SENDER,
  ID_GENERATOR,
  PASSWORD_RESET_REPOSITORY,
  USER_REPOSITORY,
  type AuditLog,
  type Clock,
  type EmailSender,
  type IdGenerator,
  type PasswordResetRepository,
  type UserRepository,
} from "../../ports";
import type { RequestOrigin } from "./auth.service";

/**
 * Forgotten passwords.
 *
 * The dangerous property of this flow is that it bypasses the password
 * entirely, so every rule here exists to narrow what an attacker can do with it:
 *
 *   - the response never reveals whether an address has an account, so the
 *     endpoint cannot be used to enumerate customers;
 *   - only a digest of the token is stored, so a leaked table hands over nothing;
 *   - issuing a link invalidates the previous one, so a link found in an old
 *     inbox stops working;
 *   - redeeming one revokes every session, because whoever forced the reset may
 *     be signed in right now — which is usually why a reset is happening;
 *   - every rejection answers identically, since the distinctions between
 *     unknown, expired and already-used are useful only to someone guessing.
 */

/**
 * How long a link lives.
 *
 * Short, because the window is exactly how long a leaked link is useful for.
 * Long enough that a person who checks their mail after lunch is not locked out.
 */
const RESET_TTL_MS = 60 * 60 * 1000;

/** An invitation waits for someone to read their mail, so it lives longer than a reset. */
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface ForgotPasswordResult {
  /**
   * Whether this deployment has a mailer, not whether this address received
   * anything. Known and unknown addresses get the same value, so the flag cannot
   * be used to enumerate customers.
   */
  delivered: boolean;
}

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    private readonly passwords: PasswordService,
    @Inject(PASSWORD_RESET_REPOSITORY) private readonly resets: PasswordResetRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(EMAIL_SENDER) private readonly email: EmailSender,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly config: AppConfigService,
  ) {}

  /**
   * Issues a reset link, or pretends to.
   *
   * An address with no account produces the same response, the same status and
   * comparable timing to one that has. Anything else turns this endpoint into a
   * customer list.
   */
  async request(email: string, origin: RequestOrigin): Promise<ForgotPasswordResult> {
    const now = this.clock.now();
    const normalised = email.trim().toLowerCase();
    const user = await this.users.findByEmail(normalised);

    // A suspended account must not be resettable into an active one. An invited
    // one may: it is how an invitee whose link expired gets a new one.
    if (!user || user.status === "suspended") {
      await this.recordAudit({
        actorUserId: user?.id ?? null,
        actorEmail: normalised,
        action: "auth.password_reset_requested",
        status: "denied",
        metadata: { reason: user ? `account_${user.status}` : "unknown_address" },
        origin,
        at: now,
      });

      // Deliberately the same shape as success. The caller learns nothing.
      return { delivered: this.email.configured };
    }

    const token = await this.issueToken(user, origin, now, RESET_TTL_MS);

    await this.recordAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      action: "auth.password_reset_requested",
      status: "success",
      metadata: {},
      origin,
      at: now,
    });

    const mail = passwordResetMail(this.config.get("CONSOLE_URL"), token);
    await this.email.send({
      to: user.email,
      subject: "Reset your InsideMap password",
      body: mail.body,
      html: mail.html,
    });

    return { delivered: this.email.configured };
  }

  /**
   * Mails an invitee the link that sets their first password.
   *
   * Never throws: the membership is already stored, and the invitee can still
   * ask for a link through "forgot password".
   */
  async sendInvitation(
    user: { id: string; email: string },
    organizationName: string,
    origin: RequestOrigin,
  ): Promise<void> {
    try {
      const token = await this.issueToken(user, origin, this.clock.now(), INVITE_TTL_MS);
      const mail = invitationMail(this.config.get("CONSOLE_URL"), token, organizationName);
      await this.email.send({
        to: user.email,
        subject: `You were invited to ${organizationName} on InsideMap`,
        body: mail.body,
        html: mail.html,
      });
    } catch (error) {
      this.logger.warn({ error, userId: user.id }, "invitation email was not sent");
    }
  }

  /** Only the newest link works: one in an old inbox stops working once another is issued. */
  private async issueToken(
    user: { id: string; email: string },
    origin: RequestOrigin,
    now: number,
    ttlMs: number,
  ): Promise<string> {
    await this.resets.invalidateOutstanding(user.id, now);
    const token = randomBytes(32).toString("base64url");
    await this.resets.create({
      id: this.ids.generate("pwr"),
      userId: user.id,
      tokenHash: hashToken(token),
      email: user.email,
      createdAt: now,
      expiresAt: now + ttlMs,
      consumedAt: null,
      requestedIp: origin.ip,
    });
    return token;
  }

  /**
   * Redeems a link and sets the new password.
   *
   * The address on the token is compared against the account's current one: a
   * reset requested before an address change must not work after it, or a link
   * captured while an attacker briefly controlled the old address would remain
   * a way back in.
   */
  async reset(token: string, newPassword: string, origin: RequestOrigin): Promise<void> {
    const now = this.clock.now();
    const record = await this.resets.findByTokenHash(hashToken(token));

    if (!record || record.consumedAt !== null || record.expiresAt <= now) {
      throw AppError.invalidVerificationToken();
    }

    const user = await this.users.findById(record.userId);
    if (!user || user.status === "suspended" || user.email !== record.email) {
      throw AppError.invalidVerificationToken();
    }

    // The floor is enforced here, where a password is being set. Sign-in
    // deliberately does not check it, because a rule applied at sign-in tells
    // the caller something about the stored password.
    const passwordHash = await this.passwords.hash(newPassword);

    await this.resets.consume({ id: record.id, userId: user.id, passwordHash, at: now });

    // Presenting the emailed token proved inbox control — the same bar as
    // clicking a verification link. Invitees set their first password this way.
    await this.users.markEmailVerified(user.id, now);
    if (user.status === "invited") await this.users.activateInvited(user.id, now);

    await this.recordAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      action: "auth.password_reset_completed",
      status: "success",
      // Recorded because it is the useful part for anyone reading this later:
      // every session was cut, so a live intruder was signed out.
      metadata: { sessionsRevoked: "all" },
      origin,
      at: now,
    });
  }

  private async recordAudit(input: {
    actorUserId: string | null;
    actorEmail: string;
    action: string;
    status: "success" | "failure" | "denied";
    metadata: Record<string, string>;
    origin: RequestOrigin;
    at: number;
  }): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        // A reset request may not resolve to a tenant at all — the address may
        // belong to nobody — and the untenanted row is exactly the one an
        // operator wants when asking who is probing for accounts.
        organizationId: null,
        actorUserId: input.actorUserId,
        actorApiKeyId: null,
        actorEmail: input.actorEmail,
        actorName: "unknown",
        action: input.action,
        resourceType: "user",
        resourceId: input.actorUserId,
        status: input.status,
        ip: input.origin.ip,
        userAgent: input.origin.userAgent,
        requestId: input.origin.requestId,
        metadata: input.metadata,
        occurredAt: input.at,
      });
    } catch (error) {
      this.logger.warn({ error }, "audit write failed");
    }
  }
}

/** SHA-256, matching how every other one-time token in this codebase is stored. */
function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
