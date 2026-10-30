import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error";
import { AppConfigService } from "../../../config/config.service";
import {
  ID_GENERATOR,
  RAG_DOCUMENT_REPOSITORY,
  type IdGenerator,
  type RagDocumentRepository,
  type RagDocumentSource,
  type RagSearchHit,
} from "../../../ports";
import { EmbeddingsClient } from "./embeddings.client";
import { chunkText, contentHash, normaliseContent } from "./text";

/**
 * The RAG orchestrator — upload, re-index, delete, and search.
 *
 * Collects three concerns that would otherwise live in the controller: text
 * normalisation, call-sequencing against the embeddings runtime, and the
 * atomicity of the chunk replacement. Keeping them here means the HTTP
 * surface is a thin shell and the memory adapter can be exercised end-to-end
 * without a real Postgres.
 *
 * Every operation is strictly tenant-scoped at the service boundary. The
 * caller never passes an organisation id as an argument alongside their
 * tenant context — it comes from the authenticated principal in the
 * controller and is threaded through every repository call.
 */

export interface IngestionInput {
  organizationId: string;
  title: string;
  content: string;
  mimeType?: string;
  sourceUri?: string | null;
  tags?: readonly string[];
}

export interface IngestionOutcome {
  document: RagDocumentSource;
  /** False when the same text had been uploaded before (hash collision). */
  created: boolean;
  /** How many chunks were produced and embedded on this run. */
  chunkCount: number;
}

export interface SearchOutcome {
  model: string;
  hits: RagSearchHit[];
  /** Short label the UI can show above the citation list. */
  queryEcho: string;
}

@Injectable()
export class RagService {
  private readonly logger = new Logger(RagService.name);
  private readonly chunkSize: number;
  private readonly overlap: number;
  private readonly topKDefault: number;
  private readonly vectorWeight: number;
  private readonly maxBytes: number;

  constructor(
    @Inject(RAG_DOCUMENT_REPOSITORY) private readonly repository: RagDocumentRepository,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly embeddings: EmbeddingsClient,
    private readonly config: AppConfigService,
  ) {
    this.chunkSize = config.get("RAG_CHUNK_SIZE_CHARS");
    this.overlap = config.get("RAG_CHUNK_OVERLAP_CHARS");
    this.topKDefault = config.get("RAG_SEARCH_TOP_K");
    this.vectorWeight = config.get("RAG_HYBRID_VECTOR_WEIGHT");
    this.maxBytes = config.get("RAG_MAX_DOCUMENT_BYTES");
  }

  isEnabled(): boolean {
    return this.config.get("RAG_ENABLED");
  }

  async health(): Promise<{
    enabled: boolean;
    available: boolean;
    model: string;
    dim: number;
    detail?: string;
  }> {
    const probe = await this.embeddings.probe();
    return { enabled: this.isEnabled(), ...probe };
  }

  /**
   * Ingests a document end-to-end: normalise → hash → upsert source → chunk
   * → embed → replace chunks → mark ready.
   *
   * On an idempotent re-upload with the same model, the chunks are left in
   * place and `created=false` is returned — no round-trip to the embedding
   * runtime at all. When the model has changed, the chunks are replaced:
   * stale vectors are the exact failure mode `embeddingModel` was carried on
   * each row to detect.
   */
  async ingest(input: IngestionInput): Promise<IngestionOutcome> {
    this.ensureEnabled();

    const normalised = normaliseContent(input.content);
    if (normalised.length === 0) {
      throw AppError.validation(
        "Document is empty after normalisation",
        "RAG requires at least one non-whitespace character to index.",
      );
    }

    const byteSize = Buffer.byteLength(normalised, "utf8");
    if (byteSize > this.maxBytes) {
      throw AppError.payloadTooLarge(this.maxBytes);
    }

    const hash = contentHash(normalised);
    const draft = {
      id: this.ids.generate("doc"),
      organizationId: input.organizationId,
      title: input.title.trim(),
      mimeType: input.mimeType ?? "text/plain",
      byteSize,
      sourceUri: input.sourceUri ?? null,
      contentHash: hash,
      embeddingModel: this.embeddings.modelName(),
      embeddingDim: this.embeddings.expectedDimension(),
      tags: input.tags ? [...input.tags] : [],
    };

    const outcome = await this.repository.upsertSource(draft);
    const document = outcome.document;

    // Skip embedding when the document is already indexed with the same
    // model — the chunks are still valid and re-embedding would duplicate
    // the GPU cost for zero information gain.
    if (!outcome.created && document.embeddingModel === this.embeddings.modelName() && document.status === "ready") {
      return { document, created: false, chunkCount: document.chunkCount };
    }

    await this.repository.markStatus(input.organizationId, document.id, "processing");

    try {
      const chunks = chunkText(normalised, { chunkSize: this.chunkSize, overlap: this.overlap });
      if (chunks.length === 0) {
        throw AppError.validation("Document produced zero chunks after normalisation");
      }

      const result = await this.embeddings.embed({ inputs: chunks.map((c) => c.content) });

      await this.repository.replaceChunks(
        input.organizationId,
        document.id,
        chunks.map((chunk, i) => ({
          id: this.ids.generate("chk"),
          documentId: document.id,
          organizationId: input.organizationId,
          chunkIndex: chunk.index,
          content: chunk.content,
          tokenCount: chunk.tokenCount,
          embedding: result.vectors[i]!,
          embeddingModel: result.model,
          metadata: { start: chunk.start, end: chunk.end },
        })),
      );

      await this.repository.markStatus(input.organizationId, document.id, "ready");

      // Re-fetch so the caller sees the updated chunkCount and indexedAt
      // the markStatus set — a single round trip is cheap and avoids the
      // service inferring state the repository is authoritative for.
      const refreshed = await this.repository.find(input.organizationId, document.id);
      return {
        document: refreshed ?? document,
        created: outcome.created,
        chunkCount: chunks.length,
      };
    } catch (error) {
      // Mark the document failed before re-throwing: an operator looking at
      // the UI needs to see "something went wrong" rather than a row stuck
      // in PROCESSING forever. AppError's `.detail` carries the operator-
      // facing reason; `.message` is the generic HTTP-friendly summary and
      // would strip away the useful context.
      const detail = describeFailure(error);
      await this.repository.markStatus(input.organizationId, document.id, "failed", detail);
      throw error;
    }
  }

