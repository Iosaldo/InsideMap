# Camada preditiva no InsideMap — Fase 3

> Documento em português europeu (pt-PT). Implementa a **Fase 3** do plano
> `uploads/plano-ia-local-insidemap.md` (secção 9). Pré-requisitos:
> [Fase 1](./ai-local.md) para o assistente conversacional e, opcionalmente,
> [Fase 2](./ai-rag.md) para RAG. A Fase 3 funciona isoladamente — mesmo
> com `LLM_ENABLED=false`.

Esta fase adiciona ao InsideMap uma **camada preditiva clássica**: um
micro-serviço Python (FastAPI) que corre modelos de machine learning
baseados em dados reais do backend, e um cliente TypeScript que persiste as
previsões por `organizationId` e as expõe como ferramentas ao agente da
Fase 1. O LLM **nunca** calcula números — orquestra e explica.

Nada muda para quem não ativar — `ML_ENABLED=false` por omissão. O serviço
Python só arranca sob o compose profile `ai`.

---

## 1. Arquitetura (Fase 3)

```
┌──────────┐  "qual é o risco?"   ┌──────────────────┐  POST /ai/chat (SSE)
│ Consola  │ ──────────────────▶ │ /ai/chat (F1)    │
└──────────┘                     │  loop do agente  │
                                 │        │         │
                                 │        ▼         │
                                 │  getProcessRisk  │  (nova tool)
                                 │        │         │
                                 └────────┼─────────┘
                                          │
                                          ▼
                     ┌───────────────────────────────────┐
                     │ MlService (Node)                  │
                     │  - refresh*                       │
                     │  - persist por tenant             │
                     │  - latest()/list() para o agente  │
                     └──┬──────────────────────────────┬─┘
                        │                              │
                        ▼                              ▼
         ┌───────────────────────┐          ┌───────────────────────┐
         │ MlClient (fetch)      │          │ ml_predictions        │
         │  typed TS → Python    │          │  (Postgres + JSONB)   │
         └──┬────────────────────┘          └───────────────────────┘
            │ HTTP
            ▼
┌───────────────────────────────────────────────────────────────────┐
│ ml-service (Python / FastAPI, Phase 3)                            │
│                                                                   │
│  /predict/sla-risk  → LightGBM + time-ordered CV + joblib         │
│  /anomalies         → IsolationForest + robust z-score (MAD)      │
│  /forecast          → ExponentialSmoothing (Holt-Winters)         │
│  /conformance       → variant discovery + LCS                     │
│  /health            → model registry metadata                     │
└───────────────────────────────────────────────────────────────────┘
```

### Componentes novos

**Python** (`backend/ml-service/`):

| Ficheiro | Responsabilidade |
| --- | --- |
| `requirements.txt` + `pyproject.toml` + `Dockerfile` | Dependências pinadas, build multi-stage, imagem final sem toolchain. |
| `app/types.py` | Schemas Pydantic — contrato partilhado com o Node, camelCase na wire. |
| `app/fixtures.py` | Gerador determinístico de event logs (`seed` controla tudo) + fingerprint. |
| `app/features.py` | `events_to_dataframe` + `build_case_table` + `build_bucket_series` + `build_variants`. |
| `app/training.py` | Pipeline LightGBM reproduzível + persistência joblib + metadata com fingerprint. |
| `app/anomaly.py` | IsolationForest + z-score robusto (median+MAD), ambos têm de concordar para flag. |
| `app/forecast.py` | ExponentialSmoothing com intervalo 95% derivado dos resíduos. |
| `app/conformance.py` | Variantes + Longest Common Subsequence vs variante modal. |
| `app/main.py` | FastAPI: 5 endpoints + middleware de logs + auth por bearer token. |
| `scripts/train_demo.py` | CLI reproduzível: `python -m scripts.train_demo --seed 42` → artefacto + relatório. |
| `tests/` | 20 testes pytest cobrindo fixtures/features/training/API. |

**Node** (`backend/src/modules/ai/ml/`):

