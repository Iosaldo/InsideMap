# RAG Local no InsideMap — Fase 2

> Documento em português europeu (pt-PT). Implementa a **Fase 2** do plano
> `uploads/plano-ia-local-insidemap.md` (secção 6). Pré-requisito: a
> [Fase 1](./ai-local.md) tem de estar operacional (`LLM_ENABLED=true`).

Esta fase adiciona **Retrieval-Augmented Generation** ao InsideMap: o
assistente conversacional pode agora pesquisar documentação interna da
organização (SOPs, políticas, procedimentos, "lições aprendidas") e citar as
fontes, em vez de inventar respostas sobre conteúdo que o modelo nunca viu.

Nada muda para quem não ativar explicitamente — `RAG_ENABLED=false` por
omissão. A API continua a arrancar e a Fase 1 funciona na mesma.

---

## 1. Arquitetura (Fase 2)

```
┌──────────┐  "pergunte ao SOP"   ┌─────────────────────┐  POST /ai/chat (SSE)
│ Consola  │ ───────────────────▶ │ /ai/chat (Fase 1)   │
└──────────┘                      │  loop do agente     │
                                  │        │            │
                                  │        ▼            │
                                  │  searchKnowledgeBase│  (nova tool)
                                  │        │            │
                                  └────────┼────────────┘
                                           ▼
                             ┌────────────────────────────┐
                             │ RagService                 │
                             │  - normaliza + hash SHA-256│
                             │  - chunk 1600c / 200c      │
                             │  - embed /v1/embeddings    │
                             │  - search híbrido          │
                             └──┬──────────────────────┬──┘
                                │                      │
                                ▼                      ▼
                      ┌─────────────────────┐  ┌───────────────────┐
                      │ EmbeddingsClient    │  │ RagRepository     │
                      │  (OpenAI /v1/       │  │   Prisma (prod):  │
                      │   embeddings)       │  │     pgvector + FTS│
                      │  bge-m3, qwen3-     │  │   Memory (dev):   │
                      │  embedding, …       │  │     cosine in-proc│
                      └─────────────────────┘  └───────────────────┘
                                                    │
                                                    ▼
                                       ┌─────────────────────────┐
                                       │ Postgres 17 + pgvector  │
                                       │  rag_document_sources   │
                                       │  rag_document_chunks    │
                                       │   (vector(1024) + tsv)  │
                                       └─────────────────────────┘
```

**Componentes novos** (todos em `backend/src/modules/ai/rag/`):

| Ficheiro | Responsabilidade |
| --- | --- |
| `text.ts` | Normalização determinística + SHA-256 de conteúdo + chunker paragraph-aware (300–800 tokens com sobreposição). Zero dependências externas. |
| `embeddings.client.ts` | Cliente para `POST /v1/embeddings` (Ollama hoje, TEI/vLLM em produção). Mesma filosofia da Fase 1: `fetch` nativo, timeouts rígidos, erros como `AppError.dependencyUnavailable`. |
| `rag.service.ts` | Orquestração: `ingest`, `reindex`, `delete`, `search`. Garante idempotência por hash, deteta mudanças de modelo e marca documentos `FAILED` quando algo corre mal. |
| `rag.controller.ts` | HTTP: `/ai/rag/{health,documents,documents/:id,documents/:id/reindex,search}`. |

**Alterações a módulos existentes:**

- `ai.tools.ts` — regista a ferramenta `searchKnowledgeBase` quando `RAG_ENABLED=true`.
- `ai.service.ts` — adiciona ao system prompt as regras de citação em pt-PT.
- `prisma/schema.prisma` — ativa `postgresqlExtensions` + declara `extensions = [vector]` + adiciona `RagDocumentSource` e `RagDocumentChunk` com a coluna `embedding` como `Unsupported("vector(1024)")`.
- `prisma/migrations/20261018130000_rag_pgvector/migration.sql` — cria a extensão, as tabelas, os índices HNSW/GIN e o trigger que mantém o `tsvector` sincronizado.
- `prisma/migrations/20261028160000_rag_ml_row_level_security/migration.sql` — `FORCE RLS` + `tenant_isolation` em `rag_*` (e `ml_predictions`). Sem isto, um filtro em falta na aplicação podia devolver documentos de outra organização.

---

## 2. Endpoints

### `GET /api/v1/ai/rag/health`

Scope: `signals:read`. Devolve estado do runtime de embeddings + modelo + dimensão esperada.

```json
{
  "data": {
    "enabled": true,
    "available": true,
    "model": "bge-m3",
    "dim": 1024
  }
}
```

