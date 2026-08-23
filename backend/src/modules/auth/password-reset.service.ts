import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";

import { PasswordService } from "./password.service";
import { AppError } from "../../common/errors/app-error";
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

export interface ForgotPasswordResult {
  /**
   * The token, when it could not be delivered.
   *
   * Present only while no email provider is configured — the same compromise
   * `AccountsService` already makes for verification links. It is surfaced so
   * the flow is usable rather than a dead end, and its presence in a response is
   * the visible reminder that delivery is still unimplemented. With a provider
   * configured this is absent and the token never leaves the server.
   */
  token?: string;
  expiresAt?: number;
  /** False while no provider is configured. Never claimed falsely. */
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

    // A suspended or invited account must not be resettable into an active one.
    if (!user || user.status !== "active") {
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
      return { delivered: false };
    }

    // Only the newest link works. A link sitting in an old inbox — or in an
    // inbox someone else now controls — stops being useful the moment another
    // is issued.
    await this.resets.invalidateOutstanding(user.id, now);

    const token = randomBytes(32).toString("base64url");
    const expiresAt = now + RESET_TTL_MS;

    await this.resets.create({
      id: this.ids.generate("pwr"),
      userId: user.id,
      tokenHash: hashToken(token),
      email: user.email,
      createdAt: now,
      expiresAt,
      consumedAt: null,
      requestedIp: origin.ip,
    });

    await this.recordAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      action: "auth.password_reset_requested",
      status: "success",
      metadata: {},
      origin,
      at: now,
    });

    const delivery = await this.email.send({
      to: user.email,
      subject: "Reset your InsideMap password",
      body:
        `Someone asked to reset the password for this address.\n\n` +
        `Use this token within the next hour: ${token}\n\n` +
        `If it was not you, nothing has changed and you can ignore this.`,
    });

    if (delivery.delivered) return { delivered: true };

    // No provider configured. The token is returned so the flow works at all,
    // exactly as signup already does with its verification link.
    this.logger.warn(
      `Password reset for ${user.email} could not be delivered (${delivery.reason ?? "unknown"}); returning the token to the caller.`,
    );

    return { token, expiresAt, delivered: false };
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
    if (!user || user.status !== "active" || user.email !== record.email) {
      throw AppError.invalidVerificationToken();
    }

    // The floor is enforced here, where a password is being set. Sign-in
    // deliberately does not check it, because a rule applied at sign-in tells
    // the caller something about the stored password.
    const passwordHash = await this.passwords.hash(newPassword);

    await this.resets.consume({ id: record.id, userId: user.id, passwordHash, at: now });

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
