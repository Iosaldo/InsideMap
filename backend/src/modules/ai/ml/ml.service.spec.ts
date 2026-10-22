import { describe, expect, it, vi } from "vitest";

import { AppError } from "../../../common/errors/app-error";
import type { AppConfigService } from "../../../config/config.service";
import { UlidGenerator } from "../../../infrastructure/identity";
import { MemoryMlPredictionRepository } from "../../../infrastructure/memory/memory.adapters";
import type {
  EventRepository,
  MlPredictionKind,
  ProcessRepository,
} from "../../../ports";
import type { MlClient } from "./ml.client";
import { MlService } from "./ml.service";

/**
 * Four invariants worth pinning on the Node side:
 *
 *   - When the client is disabled, every refresh fails fast with a 503 and
 *     nothing persists — a dashboard that saw an empty prediction list
 *     would be lying about the state of the ML layer.
 *   - Persisted snapshots carry the model-metadata denormalised onto the
 *     row (name, version, framework, data fingerprint). The agent cites
 *     those fields and the dashboard filters on them.
 *   - Tenant isolation is strict: a refresh in tenant A never produces a
 *     row visible to tenant B.
 *   - The latest() lookup returns the most recent snapshot by `computedAt`,
 *     not by `createdAt`. The service may insert a snapshot computed by a
 *     delayed ML call later than one computed earlier — the order the
 *     caller cares about is when the model ran, not when the row landed.
 */

function configOf(overrides: Record<string, unknown> = {}): AppConfigService {
  const values: Record<string, unknown> = {
    ML_ENABLED: true,
    ML_REFRESH_EVENT_LIMIT: 1_000,
    ...overrides,
  };
  return { get: (key: string) => values[key] } as unknown as AppConfigService;
}

function makeEvents(organizationId: string, count = 5) {
  const base = 1_760_000_000_000;
  return Array.from({ length: count }).map((_, i) => ({
    id: `evt_${i}`,
    organizationId,
    processId: "checkout",
    correlationId: `case_${i}`,
    eventType: "ingest",
    outcome: "success" as const,
    severity: "info" as const,
    source: "test",
    sourceEventId: `src_${i}`,
    timestamp: base + i * 1_000,
    durationMs: 100,
    message: "",
    receivedAt: base + i * 1_000,
    processingStatus: "processed" as const,
    processingError: null,
    idempotencyKey: `id_${i}`,
    metadata: {},
    payload: {},
    schemaVersion: 1,
    entityType: null,
    entityId: null,
  }));
}

function makeMlResponse(name: string, version = "v1") {
  return {
    organizationId: "org_a",
    processId: "checkout",
    cases: [{ caseId: "case_0", risk: 0.9, predictedRemainingMs: 1000, confidence: 0.8, reasons: [] }],
    aggregateRisk: 0.42,
    model: {
      name,
      version,
      framework: "lightgbm",
      frameworkVersion: "4.7.0",
      trainedAt: "2026-10-18T15:00:00Z",
      trainingRows: 100,
      seed: 42,
      features: [],
      hyperparameters: {},
      metrics: { auc_cv_mean: 0.85 },
      dataFingerprint: "abc123",
    },
  };
}

function serviceWith(options: {
  client?: Partial<MlClient>;
  events?: ReturnType<typeof makeEvents>;
  config?: Record<string, unknown>;
} = {}) {
  const repository = new MemoryMlPredictionRepository();
  const ids = new UlidGenerator();

  const defaultClient: Partial<MlClient> = {
    isEnabled: () => true,
    probe: vi.fn().mockResolvedValue({ available: true, baseUrl: "x", models: [] }),
    slaRisk: vi.fn().mockResolvedValue(makeMlResponse("sla-risk")),
    anomalies: vi.fn().mockResolvedValue({
      organizationId: "org_a",
      bucketMinutes: 60,
      points: [{ bucketStartMs: 0, observed: 10, expected: 2, deviationSigma: 4, anomalyScore: 0.9, isAnomaly: true }],
      model: makeMlResponse("anomaly-event-rate").model,
    }),
    forecast: vi.fn().mockResolvedValue({
      organizationId: "org_a",
      bucketMinutes: 60,
      horizonBuckets: 1,
      points: [{ bucketStartMs: 1_000, forecast: 5, lower: 3, upper: 7 }],
      model: makeMlResponse("forecast-event-rate").model,
    }),
    conformance: vi.fn().mockResolvedValue({
      organizationId: "org_a",
      processId: "checkout",
      totalCases: 100,
      distinctVariants: 2,
      referenceVariant: ["ingest", "notify"],
      referenceSupport: 0.85,
      variants: [],
      conformanceScore: 0.9,
      model: makeMlResponse("conformance-variant").model,
    }),
  };

  const client = { ...defaultClient, ...options.client } as MlClient;

  const events = options.events ?? makeEvents("org_a");
  const eventRepo = {
    list: vi.fn().mockResolvedValue({ items: events, nextCursor: null, hasMore: false }),
  } as unknown as EventRepository;
  const processRepo = {
    find: vi.fn().mockResolvedValue({ id: "checkout", slaTargetMs: 5_000 }),
  } as unknown as ProcessRepository;

  const service = new MlService(client, configOf(options.config), ids, repository, eventRepo, processRepo);
  return { service, repository, client, eventRepo, processRepo };
}

