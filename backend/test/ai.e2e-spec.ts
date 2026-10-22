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
    expect(response.body.data.governance).toMatchObject({
      piiRedaction: true,
      blockInjection: true,
      langfuse: false,
      scheduler: false,
    });
    expect(response.body.data.governance.transparencyNotice).toMatch(/sistema de IA/i);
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
