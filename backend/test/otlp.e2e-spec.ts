import request from "supertest";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

const nanos = (ms: number) => `${BigInt(ms) * 1_000_000n}`;

function span(spanId: string, extra: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    traceId: "5b8efff798038103d269b633813fc60c",
    spanId,
    name: "GET /orders",
    startTimeUnixNano: nanos(now - 250),
    endTimeUnixNano: nanos(now),
    ...extra,
  };
}

const exportOf = (...spans: unknown[]) => ({
  resourceSpans: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout.api" } }] },
      scopeSpans: [{ spans }],
    },
  ],
});

describe("OTLP trace ingestion", () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await createHarness();
  });
  afterEach(async () => {
    await harness.close();
  });

  const send = (body: object, key = harness.apiKey) =>
    request(harness.app.getHttpServer())
      .post("/api/v1/otlp/v1/traces")
      .set("X-API-Key", key)
      .send(body);

  it("accepts an export, rejecting only the malformed span", async () => {
    const response = await send(
      exportOf(
        span("a000000000000001"),
        span("a000000000000002", { parentSpanId: "a000000000000001" }),
        span("a000000000000003", { parentSpanId: "a000000000000001", status: { code: 2 } }),
        span("a000000000000004", { startTimeUnixNano: "nope" }),
      ),
    ).expect(200);

    expect(response.body.partialSuccess.rejectedSpans).toBe(1);
    // The root and the error child; the successful child is dropped.
    expect(await harness.drain()).toBe(2);
  });

  it("stores a redelivered export once", async () => {
    const body = exportOf(span("b000000000000001"));
    await send(body).expect(200, {});
    await send(body).expect(200, {});
    expect(await harness.drain()).toBe(1);
  });

  it("accepts gzip and a batch larger than the single-event limit", async () => {
    const big = exportOf(span("c000000000000001", { padding: "x".repeat(400_000) }));
    await request(harness.app.getHttpServer())
      .post("/api/v1/otlp/v1/traces")
      .set("X-API-Key", harness.apiKey)
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "gzip")
      // superagent would re-serialise a Buffer sent as JSON.
      .serialize((value) => value as never)
      .send(gzipSync(JSON.stringify(big)) as never)
      .expect(200);
  });

  it("mints a working key on connect, and refuses it once disconnected", async () => {
    const server = harness.app.getHttpServer();
    const person = await harness.createUser({ role: "owner" });
    const { accessToken: owner } = await harness.signIn(person.email, person.password);
    const connected = await request(server)
      .post("/api/v1/integrations")
      .set("Authorization", `Bearer ${owner}`)
      .send({ vendor: "otel" })
      .expect(201);
    const { signingSecret, webhookUrl, integration } = connected.body.data;

    expect(webhookUrl).toContain("/otlp/v1/traces");
    await send(exportOf(span("e000000000000001")), signingSecret).expect(200);

    await request(server)
      .post(`/api/v1/integrations/${integration.id}/disconnect`)
      .set("Authorization", `Bearer ${owner}`)
      .expect(200);
    await send(exportOf(span("e000000000000002")), signingSecret).expect(403);
  });

  it("refuses an unknown key", async () => {
    await send(exportOf(span("d000000000000001")), "nope").expect(401);
  });
});
