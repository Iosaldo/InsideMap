import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { AppError } from "../../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../../common/http/envelope";
import { RequireScopes } from "../../auth/decorators";
import {
  Tenant,
  type AuthenticatedRequest,
  type TenantContext,
} from "../../auth/tenant-context";
import { RagService, type IngestionOutcome, type SearchOutcome } from "./rag.service";
import { AiRateLimitGuard } from "../governance/ai-rate-limit.guard";
import type { RagDocumentSource } from "../../../ports";

/**
 * HTTP surface for the RAG knowledge base.
 *
 * Writes (ingest/reindex/delete) require the signals:write scope — the chat
 * assistant can read the corpus with signals:read, but curating it is an
 * authored action that must survive the same review as acknowledging a
 * signal. Reads (list, search) are open to any signals:read caller so the
 * console can show the state of the index without extra credentials.
 *
 * The search endpoint lives under /ai/rag/search rather than being folded
 * into /ai/chat so a developer can validate retrieval quality independently
 * of the generation path, which is the only way to tell whether a bad
 * answer is the retriever's fault or the model's.
 */

const INGEST_MAX_TITLE_LEN = 300;
const INGEST_MAX_URI_LEN = 2_000;
const INGEST_MAX_TAG_LEN = 60;
const INGEST_MAX_TAGS = 20;

const ingestSchema = z.object({
  title: z.string().trim().min(1).max(INGEST_MAX_TITLE_LEN),
  content: z.string().min(1),
  mimeType: z.string().trim().min(1).max(100).optional(),
  sourceUri: z.string().trim().min(1).max(INGEST_MAX_URI_LEN).optional(),
  tags: z.array(z.string().trim().min(1).max(INGEST_MAX_TAG_LEN)).max(INGEST_MAX_TAGS).optional(),
});

const reindexSchema = z.object({
  content: z.string().min(1),
});

const searchSchema = z.object({
  q: z.string().trim().min(1).max(1_000),
  topK: z.coerce.number().int().min(1).max(20).optional(),
});

interface IngestResponse {
  document: RagDocumentSource;
  created: boolean;
  chunkCount: number;
}

@ApiTags("ai")
@Controller("ai/rag")
@UseGuards(AiRateLimitGuard)
export class RagController {
  constructor(private readonly rag: RagService) {}

  @Get("health")
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "Status of the RAG embedding runtime and index",
    description:
      "Returns `enabled`, `available`, which embedding model is configured, " +
      "and the dimension the schema expects. Never 500s: an unreachable " +
      "runtime is reported as `available:false` with a reason, so a console " +
      "can show a clear 'knowledge base offline' state.",
  })
  async health(
    @Tenant() _tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Awaited<ReturnType<RagService["health"]>>>> {
    return success(await this.rag.health(), meta(request));
  }

  @Post("documents")
  @HttpCode(201)
  @RequireScopes("signals:write")
  @ApiOperation({
    summary: "Ingest a document into the knowledge base",
    description:
      "Idempotent on `(organizationId, SHA-256(content))`: re-uploading the " +
      "same text under the same tenant returns the existing document without " +
      "re-embedding. Document content is normalised (line endings, trailing " +
      "whitespace, blank-line runs) before hashing so trivial reformats " +
      "collapse too.",
  })
  @ApiResponse({ status: 503, description: "RAG disabled or embedding runtime unreachable." })
  @ApiResponse({ status: 413, description: "Document exceeds RAG_MAX_DOCUMENT_BYTES." })
  async ingest(
    @Tenant() tenant: TenantContext,
    @Body() rawBody: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IngestResponse>> {
    const parsed = ingestSchema.safeParse(rawBody);
    if (!parsed.success) throw badRequest(parsed.error);

    const outcome = await this.rag.ingest({
      organizationId: tenant.organizationId,
      title: parsed.data.title,
      content: parsed.data.content,
      ...(parsed.data.mimeType !== undefined ? { mimeType: parsed.data.mimeType } : {}),
      ...(parsed.data.sourceUri !== undefined ? { sourceUri: parsed.data.sourceUri } : {}),
      ...(parsed.data.tags !== undefined ? { tags: parsed.data.tags } : {}),
    });

    return success(toIngestResponse(outcome), meta(request));
  }

  @Get("documents")
  @RequireScopes("signals:read")
  @ApiOperation({ summary: "List indexed documents for this tenant" })
  async list(
    @Tenant() tenant: TenantContext,
    @Query("limit") rawLimit: string | undefined,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<RagDocumentSource[]>> {
    const limit = Math.max(1, Math.min(200, Number(rawLimit ?? 50) || 50));
    const documents = await this.rag.list(tenant.organizationId, limit);
    return success(documents, {
      ...meta(request),
      pagination: { nextCursor: null, hasMore: documents.length === limit, limit },
    });
  }

  @Get("documents/:id")
  @RequireScopes("signals:read")
  @ApiOperation({ summary: "Fetch one indexed document" })
  @ApiResponse({ status: 404, description: "No document with that id in this organisation." })
  async get(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<RagDocumentSource>> {
    return success(await this.rag.get(tenant.organizationId, id), meta(request));
  }

  @Delete("documents/:id")
  @HttpCode(204)
  @RequireScopes("signals:write")
  @ApiOperation({
    summary: "Delete a document and all its chunks",
    description:
      "Cascades to every embedding chunk. There is no soft-delete — a " +
      "'retired' SOP that stays searchable is exactly the kind of silent " +
      "citation of outdated policy this layer exists to prevent.",
  })
  async delete(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
  ): Promise<void> {
    await this.rag.delete(tenant.organizationId, id);
  }

  @Post("documents/:id/reindex")
  @RequireScopes("signals:write")
  @ApiOperation({
    summary: "Re-embed a document under the currently configured model",
    description:
      "Required after swapping EMBEDDING_MODEL — stored vectors are in the old " +
      "model's space and will be invisible to retrieval until re-indexed. The " +
      "source text is not stored, so the caller must supply it again; a Phase-3 " +
      "blob store would remove that requirement.",
  })
  async reindex(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() rawBody: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IngestResponse>> {
    const parsed = reindexSchema.safeParse(rawBody);
    if (!parsed.success) throw badRequest(parsed.error);

    const outcome = await this.rag.reindex(tenant.organizationId, id, parsed.data.content);
    return success(toIngestResponse(outcome), meta(request));
  }

  @Get("search")
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "Hybrid vector + keyword retrieval over this tenant's documents",
    description:
      "Combines pgvector cosine similarity with full-text ts_rank_cd scoring, " +
      "weighted by RAG_HYBRID_VECTOR_WEIGHT. Only returns chunks embedded with " +
      "the currently configured model — stale rows are hidden automatically.",
  })
  async search(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<SearchOutcome>> {
    const parsed = searchSchema.safeParse(rawQuery);
    if (!parsed.success) throw badRequest(parsed.error);

    const outcome = await this.rag.search(tenant.organizationId, parsed.data.q, {
      ...(parsed.data.topK !== undefined ? { topK: parsed.data.topK } : {}),
    });
    return success(outcome, meta(request));
  }
}

function toIngestResponse(outcome: IngestionOutcome): IngestResponse {
  return {
    document: outcome.document,
    created: outcome.created,
    chunkCount: outcome.chunkCount,
  };
}

function badRequest(error: z.ZodError): AppError {
  return AppError.validation(
    "Invalid payload",
    error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
  );
}

function meta(request: AuthenticatedRequest) {
  return {
    requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
    generatedAt: Date.now(),
  };
}
