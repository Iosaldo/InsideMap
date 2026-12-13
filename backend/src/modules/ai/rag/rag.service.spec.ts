import { describe, expect, it, vi } from "vitest";

import { AppError } from "../../../common/errors/app-error";
import type { AppConfigService } from "../../../config/config.service";
import { MemoryRagDocumentRepository } from "../../../infrastructure/memory/memory.adapters";
import { UlidGenerator } from "../../../infrastructure/identity";
import type { EmbeddingsClient } from "./embeddings.client";
import { RagService } from "./rag.service";

/**
 * These tests pin the three invariants Phase 2 adds to the product:
 *
 *   - Re-uploading the same text under the same tenant does not re-embed.
 *     Embedding is the expensive part; a controller that re-paid it on every
 *     refresh would both burn GPU time and double the amount of state
 *     retention requires.
 *   - Two tenants that upload identical text see independent indexes. A
 *     cross-tenant leak at this layer is the entire data-isolation story of
 *     the knowledge base collapsing.
 *   - When something fails mid-ingestion, the document is marked FAILED so
 *     the operator sees it in the console — not left dangling in PROCESSING
 *     forever.
 */

const CONFIG_DEFAULTS: Record<string, unknown> = {
  RAG_ENABLED: true,
  RAG_CHUNK_SIZE_CHARS: 300,
  RAG_CHUNK_OVERLAP_CHARS: 50,
  RAG_SEARCH_TOP_K: 3,
  RAG_HYBRID_VECTOR_WEIGHT: 0.7,
  RAG_MAX_DOCUMENT_BYTES: 1_000_000,
  EMBEDDING_MODEL: "fake-embed",
  EMBEDDING_DIM: 8,
};

function fakeConfig(overrides: Record<string, unknown> = {}): AppConfigService {
  const merged = { ...CONFIG_DEFAULTS, ...overrides };
  return { get: (key: string) => merged[key] } as unknown as AppConfigService;
}

/**
 * Deterministic fake embedder: produces an 8-dim vector from a cheap token
 * hash so similar inputs come back as similar vectors. Keeps the test fast
 * and offline while still exercising the "cosine similarity" branch of the
 * memory repository.
 */
function fakeEmbedder(model = "fake-embed"): EmbeddingsClient {
  return {
    isEnabled: () => true,
    modelName: () => model,
    expectedDimension: () => 8,
    embed: async ({ inputs }: { inputs: readonly string[] }) => ({
      vectors: inputs.map(hashVector),
      model,
      dim: 8,
    }),
    probe: async () => ({ available: true, model, dim: 8 }),
  } as unknown as EmbeddingsClient;
}

function hashVector(text: string): number[] {
  const tokens = text.toLowerCase().split(/\s+/);
  const vector = new Array(8).fill(0) as number[];
  for (const token of tokens) {
    for (let i = 0; i < token.length; i += 1) {
      const slot = token.charCodeAt(i) % 8;
      vector[slot] = (vector[slot] ?? 0) + 1;
    }
  }
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vector.map((v) => v / norm);
}

function serviceWith(options: {
  embeddings?: EmbeddingsClient;
  config?: Record<string, unknown>;
  repository?: MemoryRagDocumentRepository;
} = {}): { service: RagService; repository: MemoryRagDocumentRepository; embeddings: EmbeddingsClient } {
  const repository = options.repository ?? new MemoryRagDocumentRepository();
  const embeddings = options.embeddings ?? fakeEmbedder();
  const service = new RagService(
    repository as never,
    new UlidGenerator(),
    embeddings,
    fakeConfig(options.config),
  );
  return { service, repository, embeddings };
}

describe("RagService — disabled mode", () => {
  it("refuses every mutation and every query when disabled", async () => {
    const { service } = serviceWith({ config: { RAG_ENABLED: false } });

    await expect(
      service.ingest({ organizationId: "org", title: "x", content: "y" }),
    ).rejects.toMatchObject({ code: "dependency_unavailable" });
    await expect(service.list("org")).rejects.toMatchObject({ code: "dependency_unavailable" });
    await expect(service.search("org", "query")).rejects.toMatchObject({ code: "dependency_unavailable" });
  });
});

