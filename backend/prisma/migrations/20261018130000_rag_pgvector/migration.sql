-- RAG (Phase 2 of the local-AI plan): pgvector tables for operator-provided
-- documents (SOPs, runbooks, policies) that the chat assistant cites instead
-- of inventing answers.
--
-- Two tables, both tenant-scoped on `organizationId` from the first index.
-- `rag_document_chunks` carries the embedding and a precomputed `tsvector`
-- for hybrid retrieval; the service layer combines the two scores in a
-- single query so no row ever leaves the database unfiltered.

-- CreateExtension
--
-- pgvector is maintained by the extension — the supported pattern on managed
-- Postgres (Supabase, RDS) is to create it idempotently rather than require
-- it to exist. `IF NOT EXISTS` also makes the migration safe to re-apply
-- against a database that was provisioned with the extension pre-installed.
CREATE EXTENSION IF NOT EXISTS "vector";

-- CreateEnum
CREATE TYPE "RagDocumentStatus" AS ENUM ('PENDING', 'PROCESSING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "rag_document_sources" (
    "id"             TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "title"          TEXT NOT NULL,
    "mimeType"       TEXT NOT NULL DEFAULT 'text/plain',
    "byteSize"       INTEGER NOT NULL,
    "sourceUri"      TEXT,
    "contentHash"    TEXT NOT NULL,
    "chunkCount"     INTEGER NOT NULL DEFAULT 0,
    "embeddingModel" TEXT NOT NULL,
    "embeddingDim"   INTEGER NOT NULL,
    "status"         "RagDocumentStatus" NOT NULL DEFAULT 'PENDING',
    "statusDetail"   TEXT,
    "tags"           TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"      TIMESTAMP(3) NOT NULL,
    "indexedAt"      BIGINT,

    CONSTRAINT "rag_document_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
--
-- `embedding` is declared with the fixed dimension that matches EMBEDDING_DIM.
-- Changing it means a schema migration + full re-index: the vector space
-- itself changes, not just the stored values.
--
-- `tsv` is populated by the trigger below, not by application code — the
-- Prisma client would have to escape the regconfig casting dance by hand on
-- every insert otherwise, and getting it wrong once silently fills the index
-- with the wrong language's lemmas.
CREATE TABLE "rag_document_chunks" (
    "id"             TEXT NOT NULL,
    "documentId"     TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "chunkIndex"     INTEGER NOT NULL,
    "content"        TEXT NOT NULL,
    "tokenCount"     INTEGER,
    "embedding"      vector(1024),
    "embeddingModel" TEXT NOT NULL,
    "tsv"            tsvector,
    "metadata"       JSONB NOT NULL DEFAULT '{}',
    "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rag_document_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (sources)
CREATE UNIQUE INDEX "rag_docs_org_hash" ON "rag_document_sources"("organizationId", "contentHash");
CREATE INDEX "rag_docs_org_status" ON "rag_document_sources"("organizationId", "status");
CREATE INDEX "rag_docs_org_created" ON "rag_document_sources"("organizationId", "createdAt");

-- CreateIndex (chunks)
CREATE INDEX "rag_chunks_org_doc_idx" ON "rag_document_chunks"("organizationId", "documentId", "chunkIndex");
CREATE INDEX "rag_chunks_doc_idx" ON "rag_document_chunks"("documentId", "chunkIndex");

-- CreateIndex (vector)
--
-- HNSW with the `vector_cosine_ops` opclass: cosine distance via `<=>` is
-- what the retrieval query uses, so the index has to match. `m=16` and
-- `ef_construction=64` are the pgvector defaults — raising them trades
-- insert speed for recall and should be considered once the corpus grows
-- past ~100k chunks; at the scale of a Phase 2 pilot the defaults are fine.
CREATE INDEX "rag_chunks_embedding_hnsw"
  ON "rag_document_chunks"
  USING hnsw ("embedding" vector_cosine_ops);

-- CreateIndex (full-text search)
CREATE INDEX "rag_chunks_tsv_gin" ON "rag_document_chunks" USING gin ("tsv");

-- Trigger: keep `tsv` in sync with `content`.
--
-- `simple` dictionary rather than any specific language — the embedding
-- model already captures semantic meaning in pt-PT and English alike, and
-- `simple` avoids stemming the wrong language's words. The hybrid retrieval
-- query weights the FTS score below the vector score, so this is a tie
-- breaker, not the primary matcher.
CREATE FUNCTION "rag_document_chunks_tsv_refresh"() RETURNS trigger AS $$
BEGIN
  NEW."tsv" := to_tsvector('simple', coalesce(NEW."content", ''));
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE TRIGGER "rag_document_chunks_tsv_refresh"
  BEFORE INSERT OR UPDATE OF "content"
  ON "rag_document_chunks"
  FOR EACH ROW
  EXECUTE FUNCTION "rag_document_chunks_tsv_refresh"();

-- AddForeignKey
ALTER TABLE "rag_document_sources"
  ADD CONSTRAINT "rag_document_sources_organizationId_fkey"
  FOREIGN KEY ("organizationId")
  REFERENCES "organizations"("id")
  ON DELETE CASCADE
  ON UPDATE CASCADE;

-- AddForeignKey
--
-- `ON DELETE CASCADE` on both edges: removing a tenant removes their
-- documents (via the organizations FK above) and removing a document
-- removes its chunks. Any other policy would leave orphaned vectors that
-- the retrieval query would happily serve back.
ALTER TABLE "rag_document_chunks"
  ADD CONSTRAINT "rag_document_chunks_documentId_fkey"
  FOREIGN KEY ("documentId")
  REFERENCES "rag_document_sources"("id")
  ON DELETE CASCADE
  ON UPDATE CASCADE;