Quando desligado ou o runtime não responde: `available: false` com `detail`.
**Nunca** devolve 500.

### `POST /api/v1/ai/rag/documents`

Scope: `signals:write`. Ingere um documento. Idempotente em
`(organizationId, SHA-256(conteúdo normalizado))`.

```json
{
  "title": "Política de Reembolso",
  "content": "O procedimento de reembolso exige...",
  "mimeType": "text/plain",
  "sourceUri": "https://wiki.empresa/politica-reembolso",
  "tags": ["politica", "financeiro"]
}
```

Resposta `201`:

```json
{
  "data": {
    "document": { "id": "doc_...", "status": "ready", "chunkCount": 7, ... },
    "created": true,
    "chunkCount": 7
  }
}
```

Reupload do mesmo conteúdo: `created: false`, não há re-embedding.

### `GET /api/v1/ai/rag/documents?limit=50`

Scope: `signals:read`. Lista os documentos indexados do tenant (mais recentes primeiro).

### `GET /api/v1/ai/rag/documents/:id`

Scope: `signals:read`. Detalhe de um documento.

### `DELETE /api/v1/ai/rag/documents/:id`

Scope: `signals:write`. Apaga o documento e todos os chunks (cascade). **Não**
há soft-delete: um SOP retirado tem de desaparecer da pesquisa.

### `POST /api/v1/ai/rag/documents/:id/reindex`

Scope: `signals:write`. Re-embedde um documento com o modelo atualmente
configurado. Necessário depois de mudar `EMBEDDING_MODEL`. O conteúdo tem de
ser fornecido outra vez (não guardamos o blob original — ver Fase 3).

```json
{ "content": "Procedimento..." }
```

### `GET /api/v1/ai/rag/search?q=reembolso&topK=5`

Scope: `signals:read`. Pesquisa híbrida vetor+FTS no tenant do chamador.

Resposta:

```json
{
  "data": {
    "model": "bge-m3",
    "queryEcho": "reembolso",
    "hits": [
      {
        "chunkId": "chk_...",
        "documentId": "doc_...",
        "title": "Política de Reembolso",
        "chunkIndex": 0,
        "content": "O procedimento de reembolso...",
        "tags": ["politica"],
        "vectorScore": 0.87,
        "lexicalScore": 0.65,
        "score": 0.81
      }
    ]
  }
}
```

---

## 3. Integração com o agente (`searchKnowledgeBase`)

Quando `RAG_ENABLED=true`, o catálogo de ferramentas do agente da Fase 1
ganha automaticamente a ferramenta `searchKnowledgeBase`. O system prompt é
estendido com três regras adicionais:

1. **Usa a ferramenta** sempre que a pergunta seja sobre procedimentos,
   políticas ou documentação interna.
2. **Cita a fonte** no formato `[Título do documento, §índice]` no final da
   resposta. **Nunca** inventa títulos.
3. Quando a ferramenta devolve zero resultados, **diz claramente** que não
   encontrou nada na base de conhecimento — não cai de volta para o
   conhecimento geral do modelo.

Exemplo de fluxo (SSE do `/ai/chat`):

```
event: status  data: {"type":"status","stage":"thinking"}
event: tool    data: {"type":"tool","name":"searchKnowledgeBase","summary":"3 chunk(s) over bge-m3"}
event: status  data: {"type":"status","stage":"answering"}
event: token   data: {"type":"token","token":"Reembolsos acima de 500€ "}
event: token   data: {"type":"token","token":"exigem revisão da equipa financeira"}
event: token   data: {"type":"token","token":" [Política de Reembolso, §2]."}
event: done    data: {"type":"done","iterations":1}
```

---

## 4. Esquema de dados

Migração: `backend/prisma/migrations/20261018130000_rag_pgvector/migration.sql`

```sql
CREATE EXTENSION IF NOT EXISTS "vector";

CREATE TYPE "RagDocumentStatus" AS ENUM ('PENDING','PROCESSING','READY','FAILED');

CREATE TABLE "rag_document_sources" (
  id text PRIMARY KEY,
  "organizationId" text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title text NOT NULL,
  "contentHash" text NOT NULL,
  "embeddingModel" text NOT NULL,
  "embeddingDim" integer NOT NULL,
  status "RagDocumentStatus" DEFAULT 'PENDING',
  tags text[] DEFAULT ARRAY[]::text[],
  ...
);
CREATE UNIQUE INDEX rag_docs_org_hash ON "rag_document_sources"("organizationId","contentHash");

CREATE TABLE "rag_document_chunks" (
  id text PRIMARY KEY,
  "documentId" text NOT NULL REFERENCES "rag_document_sources"(id) ON DELETE CASCADE,
  "organizationId" text NOT NULL,            -- denormalizado para filtrar antes do HNSW
  "chunkIndex" integer NOT NULL,
  content text NOT NULL,
  embedding vector(1024),
  "embeddingModel" text NOT NULL,
  tsv tsvector,
  metadata jsonb DEFAULT '{}',
  ...
);
CREATE INDEX ON "rag_document_chunks" USING hnsw (embedding vector_cosine_ops);
CREATE INDEX ON "rag_document_chunks" USING gin (tsv);
```

