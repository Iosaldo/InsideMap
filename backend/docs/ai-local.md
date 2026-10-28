# IA Local no InsideMap — Fase 1 (PoC)

> Documento em português europeu (pt-PT). Implementa a **Fase 1** do plano
> *IA Local (Self-Hosted) para o InsideMap*.

Esta fase entrega um **assistente de IA auto-hospedado** que corre contra um
endpoint compatível com a API do OpenAI (Ollama em desenvolvimento, vLLM em
produção). O backend fala sempre a mesma linguagem — chat completions com
tool-calling — e muda de runtime apenas através de uma variável de ambiente.

Nenhum dado sai da infraestrutura do operador. O assistente responde em pt-PT,
invoca ferramentas de leitura sobre dados reais do InsideMap (processos, sinais,
eventos) e recusa-se a inventar números.

---

## 1. Arquitetura (Fase 1)

```
┌──────────┐   SSE    ┌─────────────────┐   HTTP (/v1)   ┌──────────────┐
│ Consola  │ ───────▶ │ API InsideMap   │ ─────────────▶ │ Ollama/vLLM  │
│ /chat    │          │  /ai/chat       │                │  qwen2.5:7b  │
└──────────┘          │  /ai/health     │                └──────────────┘
                      │                 │
                      │  AiService ──── AiToolsService ──┐
                      │                                  │
                      │  LlmClient (OpenAI-compatible)   │
                      │  DeterministicResponder (opt-in) ▼
                      └────────────────── Repositórios existentes
                                           (eventos, sinais, processos)
```

**Componentes novos** (todos em `backend/src/modules/ai/`):

| Ficheiro | Responsabilidade |
| --- | --- |
| `llm.client.ts` | Cliente HTTP agnóstico para `/v1/chat/completions` (streaming SSE e não-streaming, probing, timeouts, tratamento de erros). Usa apenas `fetch` nativo — nada de novas dependências NPM. |
| `ai.tools.ts` | Catálogo de ferramentas **só de leitura** expostas ao modelo. Cada ferramenta reutiliza um serviço já existente (`OverviewService`, `ProcessesService`, repositórios de eventos/sinais) e valida argumentos com Zod. |
| `ai.service.ts` | Loop do agente: chat não-streaming → tool-calling → resposta final em streaming. Garante que o `organizationId` vem do contexto autenticado e **nunca** dos argumentos do modelo. Com `AI_DETERMINISTIC_FALLBACK` liga o *fallback* só no **início** do turno. |
| `deterministic/deterministic.responder.ts` | Modo sem LLM: classificador de intenção pt-PT, as mesmas ferramentas, modelos de texto. Desligado por omissão. |
| `ai.controller.ts` | `POST /ai/chat` (SSE) e `GET /ai/health`. Reutiliza o `AuthenticationGuard` global do InsideMap. |

**Nada muda** nos restantes módulos: a IA é aditiva. O deploy sem GPU continua
a funcionar — basta deixar `LLM_ENABLED=false` (predefinido).

---

## 2. Endpoints

### `GET /api/v1/ai/health`

Scope requerido: `signals:read`. Devolve o estado do runtime, o modelo
configurado e o catálogo de ferramentas registadas.

```json
{
  "data": {
    "enabled": true,
    "available": true,
    "model": "qwen2.5:7b-instruct",
    "baseUrl": "http://localhost:11434/v1",
    "tools": [
      "getOperationalHealth",
      "listSignals",
      "listProcesses",
      "getProcessDetail",
      "getEventVolume",
      "listRecentEvents"
    ],
    "deterministicFallback": false
  }
}
```

Quando o runtime não está acessível (ou `LLM_ENABLED=false`), `available=false`
com um `detail` explicativo. **Nunca** devolve 500. `deterministicFallback`
indica se o modo sem LLM está armado (`AI_DETERMINISTIC_FALLBACK=true`).

### `POST /api/v1/ai/chat`

Scopes requeridos: `signals:read`, `processes:read`, `events:read` (equivalente
ao perfil *viewer*). Corpo:

```json
{
  "messages": [
    { "role": "user", "content": "Que processos estão em risco agora?" }
  ]
}
```

Resposta: **Server-Sent Events** com os seguintes tipos de evento:

