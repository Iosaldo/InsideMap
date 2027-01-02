import request from "supertest";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ApiKeyService } from "../src/modules/auth/api-key.service";
import { MemoryApiKeyRepository } from "../src/infrastructure/memory/memory.adapters";
import { createHarness, type Harness } from "./harness";

const SECRET_PROMPT = "never-store-this-prompt-text";
const SECRET_COMPLETION = "never-store-this-completion-text";
const nanos = (ms: number) => `${BigInt(ms) * 1_000_000n}`;

function attr(key: string, value: string | number | string[]): Record<string, unknown> {
  if (Array.isArray(value)) {
    return {
      key,
      value: { arrayValue: { values: value.map((item) => ({ stringValue: item })) } },
    };
  }
  if (typeof value === "number") return { key, value: { intValue: String(value) } };
  return { key, value: { stringValue: value } };
}

function llmSpan(
  spanId: string,
  extra: { parentSpanId?: string; attributes?: Record<string, unknown>[]; status?: unknown } = {},
) {
  const now = Date.now();
  return {
    traceId: "aabbccddeeff00112233445566778899",
    spanId,
    name: "openai.chat",
    startTimeUnixNano: nanos(now - 120),
    endTimeUnixNano: nanos(now),
    ...(extra.parentSpanId ? { parentSpanId: extra.parentSpanId } : {}),
    ...(extra.status ? { status: extra.status } : {}),
    attributes: extra.attributes ?? [
      attr("gen_ai.operation.name", "chat"),
      attr("gen_ai.request.model", "gpt-4o"),
    ],
  };
}

const openaiChat = llmSpan("a000000000000001", {
  parentSpanId: "a000000000000000",
  attributes: [
    attr("gen_ai.provider.name", "openai"),
    attr("gen_ai.operation.name", "chat"),
    attr("gen_ai.request.model", "gpt-4o"),
    attr("gen_ai.usage.input_tokens", 41),
    attr("gen_ai.usage.output_tokens", 18),
    attr("gen_ai.response.finish_reasons", ["stop"]),
    attr("traceloop.workflow.name", "suggest_answers"),
    attr("gen_ai.prompt.0.content", SECRET_PROMPT),
    attr("gen_ai.completion.0.content", SECRET_COMPLETION),
  ],
});

const anthropicChat = llmSpan("a000000000000002", {
  parentSpanId: "a000000000000000",
  attributes: [
    attr("gen_ai.system", "Anthropic"),
    attr("llm.request.type", "chat"),
    attr("gen_ai.request.model", "claude-3-5-sonnet-20241022"),
    attr("gen_ai.usage.prompt_tokens", 90),
    attr("gen_ai.usage.completion_tokens", 22),
  ],
});

const embedding = llmSpan("a000000000000003", {
  parentSpanId: "a000000000000000",
  attributes: [
    attr("gen_ai.operation.name", "embeddings"),
    attr("gen_ai.request.model", "text-embedding-3-small"),
    attr("gen_ai.usage.prompt_tokens", 8),
  ],
});

const tool = llmSpan("a000000000000004", {
  parentSpanId: "a00000000000000a",
  attributes: [
    attr("traceloop.span.kind", "tool"),
    attr("traceloop.workflow.name", "support"),
    attr("traceloop.entity.name", "lookup_order"),
    attr("gen_ai.operation.name", "execute_tool"),
    attr("traceloop.entity.input", SECRET_PROMPT),
  ],
});

const workflowRoot = {
  traceId: openaiChat.traceId,
  spanId: "a000000000000000",
  name: "suggest_answers",
  startTimeUnixNano: nanos(Date.now() - 400),
  endTimeUnixNano: nanos(Date.now()),
  attributes: [attr("traceloop.span.kind", "workflow"), attr("traceloop.workflow.name", "suggest_answers")],
};

const successfulHttpChild = {
  traceId: openaiChat.traceId,
  spanId: "a0000000000000ff",
  parentSpanId: "a000000000000000",
  name: "GET /health",
  startTimeUnixNano: nanos(Date.now() - 10),
  endTimeUnixNano: nanos(Date.now()),
  attributes: [attr("http.route", "/health")],
};

const exportOf = (...spans: unknown[]) => ({
  resourceSpans: [
    {
      resource: { attributes: [attr("service.name", "support.agent")] },
      scopeSpans: [{ spans }],
    },
  ],
});