  async list(organizationId: string, limit = 50): Promise<RagDocumentSource[]> {
    this.ensureEnabled();
    return this.repository.list({ organizationId, limit });
  }

  async get(organizationId: string, id: string): Promise<RagDocumentSource> {
    this.ensureEnabled();
    const document = await this.repository.find(organizationId, id);
    if (!document) throw AppError.notFound("rag_document");
    return document;
  }

  async delete(organizationId: string, id: string): Promise<void> {
    this.ensureEnabled();
    const removed = await this.repository.delete(organizationId, id);
    if (!removed) throw AppError.notFound("rag_document");
  }

  /**
   * Re-indexes an existing document under the currently-configured model.
   *
   * Useful after swapping the embedding model: the stored vectors are from
   * the old space and would be invisible to the new retrieval query (which
   * filters on `embeddingModel`), so without this method a model change
   * would effectively hide the whole corpus. The source row's text is not
   * stored, so re-indexing accepts the content again — a Phase-3 blob store
   * would remove that constraint.
   */
  async reindex(organizationId: string, id: string, content: string): Promise<IngestionOutcome> {
    this.ensureEnabled();
    const document = await this.repository.find(organizationId, id);
    if (!document) throw AppError.notFound("rag_document");

    // Idempotent-ingest will see the hash matches but notice the model has
    // changed and re-embed, exactly the behaviour we want. Re-use the same
    // code path rather than duplicating the chunk-and-embed sequence.
    return this.ingest({
      organizationId,
      title: document.title,
      mimeType: document.mimeType,
      sourceUri: document.sourceUri,
      tags: document.tags,
      content,
    });
  }

  async search(
    organizationId: string,
    text: string,
    options: { topK?: number; lexicalOnly?: boolean } = {},
  ): Promise<SearchOutcome> {
    this.ensureEnabled();

    const trimmed = text.trim();
    if (trimmed.length === 0) {
      throw AppError.validation("Search query is empty");
    }

    const topK = Math.max(1, Math.min(20, options.topK ?? this.topKDefault));
    if (options.lexicalOnly) {
      return this.searchLexical(organizationId, trimmed, topK);
    }

    const result = await this.embeddings.embed({ inputs: [trimmed] });
    const vector = result.vectors[0];
    if (!vector) {
      throw AppError.dependencyUnavailable("Embeddings runtime returned no vector for the query");
    }

    const hits = await this.repository.search({
      organizationId,
      embedding: vector,
      text: trimmed,
      embeddingModel: result.model,
      topK,
      vectorWeight: this.vectorWeight,
    });

    return { model: result.model, hits, queryEcho: trimmed };
  }

  /**
   * Lexical-only retrieval used when the embedding runtime is down.
   *
   * Vector weight is 0; a dummy embedding of `EMBEDDING_DIM` satisfies the
   * repository contract without contacting the model. Chunks are still
   * filtered by the configured embedding model so we do not mix spaces.
   */
  private async searchLexical(
    organizationId: string,
    text: string,
    topK: number,
  ): Promise<SearchOutcome> {
    const model = this.config.get("EMBEDDING_MODEL");
    const dim = this.config.get("EMBEDDING_DIM");
    const dummy = new Array<number>(dim).fill(0);
    const hits = await this.repository.search({
      organizationId,
      embedding: dummy,
      text,
      embeddingModel: model,
      topK,
      vectorWeight: 0,
    });
    return { model, hits, queryEcho: text };
  }

  private ensureEnabled(): void {
    if (!this.isEnabled()) {
      throw AppError.dependencyUnavailable(
        "RAG is disabled. Set RAG_ENABLED=true and ensure EMBEDDING_MODEL is pulled on the LLM runtime.",
      );
    }
  }
}

function describeFailure(error: unknown): string {
  if (error instanceof AppError) return error.detail ?? error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
