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
<<<<<<< HEAD
import { actorFrom } from "../auth/actor";
import { AppConfigService } from "../../config/config.service";
import { AuditService } from "../audit/audit.service";
import { toEventListItem } from "../../domain/analytics/timeline";
import type { EventListItemModel } from "../../domain/analytics/read-models";
=======
>>>>>>> origin/main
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
<<<<<<< HEAD
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
=======
>>>>>>> origin/main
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

  @Get("category-counts")
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "Open-signal counts per category",
    description:
      "Counted in the store, not by tallying the list endpoint — that list is " +
      "bounded at 200, and a count taken from a truncated page is wrong in " +
      "exactly the situation where the count matters.",
  })
  async categoryCounts(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Array<{ category: string; count: number }>>> {
    const counts = await this.signals.countByCategory(tenant.organizationId, [
      "active",
      "acknowledged",
    ]);

    return success(counts, this.meta(request));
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

    // Whoever is actually doing this — the person if the console forwarded a
    // session, the credential otherwise. Never a name the client chose.
    const actor = actorFrom(request, this.config, tenant.apiKeyId);

    const updated = await this.signals.upsertByFingerprint({
      ...signal,
      state: "acknowledged",
<<<<<<< HEAD
      acknowledgedBy: actor.email,
    });

    await this.audit.record({
      organizationId: tenant.organizationId,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action: "signal.acknowledge",
      resourceType: "signal",
      resource: signal.id,
      status: "success",
      metadata: { title: signal.title, severity: signal.severity },
=======
      acknowledgedBy: actorOf(tenant),
>>>>>>> origin/main
    });

    return success(updated, this.meta(request));
  }

  @Post(":id/mute")
  @RequireScopes("signals:write")
  @ApiOperation({
    summary: "Mute a signal",
    description:
<<<<<<< HEAD
      "Suppresses a condition the operator has judged expected. Unlike " +
      "acknowledgement, muting persists through re-detection until it is " +
      "explicitly lifted — which is why it is a separate, deliberate action " +
      "rather than a stronger acknowledgement.",
=======
      "Suppresses a condition the operator has decided is not worth surfacing. " +
      "Muting is not resolving: the condition is still tracked, and the signal " +
      "reappears in the console's muted filter rather than vanishing.",
>>>>>>> origin/main
  })
  async mute(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Signal>> {
    const signal = await this.signals.findById(tenant.organizationId, id);
    if (!signal) throw AppError.notFound("signal");

<<<<<<< HEAD
    const actor = actorFrom(request, this.config, tenant.apiKeyId);

    const updated = await this.signals.upsertByFingerprint({
      ...signal,
      state: "muted",
      acknowledgedBy: actor.email,
    });

    await this.audit.record({
      organizationId: tenant.organizationId,
      actorUserId: actor.userId,
      actorEmail: actor.email,
      actorName: actor.name,
      action: "signal.mute",
      resourceType: "signal",
      resource: signal.id,
      status: "success",
      metadata: { title: signal.title, severity: signal.severity },
=======
    const updated = await this.signals.upsertByFingerprint({
      ...signal,
      state: "muted",
      acknowledgedBy: actorOf(tenant),
>>>>>>> origin/main
    });

    return success(updated, this.meta(request));
  }

  @Get(":id/events")
<<<<<<< HEAD
  @RequireScopes("signals:read", "events:read")
  @ApiOperation({
    summary: "The events a signal cites as evidence",
    description:
      "Resolved from the signal's own related-event ids, oldest first. Requires " +
      "event read scope as well: this endpoint returns event bodies, and a " +
      "credential that may read signals is not thereby entitled to the stream.",
  })
  async listEvidenceEvents(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EventListItemModel[]>> {
    const signal = await this.signals.findById(tenant.organizationId, id);
    if (!signal) throw AppError.notFound("signal");

    const events = await this.events.findByIds(tenant.organizationId, signal.relatedEventIds);
    return success(events.map(toEventListItem), this.meta(request));
=======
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
>>>>>>> origin/main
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