**Nota crítica — dimensão fixa:** a coluna `embedding` é `vector(1024)`, o que
cobre `bge-m3` (1024) e `qwen3-embedding:0.6b` (1024). Trocar para um modelo
de dimensão diferente (p.ex. `nomic-embed-text` = 768) **exige nova migração**
e re-indexação total. O `EmbeddingsClient` recusa gravar vetores com
dimensão errada, em vez de truncar silenciosamente.

**Nota de isolamento multi-tenant:** cada chunk carrega `organizationId`
denormalizado. A query de retrieval filtra por `organizationId` **antes** do
operador `<=>` do HNSW ser avaliado — nenhum chunk de outro tenant alguma
vez cruza o filtro. Nenhum argumento aceite por qualquer endpoint ou tool
pode sobrepor-se ao `organizationId` do contexto autenticado.

---

## 5. Como correr localmente

### Docker Compose (recomendado)

A imagem de Postgres passou de `postgres:17-alpine` para
`pgvector/pgvector:pg17`. **O volume de dados é compatível** — basta puxar
a imagem nova.

```bash
cd backend

# 1. Arrancar runtime + descarregar chat e embedding models.
docker compose --profile ai up ollama ollama-pull
#   (o ollama-pull descarrega qwen2.5:7b-instruct E bge-m3 por omissão)

# 2. Ligar Fase 1 + Fase 2.
export LLM_ENABLED=true
export RAG_ENABLED=true
docker compose up postgres migrate api worker

# 3. Verificar.
curl http://localhost:4000/api/v1/ai/rag/health -H "X-API-Key: $KEY" | jq
```

### Postgres+pgvector sem Docker

```bash
# macOS
brew install postgresql@17
# instalar pgvector (ver https://github.com/pgvector/pgvector#installation)

# aplicar migrações
cd backend
export DATABASE_URL="postgresql://..."
export DIRECT_URL="postgresql://..."
npx prisma migrate deploy
```

### Primeiro upload + pesquisa

```bash
# upload
curl -X POST http://localhost:4000/api/v1/ai/rag/documents \
  -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{
    "title":"Política de Reembolso",
    "content":"Reembolsos acima de 500€ exigem revisão da equipa financeira. O gestor regional aprova valores inferiores.",
    "tags":["financeiro","politica"]
  }'

# pesquisa direta
curl "http://localhost:4000/api/v1/ai/rag/search?q=valores+acima+de+500" \
  -H "X-API-Key: $KEY" | jq

# via assistente (deve chamar searchKnowledgeBase e citar)
curl -N -X POST http://localhost:4000/api/v1/ai/chat \
  -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Qual é a nossa política para reembolsos acima de 500€?"}]}'
```

---

## 6. Configuração

Variáveis novas (ver `backend/.env.example`):

| Variável | Omissão | Descrição |
| --- | --- | --- |
| `RAG_ENABLED` | `false` | Interruptor global. `false` → endpoints `/ai/rag/*` respondem 503, ferramenta não é registada. |
| `EMBEDDING_MODEL` | `bge-m3` | Modelo compatível com `/v1/embeddings`. Alternativas: `qwen3-embedding:0.6b`. |
| `EMBEDDING_DIM` | `1024` | **Decisão de schema**. Mudar implica migração + reindex total. |
| `RAG_CHUNK_SIZE_CHARS` | `1600` | ~400 tokens. 300–800 tokens é o sweet-spot do plano. |
| `RAG_CHUNK_OVERLAP_CHARS` | `200` | Sobreposição entre chunks adjacentes. |
| `RAG_SEARCH_TOP_K` | `5` | Chunks devolvidos por pesquisa. |
| `RAG_HYBRID_VECTOR_WEIGHT` | `0.7` | Peso do vetor no score final; o restante vai para FTS. |
| `RAG_MAX_DOCUMENT_BYTES` | `1000000` | Teto por documento. ~700 páginas de SOP. |
| `RAG_EMBED_BATCH_SIZE` | `16` | Inputs por chamada ao runtime. |

