import { Controller, Get, Inject, Req } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";

import { RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import {
  EVENT_REPOSITORY,
  SIGNAL_REPOSITORY,
  type EventRepository,
  type SignalRepository,
} from "../../ports";
import type { CanonicalEvent } from "../../domain/events/canonical-event";
import type { Signal } from "../../domain/signals/signal";

interface Metric {
  key: string;
  label: string;
  value: number;
  unit: "count" | "percent" | "score";
  polarity: "higher-is-better" | "lower-is-better" | "neutral";
}

interface EventBucket {
  t: number;
  total: number;
  failures: number;
  degraded: number;
}

interface EmergingRisk {
  id: string;
  severity: Signal["severity"];
  processId: string;
  processName: string;
  headline: string;
  detail: string;
  confidence: number;
  detectedAt: number;
  potentialImpact: Signal["potentialImpact"];
  signalId: string;
  velocity: number;
}

@ApiTags("overview")
@Controller("overview")
export class OverviewController {
  constructor(
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository,
  ) {}

  @Get("kpis")
  @RequireScopes("signals:read")
  @ApiOperation({ summary: "Dashboard key performance indicators" })
  async kpis(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Metric[]>> {
    const [eventCount, activeSignals] = await Promise.all([
      this.events.countByOrganization(tenant.organizationId),
      this.signals.list(tenant.organizationId, { states: ["active"] }, 200),
    ]);

    return success(
      [
        { key: "events", label: "Events observed", value: eventCount, unit: "count", polarity: "higher-is-better" },
        { key: "active-signals", label: "Active signals", value: activeSignals.length, unit: "count", polarity: "lower-is-better" },
        {
          key: "critical-signals",
          label: "Critical signals",
          value: activeSignals.filter((signal) => signal.severity === "critical").length,
          unit: "count",
          polarity: "lower-is-better",
        },
      ],
      this.meta(request),
    );
  }

  @Get("operational-health")
  @RequireScopes("signals:read")
  @ApiOperation({ summary: "Current operational health" })
  async operationalHealth(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Record<string, unknown>>> {
    const [events, signals] = await Promise.all([this.recentEvents(tenant), this.activeSignals(tenant)]);
    const score = this.healthScore(events, signals);
    const status = score >= 85 ? "healthy" : score >= 65 ? "healthy-with-risks" : score >= 40 ? "degraded" : "critical";

    return success(
      {
        score,
        previousScore: score,
        status,
        statusLabel: status.replaceAll("-", " "),
        average7d: score,
        average30d: score,
        series: [{ t: Date.now(), value: score }],
        contributions: [{ key: "signals", label: "Active signals", score, weight: 1, delta: 0 }],
      },
      this.meta(request),
    );
  }

  @Get("emerging-risks")
  @RequireScopes("signals:read")
  @ApiOperation({ summary: "Highest priority emerging risks" })
  async emergingRisks(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EmergingRisk[]>> {
    const signals = await this.activeSignals(tenant);
    return success(
      signals.slice(0, 20).map((signal) => ({
        id: signal.id,
        severity: signal.severity,
        processId: signal.processId ?? "unknown",
        processName: signal.processName,
        headline: signal.title,
        detail: signal.summary,
        confidence: signal.confidence,
        detectedAt: signal.detectedAt,
        potentialImpact: signal.potentialImpact,
        signalId: signal.id,
        velocity: signal.durationMinutes > 0 ? 1 / signal.durationMinutes : 0,
      })),
      this.meta(request),
    );
  }

  @Get("event-volume")
  @RequireScopes("events:read")
  @ApiOperation({ summary: "Event volume for the last 24 hours" })
  async eventVolume(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EventBucket[]>> {
    const events = await this.recentEvents(tenant);
    const buckets = new Map<number, EventBucket>();
    for (const event of events) {
      const bucketStart = Math.floor(event.timestamp / 3_600_000) * 3_600_000;
      const bucket = buckets.get(bucketStart) ?? { t: bucketStart, total: 0, failures: 0, degraded: 0 };
      bucket.total += 1;
      if (event.outcome === "failure" || event.outcome === "timeout") bucket.failures += 1;
      if (event.outcome === "degraded") bucket.degraded += 1;
      buckets.set(bucketStart, bucket);
    }

    return success([...buckets.values()].sort((a, b) => a.t - b.t), this.meta(request));
  }

  private async activeSignals(tenant: TenantContext): Promise<Signal[]> {
    return this.signals.list(tenant.organizationId, { states: ["active", "acknowledged"] }, 200);
  }

  private async recentEvents(tenant: TenantContext): Promise<CanonicalEvent[]> {
    const now = Date.now();
    const page = await this.events.list({
      organizationId: tenant.organizationId,
      from: now - 24 * 60 * 60 * 1000,
      to: now,
      limit: 200,
    });
    return page.items;
  }

  private healthScore(events: CanonicalEvent[], signals: Signal[]): number {
    if (events.length === 0) return signals.length === 0 ? 100 : Math.max(0, 100 - signals.length * 10);
    const failures = events.filter((event) => event.outcome === "failure" || event.outcome === "timeout").length;
    const degraded = events.filter((event) => event.outcome === "degraded").length;
    return Math.max(0, Math.round(100 - (failures / events.length) * 70 - (degraded / events.length) * 20 - signals.length * 2));
  }

  private meta(request: AuthenticatedRequest) {
    return {
      requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
      generatedAt: Date.now(),
    };
  }
}