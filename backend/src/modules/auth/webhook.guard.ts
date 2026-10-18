import { CanActivate, Inject, Injectable, type ExecutionContext } from "@nestjs/common";

import { WebhookSignatureService, type SignatureScheme } from "./webhook-signature.service";
import { TENANT_CONTEXT_KEY, type AuthenticatedRequest } from "./tenant-context";
import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import { API_KEY_REPOSITORY, CLOCK, type ApiKeyRepository, type Clock } from "../../ports";

/**
 * Authenticates inbound provider webhooks.
 *
 * A third-party provider cannot present our API key, so the integration is
 * identified by a non-secret handle in the URL and *proven* by an HMAC over the
 * raw body. The handle alone grants nothing: without a valid signature the
 * request is rejected, so the URL is safe to hand to Stripe or GitHub.
 */

const SCHEME_BY_SOURCE: Readonly<Record<string, SignatureScheme>> = {
  stripe: "stripe",
  github: "github",
  generic: "insightos",
};

@Injectable()
export class WebhookGuard implements CanActivate {
  constructor(
    private readonly signatures: WebhookSignatureService,
    private readonly config: AppConfigService,
    @Inject(API_KEY_REPOSITORY) private readonly repository: ApiKeyRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    const source = String(request.params?.source ?? "").toLowerCase();
    const integrationId = String(request.params?.integrationId ?? "");

    if (!source || !integrationId) {
      throw AppError.unauthenticated("Webhook URL is missing its integration handle.");
    }

    const record = await this.repository.findByPrefix(integrationId);
    if (!record || record.revokedAt !== null || record.webhookSecret === null) {
      // Uniform rejection: a caller must not be able to tell a wrong handle
      // from a wrong signature.
      throw AppError.invalidSignature();
    }

    const rawBody = request.rawBody;
    if (!rawBody || rawBody.length === 0) {
      throw AppError.invalidSignature("The request body was empty or not captured verbatim.");
    }

    const now = this.clock.now();
    const secrets = [record.webhookSecret];
    if (
      record.webhookSecretPrevious !== null &&
      record.webhookSecretPreviousExpiresAt !== null &&
      record.webhookSecretPreviousExpiresAt > now
    ) {
      secrets.push(record.webhookSecretPrevious);
    }

    const result = this.signatures.verifyWithSecrets({
      scheme: SCHEME_BY_SOURCE[source] ?? "insightos",
      secrets,
      rawBody,
      headers: request.headers as Record<string, string | undefined>,
      toleranceSeconds: this.config.get("WEBHOOK_TOLERANCE_SECONDS"),
      now,
    });

    if (!result.ok) {
      // The reason is returned because it is genuinely actionable during
      // integration setup — "timestamp out of tolerance" points at a clock, not
      // at a secret — and it reveals nothing an attacker could not already
      // determine by varying their own request.
      throw AppError.invalidSignature(result.reason);
    }

    /*
      Lifecycle, checked only now that the signature has proved the caller is the
      provider.

      Order is the security property here: refusing earlier would let anyone
      holding a URL learn which handles map to disconnected integrations, which
      the uniform `invalid_signature` above exists to prevent. And it is a
      distinct failure from authentication — the credential is good, the
      integration is switched off — so it carries its own code and a 403.

      Only `disconnected` refuses. `degraded` and `error` describe observed
      health rather than an operator's decision, and an integration in `error`
      that could not deliver would have no way to recover.
    */
    /*
      Adapter bind, after the signature has proved the caller holds the secret.

      `generic` is the escape hatch: a Stripe (or any) integration may also be
      posted to `/webhooks/generic/:handle` because that path is the first-party
      envelope, not a competing vendor. Any other mismatch is a 404 — the
      signature was valid, so this is not an authentication failure, but the
      handle is not that source.
    */
    if (
      record.integration !== null &&
      source !== "generic" &&
      source !== record.integration.vendor
    ) {
      throw AppError.notFound("integration");
    }

    if (record.integration?.state === "disconnected") {
      throw AppError.integrationDisconnected();
    }

    request[TENANT_CONTEXT_KEY] = {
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

    return true;
  }
}