| Ficheiro | Responsabilidade |
| --- | --- |
| `ml.types.ts` | Mirror TypeScript dos schemas Pydantic. Mantido à mão (contrato pequeno, 5 endpoints). |
| `ml.client.ts` | Cliente HTTP tipado com timeouts e `AppError.dependencyUnavailable` para falhas. |
| `ml.service.ts` | Orquestração: carrega eventos do `EventRepository`, chama o Python, persiste no `MlPredictionRepository`. |
| `ml.controller.ts` | 7 endpoints HTTP (`/ai/ml/health`, `refresh/*`, `predictions`, `predictions/latest`, `predictions/:id`). |
| `ai.tools.ts` (estendido) | 4 novas ferramentas: `getProcessRisk`, `getProcessConformance`, `listAnomalyPoints`, `getEventVolumeForecast`. |
| `ai.service.ts` (estendido) | System prompt reforçado com regras de citação para resultados da camada preditiva. |
| `prisma/schema.prisma` + migração | Tabela `ml_predictions` (payload JSONB, metadata denormalizada, enum `MlPredictionKind`). |

---

## 2. Modelos — princípios

A plan recomenda explicitamente **LightGBM** para a tabular predictive
process monitoring, **PM4Py** para discovery/conformance, **StatsForecast**
para forecasting e **PyOD** para anomalias. Esta Fase 3 usa:

| Caso | Biblioteca | Nota |
| --- | --- | --- |
| Risco de SLA | **LightGBM** (`lightgbm`) | Alinhado com o plano. Determinístico por `seed`, CV temporal com `TimeSeriesSplit`. |
| Deteção de anomalias | **scikit-learn IsolationForest + z-score robusto** | PyOD é "e.g." no plano; `IsolationForest` + MAD é equivalente para séries diárias e evita 100MB de deps. |
| Forecasting | **statsmodels ExponentialSmoothing** | Alternativa leve à StatsForecast. Mesma classe de modelo (Holt-Winters). Intervalos a partir dos resíduos. |
| Process discovery + conformance | **Variant counting + LCS (self-rolled)** | PM4Py é 100MB+. Para o PoC a abordagem "variante modal + LCS" cobre o essencial (variantes, suporte, conformance score). O contrato HTTP é idêntico ao que PM4Py produziria, pelo que a Fase 4 pode trocar sem afetar o Node. |

**Reprodutibilidade:**

Cada modelo persiste um `ModelMetadata` com:
- `name`, `version`, `framework`, `framework_version`
- `seed` (todos os RNGs partilham-no)
- `trained_at`, `training_rows`
- `features` (lista fixada; mudar → novo modelo)
- `hyperparameters` + `metrics`
- `data_fingerprint` — SHA-256 sobre `(correlation_id, event_type, timestamp, duration, outcome)` de cada evento

O Node desnormaliza `name`, `version`, `framework`, `data_fingerprint` para
colunas na tabela `ml_predictions`, pelo que a auditoria "que modelo
produziu este número?" é um simples `WHERE` sem join.

### Métricas de avaliação

O modelo LightGBM reporta no artefacto:

| Métrica | O que mede |
| --- | --- |
| `auc_cv_mean` | AUC média sobre os folds temporais do `TimeSeriesSplit`. Alvo PoC: ≥ 0.70 em dados sintéticos; ≥ 0.75 em produção real. |
| `ap_cv_mean` | Average precision (área sob a curva PR). Mais honesta que AUC para classes desbalanceadas (p.ex. 10% de breaches). |
| `auc_in_sample` | AUC in-sample. **Compare com `auc_cv_mean`**: um grande gap indica sobre-ajuste. |
| `positive_rate` | Fração de casos com breach. Serve de baseline (um "modelo" que diz sempre 1 teria AP = `positive_rate`). |
| `baseline_fallback` | Flag binária: se 1, o treino caiu no `MajorityStub` por não haver dados que cheguem. |

O detetor de anomalias reporta `median`, `sigma` (robusto) e número de
pontos flagged. O forecaster reporta `residual_sigma` e `aic`. O
conformance reporta `reference_support`.

---

## 3. Endpoints HTTP

### Python ML service (`backend/ml-service`)

Todos protegidos por `Authorization: Bearer ${ML_API_KEY}` (ou sem auth
quando `ML_API_KEY=""`). Devolvem JSON com schemas descritos em
`app/types.py`.

| Método | Caminho | Descrição |
| --- | --- | --- |
| GET | `/health` | Estado + lista de modelos no `ML_MODEL_STORE`. |
| POST | `/predict/sla-risk` | Treina+scora LightGBM. Devolve `cases[]`, `aggregateRisk`, `model`. |
| POST | `/anomalies` | Deteta anomalias em buckets. Devolve `points[]` + `model`. |
| POST | `/forecast` | Prevê os próximos N buckets com intervalo 95%. |
| POST | `/conformance` | Variantes + conformance score. |

### Node backend (`/api/v1/ai/ml/*`)