| Evento | Significado |
| --- | --- |
| `data: {"type":"status","stage":"thinking"}` | O agente arrancou. |
| `data: {"type":"tool","name":"listSignals","summary":"3 signal(s)"}` | O modelo (ou o modo determinístico) invocou uma ferramenta. |
| `data: {"type":"status","stage":"answering"}` | O agente parou de chamar ferramentas e vai começar a responder. |
| `data: {"type":"token","token":"O "}` | Fragmento da resposta final. |
| `data: {"type":"done","iterations":2}` | Fim de turno. |
| `data: {"type":"error","code":"...","message":"..."}` | Erro fatal (p.ex. runtime caiu a meio). |

No modo determinístico, os eventos `status` e `done` incluem
`provider: "deterministic"` e `degraded: true` (transparência, AI Act art. 50).
A troca **só acontece no início do turno** — nunca a meio do ciclo do agente.

O endpoint responde **503 `dependency_unavailable`** quando `LLM_ENABLED=false`
e `AI_DETERMINISTIC_FALLBACK=false`, ou quando o runtime não está acessível
sem o *fallback* armado — não um timeout silencioso.

#### Exemplo com `curl`

```bash
curl -N -X POST http://localhost:4000/api/v1/ai/chat \
  -H "X-API-Key: $INSIGHTOS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Diz-me quantos sinais críticos tenho."}]}'
```

---

## 3. Ferramentas disponíveis para o modelo

Todas são **só de leitura** e aplicadas sempre no `organizationId` do pedido
autenticado — nenhum argumento do modelo pode sobrepor-se ao tenant.

| Ferramenta | Serviço InsideMap chamado |
| --- | --- |
| `getOperationalHealth` | `OverviewService.operationalHealth` |
| `listSignals` | `SignalRepository.list` |
| `listProcesses` | `ProcessesService.list` |
| `getProcessDetail` | `ProcessesService.detail` |
| `getEventVolume` | `OverviewService.eventVolume` |
| `listRecentEvents` | `EventRepository.list` |

**Garantias herdadas do InsideMap:** quando uma métrica é `unknown` ou `null`,
o modelo recebe exatamente esse valor; o prompt-system instrui-o a nunca
traduzir isso para "0" ou "saudável". Esta é a mesma invariante que a consola
já aplica: *silêncio não é saúde*.

---

## 4. Configuração

Variáveis novas (ver `backend/.env.example` para a lista completa):

| Variável | Predefinição | Descrição |
| --- | --- | --- |
| `LLM_ENABLED` | `false` | Interruptor global. `false` → endpoints respondem 503 sem contactar o runtime. |
| `LLM_BASE_URL` | `http://localhost:11434/v1` | Endpoint OpenAI-compatible. Troca para `http://gpu-host:8000/v1` em vLLM. |
| `LLM_MODEL` | `qwen2.5:7b-instruct` | Tag resolvida pelo runtime. Em Ollama tem de corresponder a um `ollama pull` prévio. |
| `LLM_API_KEY` | `local` | Bearer token. Ignorado pelo Ollama; obrigatório em vLLM/gateways. |
| `LLM_REQUEST_TIMEOUT_MS` | `120000` | Teto por pedido (modelos pequenos em CPU demoram muito a arrancar). |
| `LLM_MAX_TOOL_ITERATIONS` | `4` | Quantas voltas o agente pode dar antes de ter de responder. |
| `LLM_TEMPERATURE` | `0.2` | Baixa — queremos factos, não criatividade. |
| `AI_DETERMINISTIC_FALLBACK` | `false` | Opt-in do modo sem LLM. `false` → comportamento actual. `true` → se o LLM estiver desligado ou falhar no início do turno (transporte, timeout, 5xx, 429), a Katta responde com regras + ferramentas. **Não ligar em Render sem aprovação.** |

---

## 5. Como correr localmente

### Opção A — Docker Compose (recomendado)

```bash
cd backend

# 1. Arrancar o runtime Ollama + fazer pull dos modelos (uma vez).
docker compose --profile ai up ollama ollama-pull

# 2. Ligar a IA e arrancar a API.
export LLM_ENABLED=true
docker compose up api worker
```