describe("RagService — ingestion", () => {
  it("normalises, chunks, embeds and marks the document ready in a single turn", async () => {
    const { service, repository } = serviceWith();
    const body = "Procedimento de reembolso\n\n".padEnd(1_200, "a");

    const outcome = await service.ingest({
      organizationId: "org_a",
      title: "Procedimento",
      content: body,
    });

    expect(outcome.created).toBe(true);
    expect(outcome.chunkCount).toBeGreaterThan(0);
    const persisted = await repository.find("org_a", outcome.document.id);
    expect(persisted?.status).toBe("ready");
    expect(persisted?.chunkCount).toBe(outcome.chunkCount);
  });

  it("short-circuits an identical re-upload instead of re-embedding", async () => {
    const embeddings = fakeEmbedder();
    const embedSpy = vi.spyOn(embeddings, "embed");
    const { service } = serviceWith({ embeddings });

    const first = await service.ingest({
      organizationId: "org_a",
      title: "SOP",
      content: "Mesmo conteúdo exactamente o mesmo",
    });
    const second = await service.ingest({
      organizationId: "org_a",
      title: "SOP (reupload)",
      content: "Mesmo conteúdo exactamente o mesmo",
    });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.chunkCount).toBe(first.chunkCount);
    expect(embedSpy).toHaveBeenCalledTimes(1);
  });

  it("re-embeds when the embedding model has changed since the previous upload", async () => {
    const repository = new MemoryRagDocumentRepository();
    const first = serviceWith({ repository, embeddings: fakeEmbedder("model-v1") });
    await first.service.ingest({
      organizationId: "org_a",
      title: "SOP",
      content: "Texto que vai mudar de modelo",
    });

    const secondEmbeddings = fakeEmbedder("model-v2");
    const embedSpy = vi.spyOn(secondEmbeddings, "embed");
    const second = serviceWith({ repository, embeddings: secondEmbeddings });

    const outcome = await second.service.ingest({
      organizationId: "org_a",
      title: "SOP",
      content: "Texto que vai mudar de modelo",
    });

    expect(outcome.created).toBe(false);
    // Even though the hash matched, the model changed, so re-embedding must
    // happen — otherwise the retrieval query (which filters on
    // `embeddingModel`) would hide the whole document until a manual
    // reindex.
    expect(embedSpy).toHaveBeenCalledTimes(1);
    const persisted = await repository.find("org_a", outcome.document.id);
    expect(persisted?.embeddingModel).toBe("model-v2");
  });

  it("rejects an empty document with validation_failed, never an opaque 500", async () => {
    const { service } = serviceWith();
    await expect(
      service.ingest({ organizationId: "org", title: "x", content: "   \n\n  " }),
    ).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("marks the document FAILED when embedding throws, so it is visible to the operator", async () => {
    const embeddings = fakeEmbedder();
    vi.spyOn(embeddings, "embed").mockRejectedValue(
      AppError.dependencyUnavailable("Ollama is down"),
    );
    const { service, repository } = serviceWith({ embeddings });

    await expect(
      service.ingest({ organizationId: "org_a", title: "SOP", content: "não importa" }),
    ).rejects.toMatchObject({ code: "dependency_unavailable" });

    const [document] = await repository.list({ organizationId: "org_a", limit: 10 });
    expect(document?.status).toBe("failed");
    expect(document?.statusDetail).toContain("Ollama");
  });

  it("rejects a body larger than RAG_MAX_DOCUMENT_BYTES", async () => {
    const { service } = serviceWith({ config: { RAG_MAX_DOCUMENT_BYTES: 100 } });
    await expect(
      service.ingest({
        organizationId: "org_a",
        title: "oversize",
        content: "x".repeat(200),
      }),
    ).rejects.toMatchObject({ code: "payload_too_large" });
  });
});

describe("RagService — isolation", () => {
  it("keeps two tenants' indexes completely separate even for identical content", async () => {
    const { service } = serviceWith();

    const alpha = await service.ingest({
      organizationId: "org_alpha",
      title: "SOP",
      content: "Mesma política em ambas as organizações",
    });
    const beta = await service.ingest({
      organizationId: "org_beta",
      title: "SOP",
      content: "Mesma política em ambas as organizações",
    });

    expect(alpha.document.id).not.toBe(beta.document.id);

    // Search run from Alpha must never surface Beta's chunks, even though
    // every chunk-level predicate matches by content.
    const results = await service.search("org_alpha", "política");
    for (const hit of results.hits) {
      expect(hit.documentId).toBe(alpha.document.id);
    }
    expect(await service.list("org_beta")).toHaveLength(1);
    expect(await service.list("org_alpha")).toHaveLength(1);
  });

  it("deleting a document in one tenant does not affect the other", async () => {
    const { service } = serviceWith();
    const alpha = await service.ingest({
      organizationId: "org_alpha",
      title: "SOP",
      content: "conteúdo partilhado",
    });
    const beta = await service.ingest({
      organizationId: "org_beta",
      title: "SOP",
      content: "conteúdo partilhado",
    });

    await service.delete("org_alpha", alpha.document.id);

    expect(await service.list("org_alpha")).toHaveLength(0);
    const betaDocs = await service.list("org_beta");
    expect(betaDocs).toHaveLength(1);
    expect(betaDocs[0]?.id).toBe(beta.document.id);
  });

  it("search refuses to return chunks whose embedding model does not match the query model", async () => {
    const repository = new MemoryRagDocumentRepository();
    const legacy = serviceWith({ repository, embeddings: fakeEmbedder("model-v1") });
    await legacy.service.ingest({
      organizationId: "org_a",
      title: "SOP",
      content: "política antiga",
    });

    // Fresh service with the new model: the legacy chunks must stay hidden
    // until a reindex, otherwise retrieval would mix two different vector
    // spaces and return nonsense distances.
    const fresh = serviceWith({ repository, embeddings: fakeEmbedder("model-v2") });
    const results = await fresh.service.search("org_a", "política");
    expect(results.hits).toHaveLength(0);
  });
});

describe("RagService — search", () => {
  it("returns ranked hits with a weighted score and the model that produced them", async () => {
    const { service } = serviceWith();
    await service.ingest({
      organizationId: "org_a",
      title: "Reembolsos",
      content: "O procedimento de reembolso exige aprovação do gestor regional.",
    });
    await service.ingest({
      organizationId: "org_a",
      title: "Férias",
      content: "O procedimento de férias requer 30 dias de antecedência.",
    });

    const outcome = await service.search("org_a", "reembolso");
    expect(outcome.model).toBe("fake-embed");
    expect(outcome.hits.length).toBeGreaterThanOrEqual(1);
    // Lexical overlap on "reembolso" must put Reembolsos first regardless of
    // vector score vagaries.
    expect(outcome.hits[0]!.title).toBe("Reembolsos");
    for (const hit of outcome.hits) {
      expect(hit.score).toBeGreaterThanOrEqual(0);
      expect(hit.score).toBeLessThanOrEqual(1);
    }
  });

  it("rejects an empty query rather than returning an arbitrary ranking", async () => {
    const { service } = serviceWith();
    await expect(service.search("org_a", "  \n ")).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("falls back to lexical-only retrieval without calling the embedder", async () => {
    const embeddings = fakeEmbedder();
    const embedSpy = vi.spyOn(embeddings, "embed");
    const { service } = serviceWith({ embeddings });
    await service.ingest({
      organizationId: "org_a",
      title: "Política de Refund",
      content: "Reembolsos acima de 100 euros exigem aprovação do supervisor.",
    });
    embedSpy.mockClear();
    embedSpy.mockRejectedValue(AppError.dependencyUnavailable("embeddings runtime down"));

    const outcome = await service.search("org_a", "reembolsos supervisor", { lexicalOnly: true });
    expect(embedSpy).not.toHaveBeenCalled();
    expect(outcome.hits.length).toBeGreaterThanOrEqual(1);
    expect(outcome.hits[0]!.title).toBe("Política de Refund");
    expect(outcome.hits[0]!.lexicalScore).toBeGreaterThan(0);
  });
});

describe("RagService — reindex", () => {
  it("replaces vectors when the model changes, re-using the same hash short-circuit otherwise", async () => {
    const repository = new MemoryRagDocumentRepository();
    const first = serviceWith({ repository, embeddings: fakeEmbedder("model-v1") });
    const original = await first.service.ingest({
      organizationId: "org_a",
      title: "SOP",
      content: "Procedimento operacional padrão",
    });

    const secondEmbeddings = fakeEmbedder("model-v2");
    const embedSpy = vi.spyOn(secondEmbeddings, "embed");
    const second = serviceWith({ repository, embeddings: secondEmbeddings });

    const outcome = await second.service.reindex(
      "org_a",
      original.document.id,
      "Procedimento operacional padrão",
    );

    expect(embedSpy).toHaveBeenCalledTimes(1);
    const refreshed = await repository.find("org_a", outcome.document.id);
    expect(refreshed?.embeddingModel).toBe("model-v2");
  });
});
