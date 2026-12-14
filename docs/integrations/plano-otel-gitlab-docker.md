# Plano: conectores OpenTelemetry, GitLab e Docker

Os três seguem o guia [adding-provider.md](adding-provider.md): um `SourceAdapter`, um `ConnectorProvider` quando há autenticação, uma linha em `catalogue.ts` e o registo em `app.module.ts`. O pipeline, os detetores e o armazenamento não mudam, porque só veem `NormalizedEvent`.

**Ordem recomendada:** GitLab → OpenTelemetry → Docker.
- O GitLab é quase uma cópia do GitHub, por isso é o que tem menos risco e mais valor.
- O OpenTelemetry precisa de uma mudança pequena no pipeline (lotes).
- O Docker precisa de um agente no servidor do cliente.

Todo o trabalho sai do `InsideMap-V1` e volta para ele por PR.

---

## 1. GitLab (tamanho M)

**O que entra:** merge requests, pushes, pipelines, jobs, deployments, criação e remoção de tags e branches. É o mesmo leque do GitHub, para que os detetores existentes funcionem sem alterações.

**Autenticação:** OAuth (`authMode: "oauth"`), com o âmbito `api`. O `read_api` não chega para criar o webhook do projeto. Isto é um âmbito largo, como acontece no GitHub, e tem de ficar explicado em `grantSummary`.

**Passos**
1. `gitlab.adapter.ts`:
   - Identidade nos cabeçalhos: `X-Gitlab-Event`, e como id do evento o `Idempotency-Key`, com `X-Gitlab-Event-UUID` como recurso. Rejeitar o pedido se nenhum vier.
   - `object_kind` mais `object_attributes.action` ou `status` dão o `eventType`. O resultado sai de `inferOutcome([status, action])`.
   - `correlationId`: o SHA do commit (`checkout_sha`, `object_attributes.sha`, `last_commit.id`).
   - `durationMs`: `object_attributes.duration` (vem em segundos, multiplicar por 1000).
   - Branch e tag em `metadata.ref` e `refType`. Reaproveitar a ideia de `github-ref.ts` para tirar o prefixo `refs/heads/`.
2. **Assinatura:** o GitLab não faz HMAC por omissão. Manda o segredo tal e qual em `X-Gitlab-Token`. É preciso:
   - acrescentar o esquema `"gitlab"` ao `SignatureScheme`, com uma comparação em tempo constante contra o segredo do registo, e mapear `gitlab` no `SCHEME_BY_SOURCE` do `webhook.guard.ts`;
   - **verificar** se a versão de GitLab do cliente já suporta webhooks assinados. Se suportar, preferir esse método.
3. `gitlab.connector.ts`, a partir do `github.connector.ts`:
   - `authorize` e `exchange` com PKCE, mais `refresh`, porque os tokens do GitLab expiram ao fim de 2 h. O GitHub não tem refresh.
   - `listResources`: `GET /projects?membership=true&min_access_level=40`.
   - `subscribe`, `syncSubscription` e `unsubscribe` sobre `/projects/:id/hooks`.
4. **GitLab self-managed:** o URL base fica guardado por integração, e o host tem de passar pela mesma proteção de `postgres.host.ts` (recusar endereços de metadados e redes privadas em produção). Na primeira versão pode ficar só o gitlab.com.
5. **Configuração:** acrescentar `GITLAB_CONNECTOR_CLIENT_ID` e `GITLAB_CONNECTOR_CLIENT_SECRET` ao `configurationSchema`. Sem eles, a API responde 503, tal como o GitHub.
6. **Catálogo:** adicionar a entrada `gitlab` e a da landing em `enterprise-systems.tsx`.
7. **Testes:**
   - adapter com cargas reais (MR, pipeline, push, tag);
   - token inválido dá 401;
   - isolamento entre tenants;
   - o GET nunca devolve o segredo;
   - o refresh do token.

**Risco:** o âmbito `api` dá escrita sobre todos os projetos da conta. O texto tem de dizer isso claramente.

---

## 2. OpenTelemetry (tamanho L)

Isto é **ingerir a telemetria dos clientes**. Não é instrumentar o próprio InsideMap: isso é o WP-6.1 em `change-plans.md`, um trabalho separado.

**O que entra:** spans e logs em OTLP/HTTP (`/v1/traces` e `/v1/logs`). Métricas ficam de fora da primeira versão, porque não se transformam bem em eventos de processo.

**Autenticação:** um coletor OTel não sabe fazer HMAC, mas sabe mandar cabeçalhos. A solução é usar a chave de API que já existe, no exporter `otlphttp` com `headers: { Authorization: "Bearer <chave>" }`, através do `ApiKeyAuthenticator`. No catálogo isto corresponde a `authMode: "api_key"`. Não precisa de OAuth nem de connector com `subscribe`.

**Passos**
1. **Lotes:** um pedido OTLP traz centenas de spans, e hoje o `normalize` devolve um único evento.
   - A mudança mais pequena é acrescentar ao `SourceAdapter` um `normalizeMany?(input): NormalizedEvent[]` opcional, e pôr o `IngestionService` a usá-lo quando existir.
   - Cada evento continua a ter a sua própria chave de idempotência.
2. **Rotas:** `POST /otlp/v1/traces` e `POST /otlp/v1/logs`, com `RateLimitGuard` e a chave de API.
   - Aceitar `Content-Type: application/json` e `Content-Encoding: gzip`, porque o coletor comprime por omissão.
   - **Protobuf fica fora da v1.** O coletor configura-se com `encoding: json` e assim não se acrescenta nenhuma dependência.
   - Responder no formato OTLP: um `partialSuccess` com os eventos rejeitados.