O serviço `ollama-pull` descarrega automaticamente o modelo definido em
`LLM_MODEL` (chat) e o `bge-m3` (embeddings, para preparar a Fase 2). O
download inicial pode ter alguns GB e demorar vários minutos — fica em
cache no volume `ollama-data`, pelo que só acontece uma vez.

### Opção B — Ollama no host

```bash
# macOS
brew install ollama && ollama serve &
ollama pull qwen2.5:7b-instruct

# depois, na API:
export LLM_ENABLED=true
export LLM_BASE_URL=http://localhost:11434/v1
export LLM_MODEL=qwen2.5:7b-instruct
cd backend && npm run dev
```

### Verificar que está vivo

```bash
curl http://localhost:4000/api/v1/ai/health -H "X-API-Key: $INSIGHTOS_API_KEY" | jq
```

---

## 6. Hardware recomendado

Valores aproximados, para o modelo predefinido `qwen2.5:7b-instruct` em Q4
(ver secção 5 do [plano](../../uploads/plano-ia-local-insidemap_1ea7.md) para
detalhe por modelo).

| Perfil | Hardware | Qualidade | Uso recomendado |
| --- | --- | --- | --- |
| **Desenvolvimento (CPU-only)** | 16 GB RAM, qualquer CPU moderna | Latência alta (10-60 s por resposta), qualidade boa | Explorar, correr testes manuais. |
| **Portátil com GPU 8-12 GB** | RTX 3060/4060, Apple Silicon M2+ 16 GB | Latência 1-3 s/token, qualidade boa | Dev confortável, demos. |
| **Piloto on-prem** | 1 GPU 24-32 GB (RTX 4090/5090) + 64 GB RAM | Latência <1 s/token com Qwen 14B/27B | 5-20 utilizadores. |
| **Produção** | 1-2 GPUs 48-96 GB + vLLM | Alto *throughput*, baixa latência | Dezenas de utilizadores concorrentes. |

**Nota:** o cliente não assume que haja GPU. Em CPU funciona, mas os
timeouts (`LLM_REQUEST_TIMEOUT_MS`) podem precisar de ser aumentados.

---

## 7. Degradação graciosa

A arquitetura tolera três cenários de falha, verificados por testes:

1. **IA desligada** (`LLM_ENABLED=false`): endpoints respondem 503 imediato,
   sem tentativas de ligação. O resto da API funciona normalmente.
   Com `AI_DETERMINISTIC_FALLBACK=true`, `POST /ai/chat` passa a responder
   pelo `DeterministicResponder` (degradado, identificado no SSE).
2. **Runtime inacessível**: cada pedido devolve 503 com o erro específico
   (`ECONNREFUSED`, timeout, HTTP 5xx do runtime), **excepto** se o *fallback*
   determinístico estiver armado — nesse caso a falha no **início** do turno
   (transporte, timeout, 5xx, 429) é respondida sem LLM. Um 4xx de validação
   do pedido **não** dispara o *fallback*.
3. **Modelo responde mal** (JSON malformado, SSE partido, tool arguments
   inválidos): o loop do agente trata cada caso e devolve um evento
   `error` ou um resultado de ferramenta com a diagnose, para o modelo poder
   tentar outra abordagem.

Em nenhum caso o utilizador recebe uma métrica inventada ou um timeout
silencioso.

---

## 8. Testes

```bash
cd backend
npm test -- src/modules/ai       # unitários (client + service)
npm test -- test/ai.e2e-spec.ts  # end-to-end do controlador
```

Cobertura:

- `llm.client.spec.ts`: parsing de SSE (chunks partidos), timeouts, probe de
  disponibilidade, propagação de erros HTTP e de rede, comportamento quando
  desligado.
- `ai.service.spec.ts`: loop do agente, tool-calling, isolamento de tenant
  (o `organizationId` vem sempre do contexto, nunca do modelo), limite de
  iterações, degradação quando o LLM falha, *fallback* determinístico
  (flag desligada por omissão; timeout/5xx vs validação; sem troca a meio do turno).
- `deterministic/*.spec.ts`: classificador de intenção (golden set pt-PT),
  «desconhecido não é zero», menu de intenção não reconhecida, isolamento de tenant.
- `test/ai.e2e-spec.ts`: autenticação, validação do corpo, 503 quando
  desligado, catálogo de ferramentas registado, SSE determinístico com a flag ligada.

