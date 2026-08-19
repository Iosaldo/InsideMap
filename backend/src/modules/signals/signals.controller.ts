import {
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import {
  EVENT_REPOSITORY,
  SIGNAL_REPOSITORY,
  type EventRepository,
  type SignalRepository,
} from "../../ports";
import type { Signal, SignalFilters } from "../../domain/signals/signal";

/**
 * The read side of the vertical slice — where a detected signal becomes visible.
 *
 * Filters mirror `SignalFilters` in the frontend's `src/types/signal.ts` so the
 * console's existing query layer maps onto these endpoints without translation.
 */

/** Comma-separated repeatable query params, parsed once and validated strictly. */
const csv = <T extends string>(values: readonly T[]) =>
  z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((part) => part.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(values as [T, ...T[]])).optional());

const listQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  categories: csv([
    "anomaly",
    "latency",
    "failure-risk",
    "capacity",
    "dependency",
    "sla",
    "behavior-change",
  ] as const),
  severities: csv(["low", "medium", "high", "critical"] as const),
  states: csv(["active", "acknowledged", "resolved", "muted"] as const),
  processIds: z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((p) => p.trim()).filter(Boolean) : undefined)),
  minConfidence: z.coerce.number().min(0).max(1).optional(),
  // Bounded so no caller can ask for the whole table.
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/**
 * The events a signal was raised from, in the shape the console's detail view
 * renders.
 *
 * Deliberately narrower than `CanonicalEvent`: the card shows a timestamp, a
 * type, an outcome and a duration, and returning the full payload of a dozen
 * events would ship a tenant's request bodies to a screen that has nowhere to
 * put them.
 */
interface CorrelatedEvent {
  id: string;
  timestamp: number;
  type: string;
  source: string;
  status: string;
  severity: string;
  durationMs: number | null;
  message: string;
  correlationId: string | null;
  processId: string | null;
}

/** How many correlated events a detail view will render. */
const MAX_CORRELATED_EVENTS = 12;

@ApiTags("signals")
@Controller("signals")
export class SignalsController {
  constructor(
    @Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
  ) {}

  @Get()
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "List signals",
    description: "Ordered by severity then recency. Always bounded by `limit` (max 200).",
  })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Signal[]>> {
    const parsed = listQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw AppError.validation(
        "Invalid query parameters",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      );
    }

    const { limit, ...filters } = parsed.data;
    const results = await this.signals.list(
      tenant.organizationId,
      filters as SignalFilters,
      limit,
    );

    return success(results, {
      ...this.meta(request),
      pagination: { nextCursor: null, hasMore: results.length === limit, limit },
    });
  }

  @Get(":id")
  @RequireScopes("signals:read")
  @ApiOperation({ summary: "Fetch one signal with its evidence and hypotheses" })
  @ApiResponse({ status: 404, description: "No signal with that id in this organization." })
  async get(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Signal>> {
    const signal = await this.signals.findById(tenant.organizationId, id);
    // A signal belonging to another tenant is reported as absent, never as
    // forbidden — the difference would confirm that the id exists.
    if (!signal) throw AppError.notFound("signal");

    return success(signal, this.meta(request));
  }

  @Post(":id/acknowledge")
  @RequireScopes("signals:write")
  @ApiOperation({
    summary: "Acknowledge a signal",
    description:
      "Records that an operator has taken ownership. Acknowledgement survives " +
      "re-detection: the engine updates the signal in place rather than reopening it.",
  })
  async acknowledge(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Signal>> {
    const signal = await this.signals.findById(tenant.organizationId, id);
    if (!signal) throw AppError.notFound("signal");

    const updated = await this.signals.upsertByFingerprint({
      ...signal,
      state: "acknowledged",
      acknowledgedBy: actorOf(tenant),
    });

    return success(updated, this.meta(request));
  }

  @Post(":id/mute")
  @RequireScopes("signals:write")
  @ApiOperation({
    summary: "Mute a signal",
    description:
      "Suppresses a condition the operator has decided is not worth surfacing. " +
      "Muting is not resolving: the condition is still tracked, and the signal " +
      "reappears in the console's muted filter rather than vanishing.",
  })
  async mute(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Signal>> {
    const signal = await this.signals.findById(tenant.organizationId, id);
    if (!signal) throw AppError.notFound("signal");

    const updated = await this.signals.upsertByFingerprint({
      ...signal,
      state: "muted",
      acknowledgedBy: actorOf(tenant),
    });

    return success(updated, this.meta(request));
  }

  @Get(":id/events")
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "The events a signal rests on",
    description:
      "Resolves the signal's related event ids. Each lookup is tenant-scoped, so " +
      "an id that somehow named another organization's event resolves to nothing " +
      "rather than leaking it.",
  })
  @ApiResponse({ status: 404, description: "No signal with that id in this organization." })
  async correlatedEvents(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<CorrelatedEvent[]>> {
    const signal = await this.signals.findById(tenant.organizationId, id);
    if (!signal) throw AppError.notFound("signal");

    const ids = signal.relatedEventIds.slice(0, MAX_CORRELATED_EVENTS);
    const found = await Promise.all(
      ids.map((eventId) => this.events.findById(tenant.organizationId, eventId)),
    );

    // An id that no longer resolves is dropped rather than reported: events age
    // out under retention while the signal that cited them does not, and a
    // detail view that errors because one of twelve rows was pruned is worse
    // than one that shows eleven.
    const events = found
      .filter((event) => event !== null)
      .map((event) => ({
        id: event.id,
        timestamp: event.timestamp,
        type: event.eventType,
        source: event.source,
        status: event.outcome,
        severity: event.severity,
        durationMs: event.durationMs,
        message: event.message,
        correlationId: event.correlationId,
        processId: event.processId,
      }))
      .sort((a, b) => b.timestamp - a.timestamp);

    return success(events, this.meta(request));
  }

  private meta(request: AuthenticatedRequest) {
    return {
      requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
      generatedAt: Date.now(),
    };
  }
}

/**
 * Who to record as having taken ownership.
 *
 * A user principal carries no `apiKeyId`, so reading that field alone recorded
 * `undefined` for every acknowledgement made by a person — which is every
 * acknowledgement the console produces.
 */
function actorOf(tenant: TenantContext): string {
  return tenant.userId ?? tenant.apiKeyId ?? "unknown";
}