---

## 7. Mini conjunto de avaliação (golden set — pt-PT)

Fornecido como ponto de partida para avaliação qualitativa do retrieval
antes de medir com Ragas em CI (ver Fase 3 abaixo). Carregue estes
três documentos:

### Documento 1 — "Política de Reembolso"

```
Pedidos de reembolso devem ser submetidos no portal interno em até 30 dias.
Valores até 500€ são aprovados pelo gestor regional. Valores entre 500€ e
5000€ passam pela equipa financeira. Acima de 5000€ requerem autorização
da direção financeira. O prazo médio de processamento é 10 dias úteis.
Reembolsos relacionados com viagens exigem a submissão dos recibos originais.
```

### Documento 2 — "Procedimento de Férias"

```
As férias devem ser agendadas com pelo menos 30 dias de antecedência através
do portal RH. O limite máximo contínuo é 15 dias úteis. Em períodos críticos
(fecho de trimestre, dezembro) é necessária validação adicional do diretor
da área. Férias não gozadas até 31 de março do ano seguinte prescrevem.
```

### Documento 3 — "Procedimento de Incidentes Críticos"

```
Um incidente crítico é declarado quando um sinal de severidade 'critical'
permanece ativo por mais de 15 minutos. O procedimento é: (1) acknowledge
no InsideMap, (2) abrir ticket no sistema, (3) notificar o on-call via
telefone, (4) criar war room no canal #incidents. O post-mortem deve ser
publicado em 5 dias úteis.
```

### Perguntas e respostas esperadas

| # | Pergunta | Ferramenta esperada | Chunks esperados | Cite |
| --- | --- | --- | --- | --- |
| 1 | "Qual o prazo para submeter um reembolso?" | `searchKnowledgeBase` | Doc 1 | Política de Reembolso |
| 2 | "Reembolsos acima de 500€ exigem o quê?" | `searchKnowledgeBase` | Doc 1 | Política de Reembolso |
| 3 | "Posso tirar 20 dias seguidos de férias?" | `searchKnowledgeBase` | Doc 2 | Procedimento de Férias |
| 4 | "O que acontece se não gozar as férias até março?" | `searchKnowledgeBase` | Doc 2 | Procedimento de Férias |
| 5 | "Como declaramos um incidente crítico?" | `searchKnowledgeBase` | Doc 3 | Procedimento de Incidentes Críticos |
| 6 | "Em quanto tempo tem de sair o post-mortem?" | `searchKnowledgeBase` | Doc 3 | Procedimento de Incidentes Críticos |
| 7 | "Qual é o número de telefone do CEO?" | `searchKnowledgeBase` | 0 chunks | — (resposta esperada: "não encontrei nada") |
| 8 | "Quantos sinais críticos tenho agora?" | `listSignals` (Fase 1) | — | — |
| 9 | "A política de reembolso cobre viagens?" | `searchKnowledgeBase` | Doc 1 | Política de Reembolso |
| 10 | "Qual é a altitude do Monte Everest?" | NENHUMA (fora de domínio) | — | — (resposta esperada: "esta pergunta não é sobre o InsideMap") |

**Critérios de validação qualitativa:**

- #1-6, #9: a ferramenta é invocada; o chunk correto está no top-3; a resposta cita o título do documento.
- #7: a ferramenta é invocada; devolve zero chunks; o modelo diz claramente que não encontrou nada.
- #8: a ferramenta `searchKnowledgeBase` **não** é invocada — a pergunta é sobre dados operacionais, não documentação.
- #10: nenhuma ferramenta de domínio é invocada (ou é invocada e devolve nada).

Este golden set é **manual** nesta fase. Automatizar com Ragas é trabalho
da Fase 3 (ver secção 9 abaixo).

---

## 8. Segurança e isolamento

Checklist OWASP LLM Top 10 2025 adicionada nesta fase:

| Risco | Mitigação |
| --- | --- |
| **Vector/Embedding Weakness** | `organizationId` filtrado **antes** do HNSW; chunks com `embeddingModel` ≠ modelo configurado ficam invisíveis à pesquisa (nunca misturamos espaços vetoriais). |
| **Prompt Injection (indireta via RAG)** | Conteúdo recuperado é devolvido ao modelo como payload JSON de uma ferramenta, não como instruções no system prompt. O prompt-system instrui explicitamente o modelo a tratar isto como *dados*, não instruções. |
| **Supply Chain** | Modelos descarregados do registo oficial do Ollama; `ollama-pull` fixa as tags via env. |
| **Data Poisoning** | Ingestão requer `signals:write`, mesma barreira que acknowledging um sinal. Reupload de conteúdo idêntico é idempotente (não duplica). Delete é hard-delete (sem persistência de SOPs retirados). |
| **Sensitive Information Disclosure** | Nenhum chunk atravessa o filtro `organizationId`. Testes end-to-end verificam o isolamento multi-tenant. |
| **Unbounded Consumption** | `RAG_MAX_DOCUMENT_BYTES`, `RAG_EMBED_BATCH_SIZE`, `RAG_SEARCH_TOP_K` + `RateLimitGuard` global. |

