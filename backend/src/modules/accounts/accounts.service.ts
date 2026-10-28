import { createHash, randomBytes } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";

import type { CreateAccountRequest } from "./account-request";
import { ApiKeyService } from "../auth/api-key.service";
import { PasswordService } from "../auth/password.service";
import { verificationMail } from "../auth/transactional-mail";
import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import type { Organization } from "../../domain/accounts/account";
import { BillingService } from "../billing/billing.service";
import {
  ACCOUNT_REPOSITORY,
  CLOCK,
  EMAIL_SENDER,
  EMAIL_VERIFICATION_REPOSITORY,
  ID_GENERATOR,
  USER_REPOSITORY,
  type AccountRepository,
  type Clock,
  type EmailSender,
  type EmailVerificationRepository,
  type IdGenerator,
  type UserRepository,
} from "../../ports";

/**
 * Account provisioning.
 *
 * Creates the organization and the credential that makes it reachable, in one
 * write. The plaintext key exists only inside this method and inside the
 * response it produces: the store receives a SHA-256 digest, so it cannot be
 * recovered later even from the database. The webhook secret is different — HMAC
 * verification needs the secret itself, so it is stored as given — but the API
 * never serves either of them a second time. That distinction is the reason the
 * result type separates what is returned once from what is returned always.
 */

/**
 * Scopes granted to the bootstrap key.
 *
 * The full first-party set, because a tenant with no way to send events or read
 * signals cannot do anything at all, and the immediate next step after signup
 * is always to ingest something. Narrower, purpose-built keys are minted
 * afterwards; this one is the root credential.
 */
const BOOTSTRAP_SCOPES = ["events:write", "signals:read", "signals:write"] as const;

const BOOTSTRAP_KEY_NAME = "bootstrap";