describe("OpenLLMetry OTLP ingestion", () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await createHarness({ scopes: ["events:write", "events:read"] });
  });
  afterEach(async () => {
    await harness.close();
  });

  const send = (body: object, key = harness.apiKey) =>
    request(harness.app.getHttpServer())
      .post("/api/v1/otlp/v1/traces")
      .set("X-API-Key", key)
      .send(body);

  const listEvents = (key = harness.apiKey) =>
    request(harness.app.getHttpServer()).get("/api/v1/events?limit=200").set("X-API-Key", key);

  it("keeps nested LLM spans from a tool/agent workflow and drops successful HTTP children", async () => {
    const response = await send(
      exportOf(workflowRoot, openaiChat, anthropicChat, embedding, tool, successfulHttpChild),
    ).expect(200);

    expect(response.body).toEqual({});
    expect(await harness.drain()).toBe(5);

    const listed = await listEvents().expect(200);
    const events = listed.body.data as Array<Record<string, unknown>>;
    const types = events.map((event) => event.eventType).sort();
    expect(types).toEqual(["llm.chat", "llm.chat", "llm.embedding", "llm.tool", "support-agent.suggest_answers"]);
    expect(JSON.stringify(listed.body)).not.toContain(SECRET_PROMPT);
    expect(JSON.stringify(listed.body)).not.toContain(SECRET_COMPLETION);
  });

  it("accepts gzip OpenLLMetry JSON and does not persist prompt content", async () => {
    await request(harness.app.getHttpServer())
      .post("/api/v1/otlp/v1/traces")
      .set("X-API-Key", harness.apiKey)
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "gzip")
      .serialize((value) => value as never)
      .send(gzipSync(JSON.stringify(exportOf(openaiChat))) as never)
      .expect(200);

    const listed = await listEvents().expect(200);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].eventType).toBe("llm.chat");
    expect(JSON.stringify(listed.body)).not.toContain(SECRET_PROMPT);
    expect(JSON.stringify(listed.body)).not.toContain(SECRET_COMPLETION);
  });

  it("stamps source openllmetry when the minted integration key is used", async () => {
    const person = await harness.createUser({ role: "owner" });
    const { accessToken: owner } = await harness.signIn(person.email, person.password);
    const connected = await request(harness.app.getHttpServer())
      .post("/api/v1/integrations")
      .set("Authorization", `Bearer ${owner}`)
      .send({ vendor: "openllmetry" })
      .expect(201);

    const { signingSecret, webhookUrl, integration } = connected.body.data;
    expect(webhookUrl).toContain("/otlp/v1/traces");
    expect(integration.vendor).toBe("openllmetry");

    await send(exportOf(openaiChat), signingSecret).expect(200);
    const listed = await listEvents().expect(200);
    expect(listed.body.data[0].source).toBe("openllmetry");
    expect(listed.body.data[0].payload["gen_ai.usage.input_tokens"]).toBe(41);
  });

  it("stores an error LLM span as failure", async () => {
    await send(
      exportOf(
        llmSpan("b000000000000001", {
          parentSpanId: "b000000000000000",
          status: { code: 2 },
          attributes: [attr("gen_ai.operation.name", "chat"), attr("gen_ai.request.model", "gpt-4o")],
        }),
      ),
    ).expect(200);

    const listed = await listEvents().expect(200);
    expect(listed.body.data[0].outcome).toBe("failure");
    expect(listed.body.data[0].eventType).toBe("llm.chat");
  });

  it("caps stored spans at 500 per export", async () => {
    const spans = Array.from({ length: 501 }, (_, index) =>
      llmSpan(index.toString(16).padStart(16, "0"), {
        parentSpanId: "root000000000000",
        attributes: [attr("gen_ai.operation.name", "chat")],
      }),
    );
    const response = await send(exportOf(...spans)).expect(200);
    expect(response.body.partialSuccess.rejectedSpans).toBe(1);
    expect(await harness.drain()).toBe(500);
  });

  it("refuses a revoked key with 401", async () => {
    const apiKeys = harness.app.get(ApiKeyService);
    const repository = harness.app.get(MemoryApiKeyRepository);
    const issued = apiKeys.issue();
    repository.seed({
      id: "key_revoked_openllmetry",
      organizationId: harness.organizationId,
      name: "revoked",
      prefix: issued.prefix,
      hash: issued.hash,
      scopes: ["events:write"],
      createdAt: Date.now(),
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: Date.now(),
      webhookSecret: null,
    });

    const response = await send(exportOf(openaiChat), issued.plaintext).expect(401);
    expect(response.body.error.code).toBe("invalid_api_key");
  });

  it("does not let another tenant read ingested LLM events", async () => {
    await send(exportOf(openaiChat)).expect(200);
    const own = await listEvents().expect(200);
    const eventId = own.body.data[0].id as string;

    const { apiKey: otherKey } = await harness.addTenant("org_openllmetry_other");
    const otherList = await listEvents(otherKey).expect(200);
    expect(otherList.body.data).toHaveLength(0);

    const otherDetail = await request(harness.app.getHttpServer())
      .get(`/api/v1/events/${eventId}`)
      .set("X-API-Key", otherKey)
      .expect(404);
    expect(otherDetail.body.error.code).toBe("event_not_found");
  });
});