describe("MlService — disabled mode", () => {
  it("fails fast with dependency_unavailable on every refresh", async () => {
    const { service } = serviceWith({
      client: { isEnabled: () => false },
      config: { ML_ENABLED: false },
    });

    await expect(service.refreshSlaRisk("org_a", "checkout")).rejects.toMatchObject({
      code: "dependency_unavailable",
    });
    await expect(service.refreshAnomalies("org_a")).rejects.toMatchObject({
      code: "dependency_unavailable",
    });
    await expect(service.refreshForecast("org_a")).rejects.toMatchObject({
      code: "dependency_unavailable",
    });
    await expect(service.refreshConformance("org_a", "checkout")).rejects.toMatchObject({
      code: "dependency_unavailable",
    });
  });
});

describe("MlService — persistence contract", () => {
  it("stores the model metadata denormalised onto the snapshot row", async () => {
    const { service, repository } = serviceWith();
    const record = await service.refreshSlaRisk("org_a", "checkout");

    expect(record.kind).toBe("sla-risk");
    expect(record.modelName).toBe("sla-risk");
    expect(record.modelVersion).toBe("v1");
    expect(record.modelFramework).toBe("lightgbm");
    expect(record.dataFingerprint).toBe("abc123");
    expect(record.summary).toContain("open cases");

    const latest = await repository.latest("org_a", "sla-risk", "checkout");
    expect(latest?.id).toBe(record.id);
  });

  it("persists all four kinds under distinct queries", async () => {
    const { service, repository } = serviceWith();
    await service.refreshSlaRisk("org_a", "checkout");
    await service.refreshAnomalies("org_a");
    await service.refreshForecast("org_a");
    await service.refreshConformance("org_a", "checkout");

    const kinds: MlPredictionKind[] = ["sla-risk", "anomaly-series", "forecast", "conformance"];
    for (const kind of kinds) {
      const latest = await repository.latest(
        "org_a",
        kind,
        kind === "anomaly-series" || kind === "forecast" ? null : "checkout",
      );
      expect(latest, `missing ${kind}`).not.toBeNull();
      expect(latest!.kind).toBe(kind);
    }
  });

  it("refuses to refresh when the event window is empty — never a stored noise snapshot", async () => {
    const { service } = serviceWith({ events: [] });
    await expect(service.refreshSlaRisk("org_a", "checkout")).rejects.toMatchObject({
      code: "validation_failed",
    });
  });
});

describe("MlService — isolation", () => {
  it("snapshots from one tenant never surface in another's latest()", async () => {
    const { service, repository } = serviceWith();

    await service.refreshSlaRisk("org_a", "checkout");
    const other = await repository.latest("org_b", "sla-risk", "checkout");
    expect(other).toBeNull();
  });

  it("latest() distinguishes per-process from whole-org by null handling", async () => {
    const { service, repository } = serviceWith();
    await service.refreshAnomalies("org_a");

    const whole = await repository.latest("org_a", "anomaly-series", null);
    expect(whole).not.toBeNull();

    const perProcess = await repository.latest("org_a", "anomaly-series", "checkout");
    // The anomaly refresh stored the row with processId=null, so a lookup
    // keyed on a specific process must not match it — this is the
    // predicate the AI tool uses to scope answers.
    expect(perProcess).toBeNull();
  });
});

describe("MlService — health", () => {
  it("joins client-probe output with isEnabled on the service", async () => {
    const { service } = serviceWith();
    const health = await service.health();
    expect(health.enabled).toBe(true);
    expect(health.available).toBe(true);
    expect(health.models).toEqual([]);
  });

  it("reports unavailable when the client probe says so, without throwing", async () => {
    const { service } = serviceWith({
      client: {
        probe: vi.fn().mockResolvedValue({ available: false, baseUrl: "x", detail: "ECONNREFUSED" }),
      },
    });
    const health = await service.health();
    expect(health.available).toBe(false);
    expect(health.detail).toBe("ECONNREFUSED");
  });
});

describe("MlService — tool-chain safety", () => {
  it("declines to persist when the ML client throws AppError, propagating it to the caller", async () => {
    const { service, repository } = serviceWith({
      client: {
        slaRisk: vi.fn().mockRejectedValue(AppError.dependencyUnavailable("ML service died")),
      },
    });
    await expect(service.refreshSlaRisk("org_a", "checkout")).rejects.toMatchObject({
      code: "dependency_unavailable",
    });
    const list = await repository.list({ organizationId: "org_a", limit: 10 });
    expect(list).toHaveLength(0);
  });
});
