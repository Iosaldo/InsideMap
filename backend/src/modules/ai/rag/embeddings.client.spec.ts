import { afterEach, describe, expect, it, vi } from "vitest";

import { AppError } from "../../../common/errors/app-error";
import type { AppConfigService } from "../../../config/config.service";
import { EmbeddingsClient } from "./embeddings.client";

/**
 * Mirrors the LLM client's test surface — timeouts, HTTP errors, probe
 * behaviour, disabled-mode — because the embeddings path has the same job
 * (surface a dead runtime fast, never hang) and the same consequence if it
 * fails (ingestion stalls indefinitely).
 */

interface EmbedConfig {
  RAG_ENABLED: boolean;
  LLM_BASE_URL: string;
  LLM_API_KEY: string;
  EMBEDDING_MODEL: string;
  EMBEDDING_DIM: number;
  LLM_REQUEST_TIMEOUT_MS: number;
  RAG_EMBED_BATCH_SIZE: number;
}

const BASE: EmbedConfig = {
  RAG_ENABLED: true,
  LLM_BASE_URL: "http://ollama.test/v1",
  LLM_API_KEY: "local",
  EMBEDDING_MODEL: "bge-m3",
  EMBEDDING_DIM: 4,
  LLM_REQUEST_TIMEOUT_MS: 5_000,
  RAG_EMBED_BATCH_SIZE: 2,
};

function fakeConfig(overrides: Partial<EmbedConfig> = {}): AppConfigService {
  const merged: EmbedConfig = { ...BASE, ...overrides };
  return { get: (key: keyof EmbedConfig) => merged[key] } as unknown as AppConfigService;
}

function okResponse(vectors: number[][], status = 200): Response {
  return new Response(
    JSON.stringify({
      model: "bge-m3",
      data: vectors.map((embedding) => ({ embedding })),
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("EmbeddingsClient — disabled mode", () => {
  it("refuses to embed when disabled and does not touch the network", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const client = new EmbeddingsClient(fakeConfig({ RAG_ENABLED: false }));

    await expect(client.embed({ inputs: ["x"] })).rejects.toMatchObject({
      code: "dependency_unavailable",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reports probe unavailable without network when disabled", async () => {
    const client = new EmbeddingsClient(fakeConfig({ RAG_ENABLED: false }));
    const probe = await client.probe();
    expect(probe.available).toBe(false);
    expect(probe.detail).toContain("RAG_ENABLED");
  });
});

describe("EmbeddingsClient — happy path", () => {
  it("returns one vector per input and the configured dimension", async () => {
    const vectors = [
      [0.1, 0.2, 0.3, 0.4],
      [0.5, 0.6, 0.7, 0.8],
    ];
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse(vectors)) as unknown as typeof fetch;

    const client = new EmbeddingsClient(fakeConfig());
    const result = await client.embed({ inputs: ["a", "b"] });

    expect(result.vectors).toEqual(vectors);
    expect(result.model).toBe("bge-m3");
    expect(result.dim).toBe(4);
  });

  it("chunks inputs into RAG_EMBED_BATCH_SIZE HTTP calls", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(okResponse([[1, 0, 0, 0], [0, 1, 0, 0]]))
      .mockResolvedValueOnce(okResponse([[0, 0, 1, 0]]));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = new EmbeddingsClient(fakeConfig({ RAG_EMBED_BATCH_SIZE: 2 }));
    const result = await client.embed({ inputs: ["x", "y", "z"] });

    expect(result.vectors).toHaveLength(3);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const firstBody = JSON.parse(String((fetchSpy.mock.calls[0]![1] as RequestInit).body));
    const secondBody = JSON.parse(String((fetchSpy.mock.calls[1]![1] as RequestInit).body));
    expect(firstBody.input).toEqual(["x", "y"]);
    expect(secondBody.input).toEqual(["z"]);
  });

  it("returns an empty result without calling the runtime for an empty batch", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const client = new EmbeddingsClient(fakeConfig());
    const result = await client.embed({ inputs: [] });
    expect(result.vectors).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("EmbeddingsClient — contract failures", () => {
  it("refuses a dimension mismatch so no mis-sized vector ever reaches the schema", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(okResponse([[0.1, 0.2, 0.3]])) as unknown as typeof fetch;
    const client = new EmbeddingsClient(fakeConfig({ EMBEDDING_DIM: 4 }));

    await expect(client.embed({ inputs: ["x"] })).rejects.toMatchObject({
      code: "dependency_unavailable",
    });
  });

  it("surfaces HTTP errors as dependency_unavailable with the runtime body in the detail", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response("model not pulled", { status: 404 })) as unknown as typeof fetch;
    const client = new EmbeddingsClient(fakeConfig());
    try {
      await client.embed({ inputs: ["x"] });
      throw new Error("expected to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).detail).toContain("model not pulled");
    }
  });

  it("rejects a response whose vector count does not match the request", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(okResponse([[1, 2, 3, 4]])) as unknown as typeof fetch;
    const client = new EmbeddingsClient(fakeConfig());
    await expect(client.embed({ inputs: ["a", "b"] })).rejects.toMatchObject({
      code: "dependency_unavailable",
    });
  });
});

describe("EmbeddingsClient — probe", () => {
  it("reports available when the runtime returns a vector of the right size", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(okResponse([[1, 2, 3, 4]])) as unknown as typeof fetch;
    const client = new EmbeddingsClient(fakeConfig());
    const probe = await client.probe();
    expect(probe.available).toBe(true);
    expect(probe.dim).toBe(4);
  });

  it("reports unavailable with the originating reason when the runtime fails", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED")) as unknown as typeof fetch;
    const client = new EmbeddingsClient(fakeConfig());
    const probe = await client.probe();
    expect(probe.available).toBe(false);
    expect(probe.detail).toContain("ECONNREFUSED");
  });
});
