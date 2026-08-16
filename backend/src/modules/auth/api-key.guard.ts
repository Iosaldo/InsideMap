import {
  CanActivate,
  Inject,
  Injectable,
  SetMetadata,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";

import { ApiKeyService } from "./api-key.service";
import { TENANT_CONTEXT_KEY, type AuthenticatedRequest } from "./tenant-context";
import { AppError } from "../../common/errors/app-error";
import { API_KEY_REPOSITORY, CLOCK, type ApiKeyRepository, type Clock } from "../../ports";

/**
 * Declares the scopes an endpoint requires.
 *
 * Authorization is declared on the handler and enforced in one place. Scattering
 * `if (!allowed) throw` through controllers is how systems end up with an
 * endpoint nobody remembered to protect.
 */
export const REQUIRED_SCOPES = "requiredScopes";
export const RequireScopes = (...scopes: string[]) => SetMetadata(REQUIRED_SCOPES, scopes);

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly apiKeys: ApiKeyService,
    private readonly reflector: Reflector,
    @Inject(API_KEY_REPOSITORY) private readonly repository: ApiKeyRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    const presented = this.extractKey(request);
    if (!presented) throw AppError.unauthenticated("Provide an API key via the X-API-Key header.");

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

    const required = this.reflector.getAllAndOverride<string[] | undefined>(REQUIRED_SCOPES, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (required?.length) {
      const granted = new Set(record.scopes);
      const missing = required.filter((scope) => !granted.has(scope) && !granted.has("*"));
      if (missing.length > 0) throw AppError.permissionDenied(missing.join(", "));
    }

    // The only place tenant context is ever created.
    request[TENANT_CONTEXT_KEY] = {
      organizationId: record.organizationId,
      apiKeyId: record.id,
      scopes: record.scopes,
    };

    // Fire-and-forget: last-used tracking is useful for key hygiene but must
    // never fail or slow down an otherwise valid request.
    void this.repository.touchLastUsed(record.id, now).catch(() => undefined);

    return true;
  }

  private extractKey(request: AuthenticatedRequest): string | null {
    const header = request.headers["x-api-key"];
    if (typeof header === "string" && header.trim().length > 0) return header.trim();

    const authorization = request.headers.authorization;
    if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
      const token = authorization.slice("Bearer ".length).trim();
      if (token.length > 0) return token;
    }

    return null;
  }
}

/** A well-formed SHA-256 hex digest that no real key hashes to. */
const DUMMY_HASH = "0".repeat(64);
