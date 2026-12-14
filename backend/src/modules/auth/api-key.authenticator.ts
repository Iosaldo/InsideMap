import { Inject, Injectable } from "@nestjs/common";

import { ApiKeyService } from "./api-key.service";
import type { AuthenticatedRequest, TenantContext } from "./tenant-context";
import { AppError } from "../../common/errors/app-error";
import { runWithRls } from "../../infrastructure/prisma/rls-context";
import { API_KEY_REPOSITORY, CLOCK, type ApiKeyRepository, type Clock } from "../../ports";

/**
 * Machine authentication.
 *
 * Extracted from the guard so the same verification serves both the global
 * authentication guard and anything else that needs to resolve a key (the
 * webhook path resolves its integration handle through the repository directly,
 * because a webhook proves itself with a signature rather than with the key).
 */
@Injectable()
export class ApiKeyAuthenticator {
  constructor(
    private readonly apiKeys: ApiKeyService,
    @Inject(API_KEY_REPOSITORY) private readonly repository: ApiKeyRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** The presented key, from either accepted header. Null when absent. */
  extract(request: AuthenticatedRequest): string | null {
    const header = request.headers["x-api-key"];
    if (typeof header === "string" && header.trim().length > 0) return header.trim();

    const authorization = request.headers.authorization;
    if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
      const token = authorization.slice("Bearer ".length).trim();
      // Only our own key format is claimed here; anything else on this header
      // is a session token and belongs to the other authentication path.
      if (token.length > 0 && this.apiKeys.parsePrefix(token) !== null) return token;
    }

    return null;
  }

  async authenticate(presented: string): Promise<TenantContext> {
    const prefix = this.apiKeys.parsePrefix(presented);
    if (!prefix) throw AppError.invalidApiKey();

    const record = await this.repository.findByPrefix(prefix);

    // Verify even when no record was found, against a dummy hash, so that an
    // unknown prefix and a wrong secret take the same time. Skipping the
    // comparison on a miss turns key-prefix enumeration into a timing oracle.
    const expectedHash = record?.hash ?? DUMMY_HASH;
    const matches = this.apiKeys.verify(presented, expectedHash);

    if (!record || !matches) throw AppError.invalidApiKey();

    const now = this.clock.now();
    if (record.revokedAt !== null) throw AppError.invalidApiKey();
    if (record.expiresAt !== null && record.expiresAt <= now) throw AppError.invalidApiKey();

    // A key minted for a source stops working when that source is switched off.
    if (record.integration?.state === "disconnected") throw AppError.integrationDisconnected();

    // Fire-and-forget: last-used tracking is useful for key hygiene but must
    // never fail or slow down an otherwise valid request.
    void runWithRls({ organizationId: record.organizationId }, () => this.repository.touchLastUsed(record.id, now)).catch(
      () => undefined,
    );

    return {
      organizationId: record.organizationId,
      kind: "api-key",
      apiKeyId: record.id,
      // Absent for a first-party key, which belongs to no integration.
      integration: record.integration
        ? {
            id: record.integration.id,
            vendor: record.integration.vendor,
            externalId: record.integration.externalId,
          }
        : undefined,
      scopes: record.scopes,
    };
  }
}

/** A well-formed SHA-256 hex digest that no real key hashes to. */
const DUMMY_HASH = "0".repeat(64);
