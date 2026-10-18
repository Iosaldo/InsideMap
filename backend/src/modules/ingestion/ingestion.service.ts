import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import {
  CANONICAL_SCHEMA_VERSION,
  type CanonicalEvent,
  type NormalizedEvent,
} from "../../domain/events/canonical-event";
import { deriveIdempotencyKey } from "../../domain/events/idempotency";
import { deriveProcessId, processIdForDelivery } from "../../domain/processes/correlation";
import {
  SourceAdapterRegistry,
  type RawEventInput,
} from "../../domain/events/adapters/source-adapter";
import {
  CLOCK,
  EVENT_REPOSITORY,
  EVENT_STREAM,
  ID_GENERATOR,
  INTEGRATION_REPOSITORY,
  INTEGRATION_RESOURCE_REPOSITORY,
  type Clock,
  type EventRepository,
  type EventStream,
  type IdGenerator,
  type IntegrationRepository,
  type IntegrationResourceRepository,
} from "../../ports";
import type { TenantContext } from "../auth/tenant-context";

/**
 * The ingestion pipeline.
 *
 * validate → normalize → assign tenancy → derive idempotency key → persist →
 * publish. Persisting before publishing is deliberate: the database is the
 * system of record, so an event that is durable but not yet queued is a
 * recoverable state, whereas one that is queued but not stored is data loss.
 */

export interface IngestionResult {
  eventId: string;
  /** True when the idempotency key was already present. */
  duplicate: boolean;
  processId: string | null;
}

/** What the worker receives. Only the identity — the event itself is in Postgres. */
export interface EventQueuedMessage {
  organizationId: string;
  eventId: string;
  scopeKey: string;
}

@Injectable()
export class IngestionService {
  private readonly logger = new Logger(IngestionService.name);

  constructor(
    private readonly adapters: SourceAdapterRegistry,
    private readonly config: AppConfigService,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(EVENT_STREAM) private readonly stream: EventStream,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(INTEGRATION_REPOSITORY) private readonly integrations: IntegrationRepository,
    @Inject(INTEGRATION_RESOURCE_REPOSITORY)
    private readonly resources: IntegrationResourceRepository,
  ) {}

  async ingest(
    tenant: TenantContext,
    source: string,
    input: RawEventInput,
  ): Promise<IngestionResult> {
    const adapter = this.adapters.resolve(source);
    if (!adapter) {
      throw new AppError(
        "unsupported_source",
        `No adapter is registered for source "${source}"`,
        400,
        `Supported sources: ${this.adapters.sources.join(", ")}.`,
      );
    }

    // Throws NormalizationError, which the exception filter renders as 422.
    const normalized = adapter.normalize(input);

    if (await this.shouldIgnoreSlackChannel(tenant, normalized.entityId)) {
      return { eventId: normalized.sourceEventId, duplicate: true, processId: null };
    }

    const receivedAt = this.clock.now();
    this.assertPlausibleTimestamp(normalized, receivedAt);

    const idempotency = deriveIdempotencyKey(tenant.organizationId, normalized);
    // An integration knows what it reads from, so its deliveries can be grouped
    // by that rather than by event name. Falls back to the derived prefix for
    // first-party events and for deliveries the integration has no rule for.
    const processId =
      (tenant.integration ? processIdForDelivery(tenant.integration, normalized) : null) ??
      deriveProcessId(normalized);

    const candidate: CanonicalEvent = {
      ...normalized,
      id: this.ids.generate("evt"),
      // Tenancy comes from the credential, never from the payload.
      organizationId: tenant.organizationId,
      receivedAt,
      processId,
      processingStatus: "pending",
      schemaVersion: CANONICAL_SCHEMA_VERSION,
      idempotencyKey: idempotency.value,
      metadata: {
        ...normalized.metadata,
        idempotencyBasis: idempotency.basis,
        ingestedVia: source,
      },
    };

    const { event, created } = await this.events.insertIfAbsent(candidate);

    if (!created) {
      // The expected case under provider retries, not an error. Nothing is
      // published, so no second business effect can occur.
      this.logger.debug(
        { eventId: event.id, organizationId: tenant.organizationId },
        "Duplicate event suppressed",
      );
      return { eventId: event.id, duplicate: true, processId: event.processId };
    }

    await this.recordDelivery(tenant, event);

    /*
      One structured line per accepted delivery.

      Named fields rather than an interpolated sentence, so an operator can ask
      "which integration is producing normalization failures" without grepping.
      What is deliberately absent is as important: no payload, no headers, no
      credential — the delivery is identified by ids that are already ours, and
      an access log is exactly the place a secret outlives every other control.
    */
    this.logger.log(
      {
        deliveryId: event.sourceEventId,
        eventId: event.id,
        vendor: event.source,
        integrationId: tenant.integration?.id ?? null,
        organizationId: event.organizationId,
        processId: event.processId,
        normalizationStatus: "normalized",
        processingDurationMs: this.clock.now() - receivedAt,
      },
      "delivery accepted",
    );

    await this.stream.publish({
      organizationId: event.organizationId,
      eventId: event.id,
      scopeKey: event.processId !== null ? `process:${event.processId}` : `source:${event.source}`,
    } satisfies EventQueuedMessage);

    return { eventId: event.id, duplicate: false, processId: event.processId };
  }