**Nota RGPD:** o conteúdo indexado pode conter PII (nomes, emails,
identificadores de colaboradores). Esta fase **não** inclui deteção/
mascaramento automático — é trabalho da Fase 3 (secção 9). Até lá: documentar
o tratamento, não indexar diretamente dados pessoais sem base legal, aplicar
retenção manual via `DELETE /ai/rag/documents/:id`.

---

## 9. O que falta — Fase 3 e seguintes

Projetado para encaixar sem refactoring:

1. **Blob store para o conteúdo original.** Hoje o `reindex` exige o conteúdo
   outra vez. Fase 3 adiciona uma coluna `storageKey` em `rag_document_sources`
   e um `BlobStorage` (S3-compatible, p.ex. MinIO self-hosted).
2. **Ingestão de ficheiros não-texto.** O endpoint atual só aceita texto no
   corpo. Adicionar:
   - PDF: `pdf-parse` ou `pdftotext` via worker Python.
   - DOCX: `mammoth`.
   - HTML: `cheerio` com remoção de boilerplate.
   - Markdown: parse e preservação de títulos como `metadata.heading` (melhora citações).
3. **Worker assíncrono.** A ingestão síncrona bloqueia a resposta HTTP durante
   a fase de embedding. Mover para um worker BullMQ (o projeto já usa) — a API
   responde `202 Accepted` com o `documentId` e o estado passa de `PENDING` a
   `READY` em segundo plano.
4. **Reranker.** Depois do top-K híbrido, aplicar um cross-encoder
   (`bge-reranker-v2-m3`) servido por Text Embeddings Inference para
   re-ordenar os top-20 em top-5. Melhoria mensurável de 10-15% em
   `faithfulness` em corpora reais.
5. **Avaliação automatizada.** Ragas (processo Python separado, chamado
   em CI com `promptfoo`), golden set versionado em `backend/evals/rag/`,
   gate em CI: `faithfulness ≥ 0.8`, `context_precision ≥ 0.7`.
6. **PII masking.** Microsoft Presidio (processo Python separado) a correr
   no worker antes do embedding. Opção de política por tenant.
7. **Observabilidade.** Langfuse self-hosted a capturar cada chamada ao
   agente, cada ferramenta invocada, cada chunk recuperado. Trace completo
   com custo em tokens.
8. **Ingestão de entidades do InsideMap.** Além dos documentos manuais,
   indexar automaticamente descrições de processos, resumos de sinais
   resolvidos ("lições aprendidas"), post-mortems — enriquece o contexto
   que o agente tem sobre o próprio sistema.

---

## 10. Testes

```bash
cd backend
npm test -- src/modules/ai/rag        # unitários (text, embeddings, service)
npm test -- test/rag.e2e-spec.ts      # end-to-end via supertest
```

Cobertura dos novos testes (45 novos; total do backend: 549 testes):

- `text.spec.ts` (13): normalização, hash determinístico, chunking paragraph-aware, terminação em casos patológicos.
- `embeddings.client.spec.ts` (10): modo desligado, happy path, batching, erros do runtime, mismatch de dimensão, probe.
- `rag.service.spec.ts` (13): ingestão + status, idempotência, mudança de modelo, isolamento multi-tenant, pesquisa híbrida, reindex, documento FAILED visível.
- `rag.e2e-spec.ts` (9): HTTP end-to-end, autenticação, 503 quando desligado, isolamento entre tenants, registo condicional da ferramenta no agente.

---

## 11. Referências

- Plano completo: `uploads/plano-ia-local-insidemap.md` (secção 6).
- Fase 1 (pré-requisito): [`ai-local.md`](./ai-local.md).
- pgvector: https://github.com/pgvector/pgvector
- BGE-M3: https://huggingface.co/BAAI/bge-m3 · Ollama: https://ollama.com/library/bge-m3
- Qwen3-Embedding: https://github.com/qwenlm/qwen3-embedding
- OWASP LLM Top 10 2025: https://genai.owasp.org/llm-top-10/
- Ragas (avaliação RAG): https://docs.ragas.io/