3. `otel.adapter.ts`:
   - `sourceEventId`: `traceId:spanId` para spans, e para logs um hash de `traceId`, `timeUnixNano` e do corpo.
   - `correlationId`: o `traceId`. É isto que liga os eventos de serviços diferentes no mesmo processo.
   - `eventType`: `span.<name>` ou `log.<severityText>`.
   - `entityType` e `entityId`: o atributo de recurso `service.name`, mais `http.route` ou `messaging.destination.name` quando existirem.
   - `outcome`: `status.code = 2` (ERROR) dá `failure`; `SEVERITY_NUMBER` ≥ 17 dá `failure`; um span com `exception` dá `failure`.
   - `durationMs`: `(endTimeUnixNano - startTimeUnixNano) / 1e6`. Usar BigInt ou string, porque os nanossegundos não cabem num `number`.
   - `payload`: só os atributos, passados por `redactSensitive`. Nunca o corpo inteiro do log.
4. **Volume:** o Render free tem 512 MB, e o OTel gera muito mais do que os webhooks.
   - Por omissão, guardar só os spans raiz (sem `parentSpanId`), os spans com erro e os logs WARN ou acima.
   - Isto fica numa definição por integração, e o resto descarta-se no adapter.
   - Limite do corpo: 1 MB por pedido. Acima disso, responder 413.
5. **Documentação:** um exemplo de `otel-collector.yaml` com o exporter `otlphttp` e os filtros recomendados.
6. **Testes:**
   - cargas OTLP JSON reais;
   - gzip;
   - nanossegundos sem perda de precisão;
   - lote misto com eventos válidos e inválidos dá `partialSuccess`;
   - chave revogada dá 401.

**Risco:** o volume e o custo. É preciso medir a latência de ingestão e a profundidade da fila com tráfego real antes de abrir isto aos clientes.

---

## 3. Docker (tamanho M)

"Docker" pode querer dizer duas coisas. Só uma delas vale a pena.

- **Docker Hub webhooks (image push): não fazer.**
  - Os pedidos não vêm assinados, por isso a única proteção seria o URL ser secreto, o que contradiz o `WebhookGuard`.
  - O conteúdo é pobre: só diz que alguém publicou uma imagem.
  - Para builds, o GitHub e o GitLab já cobrem o caso.
- **Eventos do Docker Engine: fazer.** São estes eventos:
  - de contentores: `die`, `oom`, `restart`, `health_status: unhealthy`, `kill`;
  - de imagens: `pull`.

  É aqui que se veem processos a falhar em produção.

**Arquitetura:** o socket do Docker é local, e o InsideMap não o consegue alcançar de fora (nem deve). Por isso é preciso um **agente pequeno** no servidor do cliente:
- lê `docker events --format '{{json .}}'`, ou `GET /events` no socket;
- envia os eventos em lotes para `POST /webhooks/docker/:handle`;
- assina com o esquema `insightos` que já existe, porque o agente é nosso e sabe fazer HMAC.

**Passos**
1. `docker.adapter.ts`:
   - `sourceEventId`: hash de `id`, `timeNano` e `Action`. O Docker não tem id de evento, e o `timeNano` torna-o único por contentor.
   - `eventType`: `container.die`, `container.oom`, e assim por diante.
   - `entityType`: `container`. `entityId`: o nome do contentor, ou o rótulo `com.docker.compose.service` quando existir. O id do contentor muda a cada deploy, e isso partiria os baselines.
   - `outcome`:
     - `die` com `exitCode` diferente de 0, ou `oom`, dá `failure`;
     - `die` com exit 0 dá `neutral`;
     - `restart` dá `retry`;
     - `health_status: unhealthy` dá `degraded`.
   - `correlationId`: o rótulo `com.docker.compose.project`, ou o rótulo de imagem `org.opencontainers.image.revision` (o SHA do commit). Este último liga o contentor ao deploy do GitHub ou do GitLab.
   - Nunca guardar `Actor.Attributes` sem filtrar, porque pode trazer variáveis de ambiente. Guardar só os rótulos de uma lista permitida.
2. **Agente:** `scripts/docker-events-forwarder.mjs`, em Node sem dependências (`http` sobre o socket mais `crypto` para o HMAC).
   - Imagem oficial com o socket montado só para leitura: `-v /var/run/docker.sock:/var/run/docker.sock:ro`.
   - Filtra na origem só as ações acima.
   - Reenvia com backoff, e mantém um buffer em memória com limite.
3. **Catálogo:** `authMode: "webhook_handover"`, com o comando `docker run` gerado pelo assistente (handle e segredo).
4. **Testes:**
   - adapter com eventos reais de `docker events`;
   - exit 0 contra exit diferente de 0;
   - OOM;
   - os rótulos fora da lista permitida não são guardados;
   - HMAC inválido dá 401.

**Risco:** montar `docker.sock` dá root ao host, mesmo em `:ro`, porque a API continua acessível. Isto tem de estar documentado. A alternativa mais segura é um proxy do socket que só deixa passar `GET /events`. Recomendar isso para produção.

---

## Fora destes planos (de propósito)

- Métricas OTLP e protobuf.
- Docker Hub, Kubernetes (seria um conector à parte, a partir de `kubectl get events`), Docker Swarm.
- Polling da API do GitLab para histórico (`initialSync`). Fica para depois, se os clientes pedirem.