/** 24 bytes of entropy, the same shape the seed script prints. */
function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString("base64url")}`;
}

export interface CreatedAccount {
  organization: Organization;
  owner: {
    userId: string;
    email: string;
    name: string;
    role: "owner";
  };
  apiKey: {
    id: string;
    name: string;
    prefix: string;
    scopes: string[];
    createdAt: number;
    /** Returned exactly once. Only its digest is stored; it is unrecoverable. */
    plaintext: string;
  };
  /**
   * Returned exactly once. Verifies inbound webhook deliveries, so unlike the
   * API key it is stored in full — but it is never served again.
   */
  webhookSecret: string;
  /**
   * Whether a verification message was handed to the mailer.
   *
   * The token itself never appears here. Tests read it from the captured
   * outbound message; a person reads it from their inbox.
   */
  emailVerification: {
    delivered: boolean;
    expiresAt: number;
  };
}

@Injectable()
export class AccountsService {
  private readonly logger = new Logger(AccountsService.name);

  constructor(
    private readonly apiKeys: ApiKeyService,
    private readonly passwords: PasswordService,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
    @Inject(EMAIL_VERIFICATION_REPOSITORY)
    private readonly verifications: EmailVerificationRepository,
    @Inject(EMAIL_SENDER) private readonly email: EmailSender,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly billing: BillingService,
    private readonly config: AppConfigService,
  ) {}

  async create(request: CreateAccountRequest): Promise<CreatedAccount> {
    const now = this.clock.now();

    const organization: Organization = {
      id: this.ids.generate("org"),
      name: request.name,
      slug: request.slug,
      plan: request.plan,
      region: request.region,
      createdAt: now,
    };

    const issued = this.apiKeys.issue();
    const webhookSecret = generateWebhookSecret();

    const apiKey = {
      id: this.ids.generate("key"),
      organizationId: organization.id,
      name: BOOTSTRAP_KEY_NAME,
      prefix: issued.prefix,
      hash: issued.hash,
      scopes: [...BOOTSTRAP_SCOPES],
      createdAt: now,
      webhookSecret,
    };

    const owner = {
      userId: this.ids.generate("usr"),
      membershipId: this.ids.generate("mem"),
      email: request.owner.email,
      name: request.owner.name,
      passwordHash: await this.passwords.hash(request.owner.password),
      // Deterministic from the address, so the same person is the same colour
      // wherever they appear, without storing a preference nobody set.
      avatarTone: avatarToneFor(request.owner.email),
      createdAt: now,
    };

    const result = await this.accounts.createAccount({ organization, apiKey, owner });

    // The generated key and the password hash are discarded along with the
    // rejected draft: a failed creation must not leave a usable credential
    // anywhere.
    if (!result.created) {
      if (result.conflict === "email") throw AppError.emailTaken();
      throw AppError.slugTaken(organization.slug);
    }

    await this.billing.ensureDefaultSubscription(organization.id, organization.plan);

    const verification = await this.issueVerification(owner.userId, owner.email, now);

    // Identifiers only. The key and the webhook secret are on their way to the
    // client and must not also end up in a log aggregator.
    this.logger.log(
      { organizationId: organization.id, slug: organization.slug, plan: organization.plan },
      "Account provisioned",
    );

    return {
      organization: result.organization,
      owner: {
        userId: owner.userId,
        email: owner.email,
        name: owner.name,
        role: "owner",
      },
      apiKey: {
        id: apiKey.id,
        name: apiKey.name,
        prefix: apiKey.prefix,
        scopes: apiKey.scopes,
        createdAt: apiKey.createdAt,
        plaintext: issued.plaintext,
      },
      webhookSecret,
      emailVerification: verification,
    };
  }

  /** The organization behind an id, for callers that hold only a session. */
  async findOrganization(id: string): Promise<Organization | null> {
    return this.accounts.findOrganizationById(id);
  }

  /**
   * Issues a one-time verification link, replacing any outstanding one.
   *
   * Replacing matters: without it, every reissue would leave another working
   * link behind, so a link copied into a chat months ago would still verify an
   * address today.
   */
  async issueVerification(
    userId: string,
    email: string,
    now: number,
  ): Promise<{ delivered: boolean; expiresAt: number }> {
    await this.verifications.invalidateOutstanding(userId, now);

    const token = randomBytes(32).toString("base64url");
    const expiresAt = now + VERIFICATION_TTL_MS;

    await this.verifications.create({
      id: this.ids.generate("evt"),
      userId,
      // Only the digest is stored, so the table cannot hand out working links.
      tokenHash: hashToken(token),
      email,
      createdAt: now,
      expiresAt,
      consumedAt: null,
    });

    const mail = verificationMail(this.config.get("CONSOLE_URL"), token);
    const delivery = await this.email.send({
      to: email,
      subject: "Verify your InsideMap address",
      body: mail.body,
      html: mail.html,
    });

    return { delivered: delivery.delivered, expiresAt };
  }

  /**
   * Redeems a verification token.
   *
   * Every rejection — unknown, expired, already used, or issued for an address
   * the person has since changed — answers the same way. The distinctions are
   * useful only to someone guessing tokens.
   */
  async verifyEmail(token: string): Promise<void> {
    const now = this.clock.now();
    const record = await this.verifications.findByTokenHash(hashToken(token));

    if (!record || record.consumedAt !== null || record.expiresAt <= now) {
      throw AppError.invalidVerificationToken();
    }

    const user = await this.users.findById(record.userId);
    if (!user || user.email !== record.email) throw AppError.invalidVerificationToken();

    await this.verifications.consume(record.id, record.userId, now);
  }
}

/** How long a verification link works. Long enough to be copied and pasted. */
const VERIFICATION_TTL_MS = 24 * 3_600_000;

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * A stable colour index for an address.
 *
 * Derived rather than random so the same person renders identically on every
 * screen and after every restart, without asking anyone to choose.
 */
function avatarToneFor(email: string): number {
  const digest = createHash("sha256").update(email, "utf8").digest();
  return digest[0]! % 8;
}