---

## 9. Segurança — checklist Fase 1

Baseada no [OWASP Top 10 for LLM Applications 2025](https://genai.owasp.org/llm-top-10/):

| Risco | Mitigação já implementada |
| --- | --- |
| **Excessive Agency** | Todas as ferramentas são de leitura; não existe nenhuma que escreva. |
| **Vector/Embedding Weakness** | N/A nesta fase (RAG é Fase 2). |
| **Prompt Injection (direta)** | Prompt-system explícito; conteúdo de ferramentas é devolvido como JSON — não como texto livre que o modelo possa interpretar como instrução nova. |
| **Sensitive Information Disclosure** | O runtime nunca é exposto à Internet (bind `localhost` no Ollama por omissão); o tenant isolation acontece em cada chamada. |
| **Unbounded Consumption** | `LLM_REQUEST_TIMEOUT_MS` e `LLM_MAX_TOOL_ITERATIONS` dão limites rígidos. O endpoint usa o mesmo `RateLimitGuard` global que o resto da API. |
| **System Prompt Leakage** | O prompt-system é injetado no servidor e não é devolvido ao cliente. |

---

## 10. Fase 2 — RAG com pgvector

**✅ Implementada** — ver [`ai-rag.md`](./ai-rag.md) para o guia completo.
Pré-requisito desta Fase 1 (`LLM_ENABLED=true`). Para a ligar basta pôr
`RAG_ENABLED=true` depois de puxar o modelo de embeddings.

Resumo da arquitetura entregue:

1. **Extensão `pgvector` no Postgres do InsideMap**: migração Prisma a criar
   a extensão + tabela `doc_chunks` (`tenant_id`, `source`, `content`,
   `embedding vector(1024)`, `metadata jsonb`, índice HNSW).
2. **Serviço de embeddings** reutilizando o `LlmClient`: novo método
   `embed(texts: string[])` contra `POST /v1/embeddings` do Ollama (ou TEI
   dedicado em produção). Modelo recomendado: `bge-m3` (já descarregado pelo
   `ollama-pull`).
3. **Pipeline de ingestão** como *worker* BullMQ: upload de ficheiro →
   extração de texto → chunking (300-800 tokens com sobreposição, respeitando
   títulos) → embeddings → `INSERT ... RETURNING id` em `doc_chunks`.
4. **Pesquisa híbrida**: ferramenta nova `searchKnowledgeBase(query)` que
   combina pgvector (`embedding <=> $1`) + full-text search (`tsvector`), com
   reranking opcional via `qwen3-reranker` ou `bge-reranker-v2-m3`.
5. **Avaliação**: `golden set` de 50-100 perguntas com respostas esperadas e
   `faithfulness ≥ 0.8` como critério de saída (ferramenta: Ragas em processo
   Python separado, ou `promptfoo` em CI).
6. **Governação RGPD**: deteção de PII com Presidio antes de indexar;
   `tenant_id` + Row-Level Security em `doc_chunks`.

O modelo de embeddings fica selado em metadados — mudar de embedding **obriga
a reindexar** toda a base.

---

## 11. Próximas fases (resumo)

- **Fase 3** — Camada preditiva: micro-serviço Python (FastAPI) com PM4Py,
  LightGBM, StatsForecast e PyOD. Resultados expostos como novas ferramentas
  (`getCaseRisk`, `getConformanceReport`).
- **Fase 4** — Servidor MCP em `POST /api/v1/ai/mcp`. Os mesmos tools de
  leitura do assistente ficam disponíveis a outros clientes por JSON-RPC.
  Guia: [`ai-mcp.md`](./ai-mcp.md). O treino assíncrono, o PM4Py e o SHAP
  continuam no roadmap da camada preditiva.
- **Fase 5** — Produção: migrar o runtime para vLLM, adicionar Langfuse para
  observabilidade e `promptfoo` em CI. Fecho da DPIA.
- **Fase 6** — Otimização: fine-tuning QLoRA de modelos pequenos para
  classificação de tickets/notas, re-treino automático dos modelos
  preditivos.

Consulte o documento `uploads/plano-ia-local-insidemap.md` para o calendário
completo e discussão arquitetural.
