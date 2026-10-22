import { Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error";
import { AppConfigService } from "../../../config/config.service";
import { assertLocalLlmRuntimeUrl } from "../governance/runtime-policy";

/**
 * Thin client for the `/v1/embeddings` endpoint of the local OpenAI-compatible
 * runtime (Ollama in development, Text Embeddings Inference or vLLM in
 * production).
 *
 * Shares the plumbing design decisions of `LlmClient` from Phase 1 — native
 * fetch, no new npm dependencies, bounded timeouts, every failure surfaced as
 * `AppError.dependencyUnavailable` so a dead runtime fails fast instead of
 * stalling the ingestion pipeline — but kept as a separate class because the
 * embedding model is configured independently of the chat model and may run
 * on a dedicated server (TEI) once the corpus grows.
 */

export interface EmbedRequest {
  /** Already-normalised text — the client does not re-chunk or clean. */
  inputs: readonly string[];
  signal?: AbortSignal;
}

export interface EmbedResult {
  /** Dense vectors, one per input, in the same order. */
  vectors: number[][];
  model: string;
  /** The dimension of the returned vectors. */
  dim: number;
}

@Injectable()
export class EmbeddingsClient {
  private readonly logger = new Logger(EmbeddingsClient.name);
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly enabled: boolean;
  private readonly expectedDim: number;
  private readonly batchSize: number;

  constructor(config: AppConfigService) {
    this.enabled = config.get("RAG_ENABLED");
    this.baseUrl = stripTrailingSlash(config.get("LLM_BASE_URL"));
    this.apiKey = config.get("LLM_API_KEY");
    this.model = config.get("EMBEDDING_MODEL");
    this.timeoutMs = config.get("LLM_REQUEST_TIMEOUT_MS");
    this.expectedDim = config.get("EMBEDDING_DIM");
    this.batchSize = config.get("RAG_EMBED_BATCH_SIZE");
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  modelName(): string {
    return this.model;
  }

  expectedDimension(): number {
    return this.expectedDim;
  }

  /**
   * Embeds a batch of inputs, chunking into the configured HTTP batch size.
   *
   * Rejects a mismatch between the model's returned dimension and the
   * schema's expected dimension — storing a different-sized vector would
   * either throw at the Postgres cast or silently truncate, both worse than
   * refusing the ingestion with a clear reason the operator can act on.
   */
  async embed(request: EmbedRequest): Promise<EmbedResult> {
    this.ensureEnabled();

    if (request.inputs.length === 0) {
      return { vectors: [], model: this.model, dim: this.expectedDim };
    }

    const vectors: number[][] = [];
    for (let i = 0; i < request.inputs.length; i += this.batchSize) {
      const batch = request.inputs.slice(i, i + this.batchSize);
      const batchVectors = await this.callRuntime(batch, request.signal);
      for (const vector of batchVectors) {
        if (vector.length !== this.expectedDim) {
          throw AppError.dependencyUnavailable(
            `Embedding model '${this.model}' returned ${vector.length}-dim vectors, ` +
              `but EMBEDDING_DIM is ${this.expectedDim}. Change the model, or migrate ` +
              `the vector column to the new dimension and re-index.`,
          );
        }
        vectors.push(vector);
      }
    }

    return { vectors, model: this.model, dim: this.expectedDim };
  }

  /** Short, quiet probe used by the health endpoint. Never throws. */
  async probe(): Promise<{ available: boolean; model: string; dim: number; detail?: string }> {
    if (!this.enabled) {
      return { available: false, model: this.model, dim: this.expectedDim, detail: "RAG_ENABLED is false" };
    }

    try {
      assertLocalLlmRuntimeUrl(this.baseUrl);
    } catch (error) {
      return {
        available: false,
        model: this.model,
        dim: this.expectedDim,
        detail: error instanceof AppError ? (error.detail ?? error.message) : String(error),
      };
    }

    try {
      // One tiny input through the actual embedding path — any lighter check
      // (e.g. GET /v1/models) can report success while the model itself has
      // not been pulled yet, which is the exact "silent half-configured"
      // state Phase 1's probe pattern was written to avoid.
      const result = await this.callRuntime(["ping"], undefined, 3_000);
      const dim = result[0]?.length ?? 0;
      return { available: dim > 0, model: this.model, dim };
    } catch (error) {
      return {
        available: false,
        model: this.model,
        dim: this.expectedDim,
        detail: error instanceof AppError ? (error.detail ?? error.message) : errorMessage(error),
      };
    }
  }

  private ensureEnabled(): void {
    if (!this.enabled) {
      throw AppError.dependencyUnavailable(
        "RAG is disabled. Set RAG_ENABLED=true and ensure EMBEDDING_MODEL is pulled on the LLM runtime.",
      );
    }
    assertLocalLlmRuntimeUrl(this.baseUrl);
  }

  private async callRuntime(
    inputs: readonly string[],
    signal?: AbortSignal,
    overrideTimeoutMs?: number,
  ): Promise<number[][]> {
    const url = `${this.baseUrl}/embeddings`;
    const timeoutMs = overrideTimeoutMs ?? this.timeoutMs;
    const response = await this.fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({ model: this.model, input: [...inputs] }),
        signal,
      },
      timeoutMs,
    );

    if (!response.ok) {
      const text = await safeText(response);
      throw AppError.dependencyUnavailable(
        `Embeddings runtime returned HTTP ${response.status}: ${truncate(text, 300)}`,
      );
    }

    const payload = (await parseJson(response, this.logger)) as EmbeddingsPayload;
    const data = payload.data ?? [];
    if (data.length !== inputs.length) {
      throw AppError.dependencyUnavailable(
        `Embeddings runtime returned ${data.length} vectors for ${inputs.length} inputs`,
      );
    }

    return data.map((row, i) => {
      if (!Array.isArray(row.embedding)) {
        throw AppError.dependencyUnavailable(
          `Embeddings runtime returned a non-array embedding at index ${i}`,
        );
      }
      return row.embedding;
    });
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = init.signal
      ? AbortSignal.any([controller.signal, init.signal as AbortSignal])
      : controller.signal;

    try {
      return await fetch(url, { ...init, signal });
    } catch (error) {
      if (controller.signal.aborted) {
        throw AppError.dependencyUnavailable(
          `Embeddings runtime did not respond within ${timeoutMs} ms (${url})`,
        );
      }
      throw AppError.dependencyUnavailable(
        `Embeddings runtime unreachable at ${url}: ${errorMessage(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

interface EmbeddingsPayload {
  data?: Array<{ embedding?: number[] }>;
  model?: string;
}

function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

async function parseJson(response: Response, logger: Logger): Promise<EmbeddingsPayload> {
  try {
    return (await response.json()) as EmbeddingsPayload;
  } catch (error) {
    logger.error(`Embeddings runtime returned unparseable JSON: ${errorMessage(error)}`);
    throw AppError.dependencyUnavailable("Embeddings runtime returned a non-JSON response");
  }
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "<unreadable body>";
  }
}

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
