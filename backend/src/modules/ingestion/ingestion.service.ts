import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import {
  CANONICAL_SCHEMA_VERSION,
  type CanonicalEvent,
  type NormalizedEvent,
} from "../../domain/events/canonical-event";
import { deriveIdempotencyKey } from "../../domain/events/idempotency";
import { deriveProcessId } from "../../domain/processes/correlation";
import {
  SourceAdapterRegistry,
  type RawEventInput,
} from "../../domain/events/adapters/source-adapter";
import {
  CLOCK,
  EVENT_REPOSITORY,
  EVENT_STREAM,
  ID_GENERATOR,
  type Clock,
  type EventRepository,
  type EventStream,
  type IdGenerator,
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

    const receivedAt = this.clock.now();
    this.assertPlausibleTimestamp(normalized, receivedAt);

    const idempotency = deriveIdempotencyKey(tenant.organizationId, normalized);
    const processId = deriveProcessId(normalized);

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

    await this.stream.publish({
      organizationId: event.organizationId,
      eventId: event.id,
      scopeKey: event.processId !== null ? `process:${event.processId}` : `source:${event.source}`,
    } satisfies EventQueuedMessage);

    return { eventId: event.id, duplicate: false, processId: event.processId };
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
