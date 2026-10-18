import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * End-to-end coverage of Phase 2 — the RAG endpoints and the
 * `searchKnowledgeBase` tool registered with the Phase 1 chat agent.
 *
 * These tests boot the real application against the memory adapter set. The
 * embedding runtime is swapped for a deterministic fake fetch so the full
 * ingest → chunk → embed → search path runs offline, exercising the exact
 * code that ships rather than a parallel stub.
 */

const BASE = "/api/v1";

let harness: Harness;
let originalFetch: typeof fetch;

/** Deterministic 4-dim pseudo-embedder — same shape as /v1/embeddings. */
function fakeFetch(): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : String(input);
    if (url.endsWith("/v1/embeddings")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { input?: string[] };
      const inputs = body.input ?? [];
      const vectors = inputs.map((text) => cheapVector(text));
      return new Response(
        JSON.stringify({
          model: "bge-m3",
          data: vectors.map((embedding) => ({ embedding })),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    // Minimal /v1/models probe so /ai/rag/health reports available.
    if (url.endsWith("/v1/models")) {
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    throw new Error(`unexpected fetch to ${url}`);
  }) as typeof fetch;
}

function cheapVector(text: string): number[] {
  const vector = new Array(4).fill(0) as number[];
  for (let i = 0; i < text.length; i += 1) {
    const slot = i % 4;
    vector[slot] = (vector[slot] ?? 0) + text.charCodeAt(i);
  }
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vector.map((v) => v / norm);
}

beforeEach(async () => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = fakeFetch();
  harness = await createHarness({
    scopes: ["signals:read", "signals:write", "processes:read", "events:read"],
    env: {
      RAG_ENABLED: "true",
      EMBEDDING_DIM: "4",
      LLM_BASE_URL: "http://ollama.test/v1",
    },
  });
});

afterEach(async () => {
  await harness.close();
  globalThis.fetch = originalFetch;
});

describe("GET /ai/rag/health", () => {
  it("reports available when the fake runtime answers", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/ai/rag/health`)
      .set("X-API-Key", harness.apiKey);

    expect(response.status).toBe(200);
    expect(response.body.data.enabled).toBe(true);
    expect(response.body.data.available).toBe(true);
    expect(response.body.data.model).toBe("bge-m3");
    expect(response.body.data.dim).toBe(4);
  });

  it("requires authentication", async () => {
    const response = await request(harness.app.getHttpServer()).get(`${BASE}/ai/rag/health`);
    expect(response.status).toBe(401);
  });
});

describe("RAG ingestion + retrieval roundtrip", () => {
  it("ingests a document, finds it via hybrid search, and returns 404 after deletion", async () => {
    const server = harness.app.getHttpServer();

    const ingest = await request(server)
      .post(`${BASE}/ai/rag/documents`)
      .set("X-API-Key", harness.apiKey)
      .send({
        title: "Política de Reembolso",
        content:
          "O procedimento de reembolso exige aprovação do gestor regional. " +
          "Reembolsos acima de 500€ requerem revisão da equipa financeira.",
        tags: ["politica", "financeiro"],
      });

    expect(ingest.status).toBe(201);
    expect(ingest.body.data.created).toBe(true);
    expect(ingest.body.data.chunkCount).toBeGreaterThanOrEqual(1);
    expect(ingest.body.data.document.status).toBe("ready");
    const docId = ingest.body.data.document.id as string;

    const search = await request(server)
      .get(`${BASE}/ai/rag/search`)
      .query({ q: "reembolso gestor" })
      .set("X-API-Key", harness.apiKey);

    expect(search.status).toBe(200);
    expect(search.body.data.hits.length).toBeGreaterThanOrEqual(1);
    expect(search.body.data.hits[0].title).toBe("Política de Reembolso");

    const removal = await request(server)
      .delete(`${BASE}/ai/rag/documents/${docId}`)
      .set("X-API-Key", harness.apiKey);
    expect(removal.status).toBe(204);

    const missing = await request(server)
      .get(`${BASE}/ai/rag/documents/${docId}`)
      .set("X-API-Key", harness.apiKey);
    expect(missing.status).toBe(404);
  });

  it("is idempotent on identical re-upload — same hash, no new document", async () => {
    const payload = {
      title: "Procedimento",
      content: "Mesmo conteúdo exacto para testar o hash determinístico.",
    };
    const server = harness.app.getHttpServer();

    const first = await request(server)
      .post(`${BASE}/ai/rag/documents`)
      .set("X-API-Key", harness.apiKey)
      .send(payload);
    const second = await request(server)
      .post(`${BASE}/ai/rag/documents`)
      .set("X-API-Key", harness.apiKey)
      .send(payload);

    expect(first.body.data.created).toBe(true);
    expect(second.body.data.created).toBe(false);
    expect(second.body.data.document.id).toBe(first.body.data.document.id);
  });

  it("rejects an empty document body with validation_failed", async () => {
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/ai/rag/documents`)
      .set("X-API-Key", harness.apiKey)
      .send({ title: "Vazio", content: "" });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("validation_failed");
  });

  it("isolates two tenants' indexes — a search in one never surfaces the other", async () => {
    const server = harness.app.getHttpServer();

    await request(server)
      .post(`${BASE}/ai/rag/documents`)
      .set("X-API-Key", harness.apiKey)
      .send({ title: "Alpha SOP", content: "política interna da Alpha" });

    const beta = await harness.addTenant("org_beta");
    await request(server)
      .post(`${BASE}/ai/rag/documents`)
      .set("X-API-Key", beta.apiKey)
      .send({ title: "Beta SOP", content: "política interna da Beta" });

    const alphaSearch = await request(server)
      .get(`${BASE}/ai/rag/search`)
      .query({ q: "política" })
      .set("X-API-Key", harness.apiKey);

    expect(alphaSearch.status).toBe(200);
    for (const hit of alphaSearch.body.data.hits) {
      expect(hit.title).toBe("Alpha SOP");
    }

    const betaDocs = await request(server)
      .get(`${BASE}/ai/rag/documents`)
      .set("X-API-Key", beta.apiKey);
    expect(betaDocs.body.data).toHaveLength(1);
    expect(betaDocs.body.data[0].title).toBe("Beta SOP");
  });
});

describe("RAG disabled", () => {
  let disabled: Harness;

  beforeEach(async () => {
    disabled = await createHarness({
      scopes: ["signals:read", "signals:write"],
      // Explicitly override: the outer suite's `beforeEach` sets RAG_ENABLED
      // in process.env, which vitest does not revert between nested
      // describes, so passing it here is the only way to be sure.
      env: { RAG_ENABLED: "false" },
    });
  });

  afterEach(async () => {
    await disabled.close();
  });

  it("responds 503 dependency_unavailable on every /ai/rag/* request", async () => {
    const response = await request(disabled.app.getHttpServer())
      .get(`${BASE}/ai/rag/documents`)
      .set("X-API-Key", disabled.apiKey);
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("dependency_unavailable");
  });

  it("omits searchKnowledgeBase from the AI health tool catalogue when RAG is off", async () => {
    const response = await request(disabled.app.getHttpServer())
      .get(`${BASE}/ai/health`)
      .set("X-API-Key", disabled.apiKey);
    expect(response.status).toBe(200);
    expect(response.body.data.tools).not.toContain("searchKnowledgeBase");
  });
});

describe("Phase-1 agent integration", () => {
  it("registers searchKnowledgeBase when RAG is enabled", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/ai/health`)
      .set("X-API-Key", harness.apiKey);
    expect(response.body.data.tools).toContain("searchKnowledgeBase");
  });
});
