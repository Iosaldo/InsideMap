import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../../../config/config.service";
import {
  AI_INTERACTION_REPOSITORY,
  AUDIT_LOG,
  CLOCK,
  ID_GENERATOR,
  type AiInteractionOutcome,
  type AiInteractionRecord,
  type AiInteractionRepository,
  type AiInteractionSurface,
  type AuditLog,
  type Clock,
  type IdGenerator,
} from "../../../ports";
import type { TenantContext } from "../../auth/tenant-context";
import { redactPiiIfEnabled } from "./pii";

export interface AiAuditInput {
  tenant: TenantContext;
  surface: AiInteractionSurface;
  action: string;
  outcome: AiInteractionOutcome;
  prompt: string;
  model?: string | null;
  toolsCalled?: readonly string[];
  latencyMs: number;
  promptTokens?: number | null;
  completionTokens?: number | null;
  injectionFlags?: readonly string[];
  requestId?: string | null;
  metadata?: Record<string, string>;
}

/**
 * Writes one AI turn to both the operator audit trail and the dedicated
 * interaction log. Failures are swallowed: an audit sink that can take the
 * API down with it is a liability, matching `AuditLog`'s contract.
 */
@Injectable()
export class AiAuditService {
  private readonly logger = new Logger(AiAuditService.name);

  constructor(
    private readonly config: AppConfigService,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(AI_INTERACTION_REPOSITORY) private readonly interactions: AiInteractionRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async record(input: AiAuditInput): Promise<AiInteractionRecord | null> {
    const redact = this.config.get("AI_PII_REDACTION_ENABLED");
    const redacted = redactPiiIfEnabled(input.prompt, redact);
    const preview = redacted.text.slice(0, 200);
    const occurredAt = this.clock.now();
    const actor = describeActor(input.tenant);

    const record: AiInteractionRecord = {
      id: this.ids.generate("ait"),
      organizationId: input.tenant.organizationId,
      actorUserId: input.tenant.kind === "user" ? (input.tenant.userId ?? null) : null,
      actorApiKeyId: input.tenant.kind === "api-key" ? (input.tenant.apiKeyId ?? null) : null,
      surface: input.surface,
      action: input.action,
      model: input.model ?? null,
      promptHash: redacted.hash,
      promptPreview: preview.length > 0 ? preview : null,
      toolsCalled: [...(input.toolsCalled ?? [])],
      outcome: input.outcome,
      latencyMs: Math.max(0, Math.round(input.latencyMs)),
      promptTokens: input.promptTokens ?? null,
      completionTokens: input.completionTokens ?? null,
      injectionFlags: [...(input.injectionFlags ?? [])],
      piiEntityTypes: [...new Set(redacted.entities.map((entity) => entity.type))],
      requestId: input.requestId ?? null,
      metadata: input.metadata ?? {},
      occurredAt,
    };

    try {
      await this.interactions.record(record);
    } catch (error) {
      this.logger.warn(`AI interaction log failed: ${errorMessage(error)}`);
    }

    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId: input.tenant.organizationId,
        actorUserId: record.actorUserId,
        actorApiKeyId: record.actorApiKeyId,
        actorEmail: null,
        actorName: actor,
        action: `ai.${input.surface}.${input.action}`,
        resourceType: "ai",
        resourceId: record.id,
        status: input.outcome === "ok" ? "success" : input.outcome === "blocked" ? "denied" : "failure",
        ip: null,
        userAgent: null,
        requestId: record.requestId,
        metadata: {
          model: record.model ?? "",
          outcome: record.outcome,
          promptHash: record.promptHash,
          tools: record.toolsCalled.join(","),
          latencyMs: String(record.latencyMs),
        },
        occurredAt,
      });
    } catch (error) {
      this.logger.warn(`AI audit trail failed: ${errorMessage(error)}`);
    }

    return record;
  }

  async purgeExpired(): Promise<number> {
    const days = this.config.get("AI_INTERACTION_RETENTION_DAYS");
    const olderThan = this.clock.now() - days * 24 * 60 * 60 * 1000;
    try {
      return await this.interactions.purgeOlderThan(olderThan);
    } catch (error) {
      this.logger.warn(`AI interaction retention sweep failed: ${errorMessage(error)}`);
      return 0;
    }
  }
}

function describeActor(tenant: TenantContext): string {
  if (tenant.kind === "user") return tenant.userId ?? "user";
  if (tenant.kind === "api-key") return tenant.apiKeyId ?? "api-key";
  return "system";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
