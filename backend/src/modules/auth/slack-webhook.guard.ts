import { CanActivate, Inject, Injectable, type ExecutionContext } from "@nestjs/common";

import { WebhookSignatureService } from "./webhook-signature.service";
import {
  SLACK_URL_VERIFICATION_KEY,
  TENANT_CONTEXT_KEY,
  type AuthenticatedRequest,
} from "./tenant-context";
import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import { CLOCK, INTEGRATION_REPOSITORY, type Clock, type IntegrationRepository } from "../../ports";

/**
 * Authenticates Slack Events API deliveries.
 *
 * Slack has one Request URL per app and signs with the app Signing Secret.
 * The workspace is in the body (`team_id`), not the path — so this guard must
 * not share `WebhookGuard`'s handle-in-URL model.
 *
 * Signature first, then lookup: a forged body must not be able to probe which
 * team ids are connected.
 */
@Injectable()
export class SlackWebhookGuard implements CanActivate {
  constructor(
    private readonly signatures: WebhookSignatureService,
    private readonly config: AppConfigService,
    @Inject(INTEGRATION_REPOSITORY) private readonly integrations: IntegrationRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const rawBody = request.rawBody;
    if (!rawBody || rawBody.length === 0) {
      throw AppError.invalidSignature("The request body was empty or not captured verbatim.");
    }

    const secret = this.config.get("SLACK_SIGNING_SECRET");
    if (!secret) {
      throw AppError.invalidSignature();
    }

    const result = this.signatures.verify({
      scheme: "slack",
      secret,
      rawBody,
      headers: request.headers as Record<string, string | undefined>,
      toleranceSeconds: this.config.get("WEBHOOK_TOLERANCE_SECONDS"),
      now: this.clock.now(),
    });

    if (!result.ok) {
      throw AppError.invalidSignature(result.reason);
    }

    const payload = parseJsonObject(rawBody) ?? (isRecord(request.body) ? request.body : null);
    if (!payload) {
      throw AppError.invalidPayload("Slack delivery is not a JSON object");
    }

    if (payload.type === "url_verification") {
      const challenge = typeof payload.challenge === "string" ? payload.challenge : "";
      if (!challenge) {
        throw AppError.invalidPayload("Slack URL verification is missing `challenge`");
      }
      request[SLACK_URL_VERIFICATION_KEY] = challenge;
      return true;
    }

    const teamId = typeof payload.team_id === "string" ? payload.team_id : "";
    if (!teamId) {
      throw AppError.invalidPayload("Slack event is missing `team_id`");
    }

    const integration = await this.integrations.findByVendorExternalId("slack", teamId);
    if (!integration) {
      throw AppError.notFound("integration");
    }

    if (integration.state === "disconnected") {
      throw AppError.integrationDisconnected();
    }

    request[TENANT_CONTEXT_KEY] = {
      organizationId: integration.organizationId,
      kind: "api-key",
      apiKeyId: integration.apiKeyId ?? undefined,
      integration: {
        id: integration.id,
        vendor: integration.vendor,
        externalId: integration.externalId,
      },
      scopes: ["events:write"],
    };

    return true;
  }
}

function parseJsonObject(raw: Buffer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
