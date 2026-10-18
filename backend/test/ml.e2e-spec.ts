import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * End-to-end coverage of the Phase 3 Node surface.
 *
 * These tests boot the real NestJS application against the memory
 * adapter set, swap `globalThis.fetch` for a deterministic ML stub, and
 * verify the full HTTP contract: refresh → persist → agent-tool exposure
 * → latest(), plus the disabled-mode and tenant-isolation guarantees.
 */

const BASE = "/api/v1";

let harness: Harness;
let originalFetch: typeof fetch;

function stubFetch(): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : String(input);

    if (url.endsWith("/health")) {
      return new Response(
        JSON.stringify({
          status: "ok",
          service: "insidemap-ml",
          version: "0.1.0",
          models: [
            {
              name: "sla-risk",
              version: "v1",
              framework: "lightgbm",
              frameworkVersion: "4.7.0",
              trainedAt: "2026-10-18T15:00:00Z",
              trainingRows: 100,
              seed: 42,
              features: [],
              hyperparameters: {},
              metrics: {},
              dataFingerprint: "abc",
            },
          ],
        }),
        { status: 200 },
      );
    }

    if (url.endsWith("/predict/sla-risk")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          organizationId: body.organizationId,
          processId: body.processId,
          cases: [
            { caseId: "case_0", risk: 0.72, predictedRemainingMs: 1500, confidence: 0.84, reasons: ["model probability of SLA breach is 72%"] },
            { caseId: "case_1", risk: 0.11, predictedRemainingMs: 500, confidence: 0.6, reasons: ["predicted below the alerting threshold"] },
          ],
          aggregateRisk: 0.5,
          model: {
            name: "sla-risk",
            version: "v1",
            framework: "lightgbm",
            frameworkVersion: "4.7.0",
            trainedAt: "2026-10-18T15:00:00Z",
            trainingRows: 200,
            seed: 42,
            features: ["event_count"],
            hyperparameters: {},
            metrics: { auc_cv_mean: 0.82 },
            dataFingerprint: "fp-abc-123",
          },
        }),
        { status: 200 },
      );
    }

    if (url.endsWith("/anomalies")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          organizationId: body.organizationId,
          bucketMinutes: body.bucketMinutes ?? 60,
          points: [
            { bucketStartMs: 1_000, observed: 5, expected: 4, deviationSigma: 0.3, anomalyScore: 0.2, isAnomaly: false },
            { bucketStartMs: 2_000, observed: 40, expected: 4, deviationSigma: 9.0, anomalyScore: 0.95, isAnomaly: true },
          ],
          model: {
            name: "anomaly-event-rate",
            version: "v1",
            framework: "scikit-learn+robust-zscore",
            frameworkVersion: "1.0",
            trainedAt: "2026-10-18T15:00:00Z",
            trainingRows: 2,
            seed: 42,
            features: ["total"],
            hyperparameters: {},
            metrics: { flagged: 1 },
            dataFingerprint: "fp-anom",
          },
        }),
        { status: 200 },
      );
    }

    throw new Error(`unexpected fetch to ${url}`);
  }) as typeof fetch;
}

beforeEach(async () => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = stubFetch();
  harness = await createHarness({
    scopes: ["signals:read", "signals:write", "processes:read", "events:read"],
    env: {
      ML_ENABLED: "true",
      ML_BASE_URL: "http://ml.test",
      ML_API_KEY: "",
    },
  });

  // The ML service pulls recent events from the Node event store before
  // calling Python. Seed something short — the stub does not actually look
  // at the payload shape, only that the Node side built a request.
  await harness.seedEvents({ count: 10, processId: "checkout" });
});

afterEach(async () => {
  await harness.close();
  globalThis.fetch = originalFetch;
});

