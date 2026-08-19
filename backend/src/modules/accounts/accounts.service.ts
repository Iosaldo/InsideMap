import { randomBytes } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";

import type { CreateAccountRequest } from "./account-request";
import { ApiKeyService } from "../auth/api-key.service";
import { AppError } from "../../common/errors/app-error";
import type { Organization } from "../../domain/accounts/account";
import {
  ACCOUNT_REPOSITORY,
  CLOCK,
  ID_GENERATOR,
  type AccountRepository,
  type Clock,
  type IdGenerator,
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
}

@Injectable()
export class AccountsService {
  private readonly logger = new Logger(AccountsService.name);

  constructor(
    private readonly apiKeys: ApiKeyService,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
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

    const result = await this.accounts.createAccount({ organization, apiKey });

    // The generated key is discarded along with the rejected draft: a failed
    // creation must not leave a usable credential anywhere.
    if (!result.created) throw AppError.slugTaken(organization.slug);

    // Identifiers only. The key and the webhook secret are on their way to the
    // client and must not also end up in a log aggregator.
    this.logger.log(
      { organizationId: organization.id, slug: organization.slug, plan: organization.plan },
      "Account provisioned",
    );

    return {
      organization: result.organization,
      apiKey: {
        id: apiKey.id,
        name: apiKey.name,
        prefix: apiKey.prefix,
        scopes: apiKey.scopes,
        createdAt: apiKey.createdAt,
        plaintext: issued.plaintext,
      },
      webhookSecret,
    };
  }
}