| Método | Caminho | Scope | Descrição |
| --- | --- | --- | --- |
| GET | `/health` | `signals:read` | Probe do serviço Python + modelos carregados. Nunca 500. |
| POST | `/refresh/sla-risk` | `signals:write` | Pede ao Python; persiste snapshot. Devolve `MlPrediction`. |
| POST | `/refresh/anomalies` | `signals:write` | Idem, kind `anomaly-series`, `processId: null`. |
| POST | `/refresh/forecast` | `signals:write` | Idem, kind `forecast`. |
| POST | `/refresh/conformance` | `signals:write` | Idem, kind `conformance`, por processo. |
| GET | `/predictions` | `signals:read` | Lista snapshots com filtros `kinds`, `processId`, `limit`. |
| GET | `/predictions/latest?kind=...` | `signals:read` | Hot-path: snapshot mais recente para (kind, processId). |
| GET | `/predictions/:id` | `signals:read` | Detalhe de um snapshot. |

Todos respondem **503 `dependency_unavailable`** quando `ML_ENABLED=false`.

### Exemplo via assistente

```bash
# 1. Correr o modelo e persistir.
curl -X POST http://localhost:4000/api/v1/ai/ml/refresh/sla-risk \
  -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"processId":"checkout","slaTargetMs":15000}'

# 2. Perguntar ao assistente — ele chama getProcessRisk e cita o modelo.
curl -N -X POST http://localhost:4000/api/v1/ai/chat \
  -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Qual é o risco de breach do processo checkout?"}]}'

# → stream SSE:
#   tool/getProcessRisk → summary "4 of 10 open cases are at risk..."
#   token: "O processo checkout tem 4 casos em risco de breach "
#   token: "(agregado 42%), segundo sla-risk v1 lightgbm 4.7.0, "
#   token: "calculado às 2026-10-20T15:30:00Z."
```

---

## 4. Como correr localmente

### Docker Compose (recomendado)

```bash
cd backend

# 1. Arrancar o ml-service (profile 'ai').
docker compose --profile ai up ml-service

# 2. Ligar a camada e arrancar a API.
export ML_ENABLED=true
export ML_API_KEY=some-shared-secret  # mesmo valor no api e no ml-service
docker compose up postgres migrate api worker

# 3. Verificar.
curl http://localhost:4000/api/v1/ai/ml/health -H "X-API-Key: $KEY" | jq
```

### Python sem Docker (desenvolvimento)

```bash
cd backend/ml-service
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Treinar o modelo demo.
PYTHONPATH=. python scripts/train_demo.py --seed 42 --cases 400
# Correr o serviço.
PYTHONPATH=. uvicorn app.main:app --reload --port 8000

# Noutra consola, na raiz do backend:
export ML_ENABLED=true
export ML_BASE_URL=http://localhost:8000
export ML_API_KEY=""
npm run dev
```

### Testes

```bash
# Python
cd backend/ml-service
PYTHONPATH=. python -m pytest    # 20 testes

# Node
cd backend
npm test -- src/modules/ai/ml    # 17 testes unitários
npm test -- test/ml.e2e-spec.ts  # 9 testes end-to-end
```

---

## 5. Configuração

Novas variáveis de ambiente (ver `backend/.env.example`):

| Variável | Omissão | Descrição |
| --- | --- | --- |
| `ML_ENABLED` | `false` | Interruptor global. `false` → endpoints `/ai/ml/*` respondem 503, tools não registadas no agente. |
| `ML_BASE_URL` | `http://localhost:8000` | URL do serviço Python. Compose: `http://ml-service:8000`. |
| `ML_API_KEY` | `""` | Bearer token partilhado. `""` desativa auth no serviço Python (só dev). |
| `ML_REQUEST_TIMEOUT_MS` | `60000` | Teto por pedido. O forecast é CPU-heavy. |
| `ML_REFRESH_EVENT_LIMIT` | `5000` | Eventos máximos por refresh. Trade-off memória vs. janela. |

Lado Python:

| Variável | Omissão | Descrição |
| --- | --- | --- |
| `ML_API_KEY` | não definido | Se definido, exige `Authorization: Bearer`. Se vazio/ausente, aceita qualquer request. |
| `ML_MODEL_STORE` | `/tmp/insidemap-ml` | Onde `joblib.dump` guarda os artefactos. Montar como volume em produção. |
| `PORT` | `8000` | Porta do uvicorn. |

---

## 6. Isolamento multi-tenant

Três camadas:

1. **Transporte**: o `MlClient` só manda eventos do tenant que invocou o refresh.
2. **Serviço Python**: puro stateless, não guarda eventos entre pedidos. O training-at-request-time garante que um pedido do tenant A nunca influencia o scoring do tenant B.
3. **Persistência**: toda a leitura de `ml_predictions` é filtrada por `organizationId`. O índice composto `(organizationId, kind, processId, computedAt DESC)` garante que a hot-path do `latest()` nunca mistura tenants.

**Testes verificam:**
- `rag/ml e2e`: refresh em `org_a` → `latest()` em `org_b` devolve 404.
- `ml.service.spec`: `latest()` em `null` processId não devolve rows com processId específico, e vice-versa.

---

## 7. Degradação graciosa

Três cenários cobertos:

| Cenário | Comportamento |
| --- | --- |
| `ML_ENABLED=false` | `/ai/ml/*` → 503 `dependency_unavailable` imediato. Tools omitidas do catálogo do agente. |
| Serviço Python inacessível | 503 com detail incluindo `ECONNREFUSED` / timeout + URL. Nunca pendurado. |
| Serviço Python devolve 5xx | 503 com o corpo da resposta truncado no `detail`. |
| Dados insuficientes (log vazio) | 400 `validation_failed` com explicação. Nenhum snapshot é persistido. |
| Modelo não treinável (<12 casos) | Snapshot persiste com `framework: baseline-majority` e `baseline_fallback: 1.0` nas métricas. O agente deve avisar o utilizador. |

---

## 8. Segurança

Baseada no OWASP Top 10 for LLM Applications 2025 (mesma checklist das
Fases 1 e 2):

| Risco | Mitigação |
| --- | --- |
| **Supply Chain** | `requirements.txt` com versões minor pinadas. Build multi-stage com `pip install --no-cache-dir`. Imagem base `python:3.12-slim`. |
| **Data Poisoning** | O modelo é retreinado a cada pedido (Phase 3 PoC); não há memória entre tenants. Fase 4 adiciona treino assíncrono + validação cruzada antes de publicar. |
| **Model Theft** | Serviço Python nunca exposto à internet pública. `ML_API_KEY` protege o endpoint; em produção adicional, mTLS no reverse proxy. |
| **Excessive Agency** | Todas as tools do agente são read-only; `refresh/*` requer `signals:write` (mesma barreira que acknowledging um sinal). |
| **Unbounded Consumption** | `ML_REQUEST_TIMEOUT_MS` e `ML_REFRESH_EVENT_LIMIT` + `RateLimitGuard` global do InsideMap. |

**RGPD:** event logs podem conter PII (nomes/IDs de colaboradores). Fase 3
não pseudonimiza antes do treino — é trabalho da Fase 5 (ver §10). Até lá:
documentar como "legitimate interest for process analytics", aplicar
retenção manual, nunca treinar com `payload` cru (apenas com os campos
`correlation_id`, `event_type`, `timestamp`, `duration_ms`, `outcome`).

---

## 9. Mini conjunto de avaliação (golden set — PoC)

Fornecido como referência para validar manualmente a camada preditiva
antes de medir rigorosamente com `promptfoo` + holdout real na Fase 5.

### Cenário 1 — Risco de SLA detetável

**Dados:** gere com `python scripts/train_demo.py --seed 42 --cases 400`.
O gerador produz ~15% de casos "stressed" (duração 2.8× nominal, uma
atividade omitida, 35% hipótese de falha no último passo).

**Pergunta ao assistente:** "Qual é o risco de breach do processo checkout?"

**Comportamento esperado:**
- Agente invoca `getProcessRisk(processId="checkout")`.
- Snapshot cacheado devolve `aggregateRisk ~ 0.12`-`0.20` (próximo da
  fração de casos stressed).
- Cita `sla-risk v1 lightgbm` + timestamp.
- Métricas no snapshot: `auc_cv_mean ≥ 0.70`.

### Cenário 2 — Anomalia injetada

**Dados:** gere com `generate_event_log(cases=200, anomaly_bucket=5,
anomaly_multiplier=6.0, seed=5)` (via CLI ou payload do endpoint).

**Pergunta:** "Houve alguma anomalia no volume de eventos?"

**Esperado:**
- Agente invoca `listAnomalyPoints`.
- Resposta cita exatamente 1-2 buckets com `isAnomaly: true` e sigma > 3.
- Horário do spike corresponde a `start_ms + 5 * HOUR_MS`.