describe("GET /ai/ml/health", () => {
  it("reports available and lists the stubbed models", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/ai/ml/health`)
      .set("X-API-Key", harness.apiKey);

    expect(response.status).toBe(200);
    expect(response.body.data.enabled).toBe(true);
    expect(response.body.data.available).toBe(true);
    expect(response.body.data.models[0].name).toBe("sla-risk");
  });

  it("requires authentication", async () => {
    const response = await request(harness.app.getHttpServer()).get(`${BASE}/ai/ml/health`);
    expect(response.status).toBe(401);
  });
});

describe("POST /ai/ml/refresh/sla-risk", () => {
  it("persists a snapshot with the model metadata denormalised onto the row", async () => {
    const server = harness.app.getHttpServer();
    const refresh = await request(server)
      .post(`${BASE}/ai/ml/refresh/sla-risk`)
      .set("X-API-Key", harness.apiKey)
      .send({ processId: "checkout", slaTargetMs: 8_000 });

    expect(refresh.status).toBe(201);
    expect(refresh.body.data.kind).toBe("sla-risk");
    expect(refresh.body.data.modelName).toBe("sla-risk");
    expect(refresh.body.data.modelVersion).toBe("v1");
    expect(refresh.body.data.dataFingerprint).toBe("fp-abc-123");
    expect(refresh.body.data.summary).toContain("open cases");

    const latest = await request(server)
      .get(`${BASE}/ai/ml/predictions/latest?kind=sla-risk&processId=checkout`)
      .set("X-API-Key", harness.apiKey);
    expect(latest.status).toBe(200);
    expect(latest.body.data.id).toBe(refresh.body.data.id);
  });

  it("returns 404 when there is no snapshot yet for the requested scope", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/ai/ml/predictions/latest?kind=sla-risk&processId=unknown`)
      .set("X-API-Key", harness.apiKey);
    expect(response.status).toBe(404);
  });
});

describe("POST /ai/ml/refresh/anomalies", () => {
  it("persists a whole-organisation snapshot that latest() reads back with processId=null", async () => {
    const server = harness.app.getHttpServer();
    const refresh = await request(server)
      .post(`${BASE}/ai/ml/refresh/anomalies`)
      .set("X-API-Key", harness.apiKey)
      .send({ bucketMinutes: 60 });

    expect(refresh.status).toBe(201);
    expect(refresh.body.data.processId).toBeNull();
    expect(refresh.body.data.kind).toBe("anomaly-series");

    const latest = await request(server)
      .get(`${BASE}/ai/ml/predictions/latest?kind=anomaly-series`)
      .set("X-API-Key", harness.apiKey);
    expect(latest.status).toBe(200);
    expect(latest.body.data.id).toBe(refresh.body.data.id);
  });
});

describe("ML disabled", () => {
  let disabled: Harness;

  beforeEach(async () => {
    disabled = await createHarness({
      scopes: ["signals:read", "signals:write"],
      env: { ML_ENABLED: "false" },
    });
  });

  afterEach(async () => {
    await disabled.close();
  });

  it("responds 503 dependency_unavailable on every /ai/ml/refresh/*", async () => {
    const response = await request(disabled.app.getHttpServer())
      .post(`${BASE}/ai/ml/refresh/sla-risk`)
      .set("X-API-Key", disabled.apiKey)
      .send({ processId: "checkout" });
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("dependency_unavailable");
  });

  it("omits the ML tools from the AI agent catalogue when ML is off", async () => {
    const response = await request(disabled.app.getHttpServer())
      .get(`${BASE}/ai/health`)
      .set("X-API-Key", disabled.apiKey);
    expect(response.status).toBe(200);
    for (const tool of ["getProcessRisk", "getProcessConformance", "listAnomalyPoints", "getEventVolumeForecast"]) {
      expect(response.body.data.tools).not.toContain(tool);
    }
  });
});

describe("ML enabled — agent integration", () => {
  it("registers the ML tools in the AI agent catalogue when ML is on", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/ai/health`)
      .set("X-API-Key", harness.apiKey);
    expect(response.status).toBe(200);
    expect(response.body.data.tools).toEqual(
      expect.arrayContaining([
        "getProcessRisk",
        "getProcessConformance",
        "listAnomalyPoints",
        "getEventVolumeForecast",
      ]),
    );
  });
});

describe("Tenant isolation", () => {
  it("a refresh in one tenant never surfaces as the latest() of another", async () => {
    const server = harness.app.getHttpServer();

    await request(server)
      .post(`${BASE}/ai/ml/refresh/sla-risk`)
      .set("X-API-Key", harness.apiKey)
      .send({ processId: "checkout", slaTargetMs: 8_000 });

    const beta = await harness.addTenant("org_beta");
    const response = await request(server)
      .get(`${BASE}/ai/ml/predictions/latest?kind=sla-risk&processId=checkout`)
      .set("X-API-Key", beta.apiKey);
    expect(response.status).toBe(404);
  });
});
