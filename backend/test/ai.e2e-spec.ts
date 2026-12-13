import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * End-to-end coverage of the AI assistant endpoints.
 *
 * These tests exercise the HTTP surface — guards, scope checks, graceful
 * degradation — with the real application boot. The local LLM runtime is
 * never actually contacted: the whole point of Phase 1 is that a deployment
 * without one still boots, still passes auth, and still gives the caller a
 * clear "unavailable" rather than a long timeout.
 */

const BASE = "/api/v1";

let harness: Harness;

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["signals:read", "processes:read", "events:read"],
  });
});

afterEach(async () => {
  await harness.close();
});

describe("GET /ai/health", () => {
  it("reports disabled when LLM_ENABLED is not set, without touching the network", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/ai/health`)
      .set("X-API-Key", harness.apiKey);

    expect(response.status).toBe(200);
    expect(response.body.data.enabled).toBe(false);
    expect(response.body.data.available).toBe(false);
    expect(response.body.data.detail).toContain("LLM_ENABLED");
    expect(response.body.data.tools).toEqual(
      expect.arrayContaining([
        "getOperationalHealth",
        "listSignals",
        "listProcesses",
        "getProcessDetail",
        "getEventVolume",
        "listRecentEvents",
      ]),
    );
    expect(response.body.data.deterministicFallback).toBe(false);
  });

  it("requires authentication", async () => {
    const response = await request(harness.app.getHttpServer()).get(`${BASE}/ai/health`);
    expect(response.status).toBe(401);
  });
});

describe("POST /ai/chat", () => {
  it("returns 503 dependency_unavailable when the LLM is disabled", async () => {
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/ai/chat`)
      .set("X-API-Key", harness.apiKey)
      .send({ messages: [{ role: "user", content: "oi" }] });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("dependency_unavailable");
    expect(response.body.error.detail).toContain("LLM_ENABLED");
  });

  it("rejects payloads with no messages", async () => {
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/ai/chat`)
      .set("X-API-Key", harness.apiKey)
      .send({ messages: [] });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("validation_failed");
  });

  it("requires authentication", async () => {
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/ai/chat`)
      .send({ messages: [{ role: "user", content: "hi" }] });

    expect(response.status).toBe(401);
  });
});

describe("AI deterministic fallback (flag on, LLM still disabled)", () => {
  let fallbackHarness: Harness;

  beforeEach(async () => {
    fallbackHarness = await createHarness({
      scopes: ["signals:read", "processes:read", "events:read"],
      env: { AI_DETERMINISTIC_FALLBACK: "true" },
    });
  });

  afterEach(async () => {
    await fallbackHarness.close();
  });

  it("reports deterministicFallback on /ai/health without enabling the LLM", async () => {
    const response = await request(fallbackHarness.app.getHttpServer())
      .get(`${BASE}/ai/health`)
      .set("X-API-Key", fallbackHarness.apiKey);

    expect(response.status).toBe(200);
    expect(response.body.data.enabled).toBe(false);
    expect(response.body.data.available).toBe(false);
    expect(response.body.data.deterministicFallback).toBe(true);
  });

  it("streams a deterministic menu for an unrecognised question instead of 503", async () => {
    const response = await request(fallbackHarness.app.getHttpServer())
      .post(`${BASE}/ai/chat`)
      .set("X-API-Key", fallbackHarness.apiKey)
      .send({ messages: [{ role: "user", content: "Conta-me uma piada" }] });

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/text\/event-stream/);
    expect(response.text).toContain('"provider":"deterministic"');
    expect(response.text).toContain('"degraded":true');
    expect(response.text).toContain("Não reconheci este pedido");
    expect(response.text).toContain("risco e SLA");
  });

  it("still rejects an invalid payload with 400 — fallback is not a validator bypass", async () => {
    const response = await request(fallbackHarness.app.getHttpServer())
      .post(`${BASE}/ai/chat`)
      .set("X-API-Key", fallbackHarness.apiKey)
      .send({ messages: [] });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("validation_failed");
  });

  it("answers saúde without rendering a missing score as 0", async () => {
    const response = await request(fallbackHarness.app.getHttpServer())
      .post(`${BASE}/ai/chat`)
      .set("X-API-Key", fallbackHarness.apiKey)
      .send({ messages: [{ role: "user", content: "Como está a saúde operacional?" }] });

    expect(response.status).toBe(200);
    expect(response.text).toContain('"provider":"deterministic"');
    expect(response.text).toMatch(/desconhecid/i);
    expect(response.text).not.toMatch(/pontuação 0/i);
  });
});