  /**
   * Slack channel picker is a join list, not a webhook URL. If the operator
   * selected channels, deliveries from others are acknowledged and dropped so
   * Slack does not retry them.
   */
  private async shouldIgnoreSlackChannel(
    tenant: TenantContext,
    channelId: string | null,
  ): Promise<boolean> {
    if (tenant.integration?.vendor !== "slack") return false;

    const selected = await this.resources.listSelected(
      tenant.organizationId,
      tenant.integration.id,
    );
    if (selected.length === 0) return false;
    if (!channelId) return true;
    return !selected.some((resource) => resource.externalId === channelId);
  }

  /**
   * Marks the integration as having delivered.
   *
   * This is the only writer of `Integration.lastEventAt`, and it is what lets
   * health tell "never wired up" apart from "stopped delivering" — without it
   * the field stays null forever and every integration reads as unknown.
   *
   * Three things it deliberately does not do:
   *
   *   - it does not run for a duplicate. A provider retrying is not a new event,
   *     and `created` is already the flag that separates the two;
   *   - it does not run for a first-party key, which belongs to no integration;
   *   - it does not fail the ingest. The event is already durably stored and
   *     published; losing a 202 over a metrics write would trade real data for a
   *     derived one, and the provider would retry an event we already hold.
   *
   * The timestamp is the event's own, not receipt time — it is what `healthOf`
   * compares against and what the delivery aggregate reports, and two clocks in
   * one field would be a bug waiting to be read.
   */
  private async recordDelivery(tenant: TenantContext, event: CanonicalEvent): Promise<void> {
    if (tenant.integration === undefined) return;

    try {
      await this.integrations.touchLastEvent(tenant.integration.id, event.timestamp);
    } catch (error) {
      this.logger.warn(
        { error, integrationId: tenant.integration.id, eventId: event.id },
        "could not record the delivery against its integration",
      );
    }
  }

  /**
   * Rejects timestamps that cannot be true.
   *
   * A future-dated event would sit beyond every query window and never be
   * detected on, while silently dragging baselines. A small tolerance is allowed
   * because clocks genuinely disagree; anything beyond it is a bug or an
   * attempt to poison the series, and both deserve a 422 rather than storage.
   */
  private assertPlausibleTimestamp(event: NormalizedEvent, receivedAt: number): void {
    const skewMs = this.config.get("MAX_EVENT_CLOCK_SKEW_SECONDS") * 1000;

    if (event.timestamp > receivedAt + skewMs) {
      throw AppError.invalidPayload(
        "Event timestamp is too far in the future",
        `Timestamps may lead server time by at most ${skewMs / 1000} seconds.`,
      );
    }

    if (!Number.isFinite(event.timestamp) || event.timestamp <= 0) {
      throw AppError.invalidPayload("Event timestamp is not a valid instant");
    }
  }
}
