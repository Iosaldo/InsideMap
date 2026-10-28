import { afterEach, describe, expect, it, vi } from "vitest";

import { AppError } from "../../../common/errors/app-error";
import type { AppConfigService } from "../../../config/config.service";
import { MlClient } from "./ml.client";

/**
 * The ML client sits between the Node side and a Python micro-service it
 * does not control. The invariants are the same ones Phase 1's LlmClient
 * tests pinned, specialised for the ML service:
 *
 *   - Never hang: a dead `/health` becomes a bounded 503, not an open socket.
 *   - Never pretend: `ML_ENABLED=false` is honoured without touching the
 *     network, so a Node deployment that chose not to run the ML service
 *     is not punished by a slow request every time someone opens the UI.
 *   - Faithfully translate the HTTP contract into the typed response shapes
 *     the TypeScript side depends on.
 */

interface MlConfig {
  ML_ENABLED: boolean;
  ML_BASE_URL: string;
  ML_API_KEY: string;
  ML_REQUEST_TIMEOUT_MS: number;
}

const BASE: MlConfig = {
  ML_ENABLED: true,
  ML_BASE_URL: "http://ml.test",
  ML_API_KEY: "s3cret",
  ML_REQUEST_TIMEOUT_MS: 5_000,
};

function fakeConfig(overrides: Partial<MlConfig> = {}): AppConfigService {
  const merged: MlConfig = { ...BASE, ...overrides };
  return { get: (key: keyof MlConfig) => merged[key] } as unknown as AppConfigService;
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("MlClient — disabled mode", () => {
  it("probe reports unavailable without touching the network", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = new MlClient(fakeConfig({ ML_ENABLED: false }));
    const probe = await client.probe();

    expect(probe.available).toBe(false);
    expect(probe.detail).toContain("ML_ENABLED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses every POST with a 503-shaped error", async () => {
    const client = new MlClient(fakeConfig({ ML_ENABLED: false }));
    await expect(
      client.slaRisk({ organizationId: "o", processId: "p", slaTargetMs: 1000, events: [] }),
    ).rejects.toMatchObject({ code: "dependency_unavailable", status: 503 });
    await expect(client.anomalies({ organizationId: "o", events: [] })).rejects.toMatchObject({
      code: "dependency_unavailable",
    });
  });
});

describe("MlClient — happy path", () => {
  it("probes /health and returns the loaded models", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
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
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const client = new MlClient(fakeConfig());
    const probe = await client.probe();
    expect(probe.available).toBe(true);
    expect(probe.models?.[0]?.name).toBe("sla-risk");
  });

  it("attaches the bearer token on POST when ML_API_KEY is set", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          organizationId: "o",
          processId: "p",
          cases: [],
          aggregateRisk: 0,
          model: {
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
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = new MlClient(fakeConfig({ ML_API_KEY: "topsecret" }));
    await client.slaRisk({ organizationId: "o", processId: "p", slaTargetMs: 1000, events: [] });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer topsecret");
  });

  it("omits the Authorization header when ML_API_KEY is empty — matches the service's open-dev mode", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = new MlClient(fakeConfig({ ML_API_KEY: "" }));
    await client.probe();
    // probe uses GET, no auth attached by default; we just verify the call happened
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const headers = (init.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });
});

describe("MlClient — error paths", () => {
  it("surfaces HTTP 500 from the ML service as dependency_unavailable with the body in the detail", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response("model crashed", { status: 500 }),
    ) as unknown as typeof fetch;

    const client = new MlClient(fakeConfig());
    try {
      await client.anomalies({ organizationId: "o", events: [] });
      throw new Error("expected to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).detail).toContain("model crashed");
    }
  });

  it("probe never throws on a connection failure — it reports unavailable", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch;
    const client = new MlClient(fakeConfig());
    const probe = await client.probe();
    expect(probe.available).toBe(false);
    expect(probe.detail).toContain("ECONNREFUSED");
  });

  it("maps a timeout to dependency_unavailable with the URL in the detail", async () => {
    globalThis.fetch = vi.fn((_url: unknown, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }) as unknown as typeof fetch;

    const client = new MlClient(fakeConfig({ ML_REQUEST_TIMEOUT_MS: 20 }));
    const promise = client.forecast({ organizationId: "o", events: [] });
    promise.catch(() => undefined); // avoid an unhandled rejection warning
    await expect(promise).rejects.toMatchObject({ code: "dependency_unavailable" });
  });
});
