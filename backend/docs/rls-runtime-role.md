# Papel de runtime sem BYPASSRLS

Runbook curto para o P0 de isolamento multi-tenant. Não altera valores reais
de ambiente — só o contrato que `DATABASE_URL` e `DIRECT_URL` têm de cumprir.

## Porque existe

As políticas `tenant_isolation` (com `FORCE ROW LEVEL SECURITY`) **não se
aplicam** a um papel com `BYPASSRLS` ou `SUPERUSER`. Em produção a API liga-se
como `postgres`, que tem `BYPASSRLS`, portanto o isolamento no Postgres nunca
correu. A aplicação continua a filtrar por `organizationId`; isto é a segunda
barreira, incluindo para `rag_document_sources`, `rag_document_chunks` e
`ml_predictions` (Katta IA / pgvector).

O papel de runtime chama-se `insidemap_app`: `LOGIN`, `NOINHERIT`, sem
superuser, sem `BYPASSRLS`. A password **não** vai na migração — define-se
fora de banda.

## DATABASE_URL vs DIRECT_URL

| Variável | Papel | Para que serve |
| --- | --- | --- |
| `DATABASE_URL` | `insidemap_app` | Nest / Prisma em runtime (`prisma.service.ts`). Pooler na porta 6543 com `?pgbouncer=true`. |
| `DIRECT_URL` | dono do schema (`postgres` no Supabase) | Só `prisma migrate deploy` no arranque (`render.yaml`). Sessão directa, porta 5432, sem pooler. |

A aplicação **nunca** lê `DIRECT_URL`. Mudar `DIRECT_URL` para `insidemap_app`
parte as migrações: o papel não é dono das tabelas e não cria objectos.

## Username do pooler Supavisor

O Supavisor (porta 6543, modo transacção) autentica com
`papel.project-ref`, não com o nome nu do papel.

- Role Postgres: `insidemap_app`
- Username no pooler: `insidemap_app.<project-ref>`
- Directo (`db.<project-ref>.supabase.co:5432`): `insidemap_app`

O sufixo `.project-ref` é encaminhamento do tenant no pooler; o Postgres
vê o papel `insidemap_app`. Percent-encode caracteres especiais da password.

Exemplos (password de placeholder):

```
# Runtime (pooler, transacção)
DATABASE_URL=postgresql://insidemap_app.<project-ref>:[PASSWORD]@aws-0-[REGION].pooler.supabase.com:6543/postgres?pgbouncer=true

# Migrações (dono do schema, sessão)
DIRECT_URL=postgresql://postgres:[OWNER-PASSWORD]@db.<project-ref>.supabase.co:5432/postgres
```

## Rollout

Ordem obrigatória. Não inverter os passos 3 e 4.

1. **Aprovar este PR** (Iyosaldo) e fazer merge para `InsideMap-V1`.
2. **Deploy do código + `prisma migrate deploy`** via `DIRECT_URL` (ainda
   `postgres`). Aplica RLS em `rag_*` / `ml_predictions` e cria
   `insidemap_app` **sem password**.
3. **Fora de banda**, no SQL editor do Supabase (ou `psql` como dono):
   ```sql
   ALTER ROLE insidemap_app PASSWORD '<gerada, longa>';
   ```
   Confirmar:
   ```sql
   SELECT rolname, rolsuper, rolbypassrls, rolcanlogin
   FROM pg_roles WHERE rolname = 'insidemap_app';
   -- esperado: f, f, t
   ```
4. **No Dashboard do Render**, mudar **só** `DATABASE_URL` para o papel
   `insidemap_app` (username `insidemap_app.<project-ref>` no pooler).
   **Não** tocar em `DIRECT_URL`. Reiniciar o serviço.
5. Verificar nos logs de arranque: **não** deve aparecer
   `PostgreSQL role bypasses row-level security`. Um `GET /health/ready`
   200 e um login de consola / ingestão com API key.

Janela: depois do passo 2 e antes do 4 as políticas já estão nas tabelas
RAG/ML, mas o runtime ainda é `postgres` (BYPASSRLS) — o isolamento no
Postgres só passa a valer no passo 4.

## Rollback

1. No Render, repor `DATABASE_URL` para o papel `postgres` (o valor
   anterior). Reiniciar. O isolamento no Postgres deixa de aplicar; a
   aplicação volta ao filtro por `organizationId`.
2. **Não** é necessário (nem desejável) dropar `insidemap_app` nem
   desligar RLS. As políticas fail-closed não afectam `postgres`.
3. Só reverter as migrações se houver um defeito nas políticas — isso é
   um `migrate` para trás, não um rollback de env.

## O que o Iyosaldo tem de aprovar

- [ ] Merge deste PR para `InsideMap-V1` (migrações + testes; **não** é o deploy).
- [ ] Password de `insidemap_app` gerada e guardada no sítio das secrets
      (não no git, não neste PR).
- [ ] Alteração de `DATABASE_URL` no Render **depois** de `migrate deploy`
      ter corrido no serviço que já inclui estas migrações.
- [ ] `DIRECT_URL` permanece o dono do schema.
- [ ] Follow-up (não neste PR): os `app.rls_bypass='on'` listados na
      descrição do PR — funções `SECURITY DEFINER` estreitas ou um papel
      de worker dedicado. Removê-los agora parte produção.

## Local

`docker compose` continua a ligar como `insightos` (superuser). A API
escreve o aviso de BYPASSRLS no arranque. Os testes de integração
(`rls-tenant-isolation.spec.ts`) criam uma password temporária para
`insidemap_app` e ligam-se como esse papel. CI aplica as migrações contra
Postgres + pgvector e corre-os.
