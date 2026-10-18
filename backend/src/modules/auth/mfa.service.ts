import { createHash, randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";

import {
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  otpauthUrl,
  verifyTotp,
} from "./totp";
import { AppError } from "../../common/errors/app-error";
import {
  ENCRYPTOR,
  ID_GENERATOR,
  MFA_BACKUP_CODE_REPOSITORY,
  MFA_CHALLENGE_REPOSITORY,
  USER_REPOSITORY,
  type Encryptor,
  type IdGenerator,
  type MfaBackupCodeRepository,
  type MfaChallengePurpose,
  type MfaChallengeRecord,
  type MfaChallengeRepository,
  type UserRepository,
} from "../../ports";

/**
 * Second-factor enrolment, verification and recovery codes.
 *
 * The TOTP secret is encrypted at rest with the same AES-GCM key as integration
 * credentials: it has to be recoverable to check a code, so it cannot be hashed
 * like a password. Backup codes are high-entropy and hashed; a leaked table
 * must not hand over working recovery codes.
 *
 * A challenge token is issued after a password (or federated identity) is
 * accepted and before a session exists. It is a one-time digest, five minutes
 * live, so a second factor is not optional once the account has one.
 */

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export interface EnrolmentStart {
  secret: string;
  otpauthUrl: string;
}

export interface EnrolmentResult {
  backupCodes: string[];
}

@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);

  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(MFA_CHALLENGE_REPOSITORY) private readonly challenges: MfaChallengeRepository,
    @Inject(MFA_BACKUP_CODE_REPOSITORY) private readonly backupCodes: MfaBackupCodeRepository,
    @Inject(ENCRYPTOR) private readonly encryptor: Encryptor,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async issueChallenge(input: {
    userId: string;
    organizationId: string;
    purpose: MfaChallengePurpose;
    ip: string | null;
    now: number;
  }): Promise<{ token: string; expiresIn: number }> {
    await this.challenges.invalidateOutstanding(input.userId, input.now);

    const token = randomBytes(32).toString("base64url");
    const expiresAt = input.now + CHALLENGE_TTL_MS;

    await this.challenges.create({
      id: this.ids.generate("mfc"),
      userId: input.userId,
      organizationId: input.organizationId,
      tokenHash: hashToken(token),
      purpose: input.purpose,
      createdAt: input.now,
      expiresAt,
      consumedAt: null,
      requestedIp: input.ip,
    });

    return { token, expiresIn: Math.floor(CHALLENGE_TTL_MS / 1000) };
  }

  async readChallenge(token: string, now: number): Promise<MfaChallengeRecord> {
    const record = await this.challenges.findByTokenHash(hashToken(token));
    if (!record || record.consumedAt !== null || record.expiresAt <= now) {
      throw AppError.unauthenticated("This sign-in step has expired. Sign in again.");
    }
    return record;
  }

  async consumeChallenge(id: string, now: number): Promise<void> {
    await this.challenges.consume(id, now);
  }

  async beginEnrolment(userId: string, email: string, now: number): Promise<EnrolmentStart> {
    const mfa = await this.users.findMfa(userId);
    if (!mfa) throw AppError.unauthenticated("The session is no longer active.");
    if (mfa.enabled) {
      throw AppError.invalidState("account", "protected by a second factor", "enrolled again — disable it first");
    }

    const secret = generateTotpSecret();
    await this.users.setMfaPendingSecret(userId, this.encryptor.encrypt(secret));
    void now;

    return { secret, otpauthUrl: otpauthUrl(email, secret) };
  }

  async confirmEnrolment(userId: string, code: string, now: number): Promise<EnrolmentResult> {
    const mfa = await this.users.findMfa(userId);
    if (!mfa) throw AppError.unauthenticated("The session is no longer active.");
    if (mfa.enabled) {
      throw AppError.invalidState("account", "protected by a second factor", "enrolled again");
    }
    if (!mfa.pendingSecretEncrypted) {
      throw AppError.invalidState("enrolment", "not started", "confirmed");
    }

    const secret = this.decryptSecret(mfa.pendingSecretEncrypted);
    if (!secret || !verifyTotp(secret, code, now)) {
      throw AppError.invalidPayload("The verification code is not valid.");
    }

    await this.users.confirmMfa(userId, mfa.pendingSecretEncrypted);

    const backupCodes = generateBackupCodes();
    await this.backupCodes.replaceUnused(
      userId,
      backupCodes.map((backup) => ({
        id: this.ids.generate("mbc"),
        codeHash: hashBackupCode(backup),
        createdAt: now,
      })),
    );

    return { backupCodes };
  }

  /**
   * Checks a TOTP or a backup code against the confirmed secret.
   *
   * Returns false rather than throwing on a wrong code: the caller decides
   * whether that is a 401 (sign-in) or a refused disable.
   */
  async verifyCode(userId: string, code: string, now: number): Promise<boolean> {
    const mfa = await this.users.findMfa(userId);
    if (!mfa?.enabled || !mfa.secretEncrypted) return false;

    const secret = this.decryptSecret(mfa.secretEncrypted);
    if (secret && verifyTotp(secret, code, now)) return true;

    return this.backupCodes.consume(userId, hashBackupCode(code), now);
  }

  async disable(userId: string, now: number): Promise<void> {
    await this.users.disableMfa(userId);
    await this.backupCodes.deleteAll(userId);
    await this.challenges.invalidateOutstanding(userId, now);
  }

  private decryptSecret(ciphertext: string): string | null {
    try {
      return this.encryptor.decrypt(ciphertext);
    } catch (error) {
      this.logger.warn({ error }, "MFA secret could not be decrypted");
      return null;
    }
  }
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