### Cenário 3 — Variantes de processo

**Pergunta:** "Qual é o caminho normal do processo checkout e quantas
variantes existem?"

**Esperado:**
- Agente invoca `getProcessConformance`.
- Devolve `referenceVariant: [ingest, validate, authorize, execute,
  settle, notify]` (sem anomalias) ou subset (com stressed).
- `referenceSupport ≥ 0.8`.
- Cita `conformance-variant v1`.

### Cenário 4 — Forecast com intervalo

**Pergunta:** "Quantos eventos esperamos na próxima hora?"

**Esperado:**
- Agente invoca `getEventVolumeForecast`.
- Resposta **cita o intervalo**, não só o ponto. Ex: "Esperamos ~45 eventos
  (intervalo 95%: 30-60), segundo forecast-event-rate v1."

### Cenário 5 — Degradação graciosa

**Setup:** `ML_ENABLED=false` ou serviço Python parado.

**Pergunta:** "Qual é o risco do checkout?"

**Esperado:**
- Agente invoca `getProcessRisk`, recebe `{error: "No SLA-risk snapshot..."}`
  (ou a tool não existe sequer).
- Diz claramente que não há previsão disponível e sugere o endpoint
  `/ai/ml/refresh/sla-risk`.
- **Não** inventa um número.

---

## 10. O que falta — Fase 4 e seguintes

Projetado para encaixar sem refactoring:

1. **Treino assíncrono.** Hoje o `/predict/sla-risk` treina a cada
   pedido (<1s em dados sintéticos; segundos em produção real). Fase 4
   move o treino para um worker Python agendado (ou um Celery), com um
   endpoint `/models/{name}/train` separado do `/predict`. O endpoint de
   scoring passa a só carregar o `joblib`.
2. **PM4Py real.** Substituir `conformance.py` por token replay / alignments
   com PM4Py — o contrato HTTP já é idêntico. Permite métricas honestas de
   fitness e precision por caso.
3. **Reranker de causas (SHAP).** Fase 3 reporta `reasons` baseadas em
   regras (`"model probability of SLA breach is 72%"`). SHAP (via
   `shap`) devolve atribuições por feature, que o agente pode citar como
   "o grande driver é o `event_count` elevado".
4. **StatsForecast + Chronos.** Substituir ExponentialSmoothing por
   StatsForecast AutoARIMA + Chronos (modelos fundacionais) para forecast
   zero-shot em processos novos.
5. **PyOD com Matrix Profile.** Para séries de alta frequência (eventos
   por minuto), `IsolationForest + MAD` é fraco. PyOD Matrix Profile ou
   LSTMAD detetam padrões sequenciais.
6. **Avaliação em CI.** `promptfoo` para RAG (Fase 2) + holdout fixo em
   `backend/ml-service/evals/` com assertions sobre AUC/AP mínimas.
   Gate em CI: `auc_cv_mean >= 0.70` no fixture determinístico.
7. **Pseudonimização RGPD.** Microsoft Presidio no payload antes de treinar
   (como no roadmap da Fase 2 para RAG). Importante quando os event logs
   contêm resource/user ids reais.
8. **Scheduler de refresh.** Hoje o refresh é pull: a consola/CI tem de
   chamar `POST /ai/ml/refresh/*`. Fase 4 adiciona um worker BullMQ que
   agenda refresh por tenant+processo com cadências diferentes (SLA risk:
   hora; forecast: 6 horas; conformance: diariamente).
9. **Observabilidade com Langfuse.** Trace de cada tool call do agente,
   latência de cada endpoint ML, custo de GPU/CPU por refresh.
10. **Model registry externo.** `joblib` em disco é o PoC. Fase 5 move para
    MLflow (ou Weights & Biases, se tolerável para RGPD), com versioning,
    linhagem de dados e aprovação de modelo antes do deploy.

---

## 11. Referências

- Plano completo: `uploads/plano-ia-local-insidemap.md` (secção 9).
- Fase 1 (pré-requisito): [`ai-local.md`](./ai-local.md).
- Fase 2 (opcional): [`ai-rag.md`](./ai-rag.md).
- PM4Py: https://processintelligence.solutions/pm4py (recomendado pela Fase 4).
- LightGBM: https://lightgbm.readthedocs.io/
- Nixtla StatsForecast: https://github.com/nixtla/statsforecast
- PyOD: https://github.com/yzhao062/pyod
- OWASP LLM Top 10 2025: https://genai.owasp.org/llm-top-10/
