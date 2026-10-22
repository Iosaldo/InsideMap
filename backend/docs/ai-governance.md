# IA Local no InsideMap — Fase 5 (produção e governação)

> Documento em português europeu (pt-PT). Implementa a **Fase 5** do plano
> *IA Local (Self-Hosted) para o InsideMap*. Pré-requisitos: [Fase 1](./ai-local.md),
> [Fase 2](./ai-rag.md), [Fase 3](./ai-ml.md), [Fase 4](./ai-mcp.md).

Esta fase endurece a camada de IA para produção sem a ligar por omissão e
sem enviar dados para APIs de LLM na nuvem (OpenAI, Anthropic, Groq, …).
O assistente, o RAG, o ML e o MCP continuam desligados até o operador os
ativar. Os controlos abaixo aplicam-se quando esses interruptores estão
ligados.

---

## 1. O que entra nesta fase

| Controlo | Onde vive | Predefinição |
| --- | --- | --- |
| Pseudonimização RGPD (equivalente Presidio) | `governance/pii.ts` — e-mail, telefone PT, NIF, NISS, IBAN, cartão, IP, nomes rotulados | **ligada** (é um controlo, não uma funcionalidade) |
| Auditoria de interações | tabela `ai_interactions` + `audit_log` (`ai.chat.turn`, …) | sempre que há um turno |
| Observabilidade | buffer local + export opcional para Langfuse *self-hosted* | `LANGFUSE_ENABLED=false` |
| Avaliação em CI | golden set determinístico (PII, injeção, recusa de cloud, *faithfulness* estilo Ragas) | corre no `npm test` |
| Rate limit + OWASP LLM | `AiRateLimitGuard`, recusa de runtime cloud, bloqueio de injeção, wrapping de RAG | 20 req/min; injeção alta recusada |
| Scheduler de refresh | worker, `AI_SCHEDULER_ENABLED` | **desligado** |
| Documentação AI Act | este guia + aviso no `GET /ai/health` | — |

**Fora de âmbito (Fase 6):** fine-tuning QLoRA, Presidio Python como sidecar,
migração obrigatória para vLLM (o cliente já é agnóstico via `LLM_BASE_URL`).

---

## 2. Recusa de LLM na nuvem

`LLM_BASE_URL` e o endpoint de embeddings são inspecionados em cada pedido.
Hosts conhecidos (`api.openai.com`, `api.anthropic.com`, `openrouter.ai`,
`cloud.langfuse.com`, …) devolvem `dependency_unavailable` **sem** a chamada
HTTP. Um vLLM on-prem (`http://gpu-host:8000/v1`) continua a ser aceite.

O mesmo filtro aplica-se ao Langfuse: só self-hosted.

---

## 3. Pseudonimização

Antes de o texto ir para o runtime, para o índice RAG ou para o log:

```
Contactar ana@acme.pt, NIF 196807050.
→ Contactar [EMAIL], NIF [NIF].
```

O SHA-256 do original fica em `promptHash`. O preview no log é o texto já
redigido (máx. 200 caracteres). Desligar: `AI_PII_REDACTION_ENABLED=false`
(só para depuração).

---

## 4. Auditoria e retenção

Cada turno de chat grava:

- na *audit trail* do operador (`ai.chat.turn`) — visível na consola de admin;
- em `ai_interactions` — linha estruturada com *hash*, preview, tools, modelo,
  latência, *flags* de injeção e tipos de PII.

`AI_INTERACTION_RETENTION_DAYS` (90 por omissão) apaga só esta tabela. As
linhas de `audit_log` **não** entram nesse *sweep*.

---

## 5. Observabilidade

Com `LANGFUSE_ENABLED=false` os traces ficam num buffer em processo
(inspecionável em testes). Para Langfuse self-hosted:

```bash
cd backend
docker compose -f docker-compose.yml -f docker-compose.langfuse.yml --profile ai-obs up
export LANGFUSE_ENABLED=true
export LANGFUSE_BASE_URL=http://localhost:3001
```

Não há export para Langfuse Cloud.

---

## 6. Avaliação

**CI (sempre):** `src/modules/ai/eval/` — PII, injeção, recusa de cloud,
*faithfulness* ≥ 0,8 quando todas as citações `[Título, §n]` existem nos
trechos recuperados. Não chama nenhum modelo.

**Opt-in, máquina com Ollama:**

```bash
npx promptfoo eval -c backend/eval/promptfoo.yaml
```

O YAML aponta só a `http://localhost:11434/v1`.

---

## 7. Rate limit e OWASP LLM Top 10 (2025)

| Risco | Mitigação nesta fase |
| --- | --- |
| Unbounded Consumption | `AI_RATE_LIMIT_PER_MINUTE` (chave `ai:{org}`), timeouts e teto de iterações já da Fase 1 |
| Prompt Injection | classificador + `AI_BLOCK_INJECTION`; RAG marcado `UNTRUSTED` |
| Sensitive Information Disclosure | PII; runtime local; tenant no servidor |
| Excessive Agency | tools só de leitura (Fases 1–4) |
| System Prompt Leakage | prompt só no servidor; injeção alta recusada |
| Misinformation | LLM não calcula; citações têm de bater no RAG |
| Supply Chain | sem SDK `openai`; `fetch` nativo; denylist de hosts |
| Vector/Embedding Weaknesses | PII antes de indexar; isolamento por `organizationId` |

---

## 8. Scheduler

No *worker*, desligado por omissão. Com `AI_SCHEDULER_ENABLED=true`:

1. Refresh ML por organização (anomalias, forecast, SLA e conformance por processo).
2. Contagem de documentos RAG *stale* (modelo de embeddings diferente do atual).
   O texto-fonte não está persistido, por isso o *reindex* automático continua
   a exigir o conteúdo (limitação da Fase 2).
3. *Sweep* de `ai_interactions` fora da janela de retenção.

---

## 9. Regulamento da IA (informativo, não é aconselhamento jurídico)

Ver o aviso em `GET /api/v1/ai/health` → `governance.transparencyNotice`
(art.º 50.º — o utilizador sabe que fala com IA).

Classificação prevista: **risco limitado**, desde que o produto se foque em
**processos, não em pessoas**. Avaliar desempenho de colaboradores individuais
pode cair no Anexo III (risco elevado). Manter humano no circuito; não
automatizar decisões laborais.

DPIA: tratar logs de eventos com identificadores de pessoas, retenção de
traces, base legal e papéis (cliente = responsável; InsideMap = subcontratante
em instalações no cliente). Envolver o DPO / CNPD.

Literacia em IA: quem opera o assistente deve conhecer alucinações, o papel
das tools e o facto de as respostas não serem decisões.

---

## 10. Variáveis novas

Ver `backend/.env.example`. Nenhuma liga a IA sozinha. `LLM_ENABLED`,
`RAG_ENABLED` e `ML_ENABLED` continuam `false`.

---

## 11. Testes

```bash
cd backend
npm test -- src/modules/ai/governance
npm test -- src/modules/ai/eval
npm test -- test/ai.e2e-spec.ts
```
