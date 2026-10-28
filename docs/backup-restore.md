# Cópia de segurança da Postgres de produção

> Documento em português europeu (pt-PT).

Cópia **diária**, **gratuita** e **cifrada** da base PostgreSQL de produção
(Supabase) via GitHub Actions. O dump contém dados pessoais: tratar o
ficheiro cifrado, a chave de decifragem e o acesso ao repositório como
material RGPD.

Este fluxo **não** substitui o PITR do Supabase nos planos Pro e superiores.
É a cópia que o operador controla, com retenção curta, para o caso de o
projecto Supabase ficar inacessível ou de ser preciso um restauro pontual
para ensaio.

---

## O que ficou decidido

| Tema | Escolha | Porquê |
| --- | --- | --- |
| Orquestração | GitHub Actions (`postgres-backup.yml`) | O repositório já é privado; o plano Free inclui minutos suficientes; `workflow_dispatch` permite um ensaio manual. |
| Horário | `0 3 * * *` (03:00 UTC) | 03:00 Europe/Lisbon no Inverno (WET). No horário de Verão (WEST) corre às 04:00 — «por volta das 03:00». |
| Cliente `pg_dump` | **PostgreSQL 17**, pinado | O Supabase reporta Postgres 17.x neste projecto. O *runner* Ubuntu pode ter o cliente 18 no PATH; o fluxo instala `postgresql-client-17` e usa `/usr/lib/postgresql/17/bin`. Confirma o *major* do servidor (`SHOW server_version`) e aborta se divergir. |
| Formato | Custom (`-Fc`), depois `age` | Permite `pg_restore` selectivo. O plain-text gzip seria maior e menos flexível. |
| Esquemas | `public`, `auth`, `storage` | `public` é o produto. `auth` traz `auth.users` e sessões GoTrue. `storage` traz o *catálogo* dos objectos, **não** os ficheiros dos buckets. |
| Ligação | Pooler de **sessão** (porta 5432) com `sslmode=require` | Os *runners* do GitHub são IPv4; a ligação directa do Supabase Free é IPv6. `pg_dump` precisa de sessão, não do pooler de transacção (6543). |
| Papel | `backup_reader` só de leitura | Evita pôr a palavra-passe `postgres` no GitHub. Ver SQL abaixo. |
| Destino | **Artefactos do GitHub Actions**, 14 dias | Ver comparação. |
| Cifra | `age` (chave pública X25519) | A chave **privada** nunca entra no GitHub. Palavra-passe (`BACKUP_ENCRYPTION_KEY`) é alternativa. |
| Sem segredos | O trabalho de produção termina a verde | Os passos de dump são saltados. O CI não fica vermelho à espera do Iyosaldo. |

---

## Destino: comparação e escolha

Todos os candidatos abaixo podem ficar a **0 €** e **privados**. A escolha
é o sítio onde o ficheiro cifrado *vive* durante ~14 dias.

| Opção | Custo 0 € | Privado | Poda aos 14 dias | Segredos extra | Notas |
| --- | --- | --- | --- | --- | --- |
| **Artefactos do GitHub Actions** | Sim, dentro de 500 MB (Free) | Sim (repositório privado) | Nativa (`retention-days: 14`) | Nenhum | Mesma conta que o código; acesso = colaboradores com leitura. |
| Repositório / *release* privado | Sim, mas o git trata mal binários | Sim | Manual (apagar *releases*) | PAT com escrita noutro repo | Inflaciona o histórico; um PAT de escrita é um risco maior que um artefacto. |
| Cloudflare R2 (escalão Free) | 10 GB-mês + operações incluídas | Sim (bucket privado) | Regras de ciclo de vida ou *script* | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Melhor teto (10 GB) e domínio de falha diferente do GitHub. Exige conta Cloudflare. |
| Backblaze B2 (10 GB) | 10 GB | Sim | *Script* de poda | chave + *bucket* | Parecido com o R2; o tráfego de saída deixa de ser gratuito acima de 3× o armazenamento. |
| Google Drive | 15 GB partilhados com o Drive pessoal | Sim, se a pasta não for partilhada | Manual / *rclone* | OAuth (serviço ou *refresh token*) | Mau encaixe em CI: tokens a expirar, pasta fácil de partilhar por engano. |

**Escolha: artefactos do GitHub Actions.** Razões:

1. **0 € sem segunda conta.** O Iyosaldo não precisa de Cloudflare, Backblaze
   nem Google para ligar o fluxo. Os únicos segredos são a URL da base e o
   destinatário `age`.
2. **Privado por construção.** O repositório é privado; os artefactos só são
   descarregáveis por quem já lê o código.
3. **Poda automática.** `retention-days: 14` apaga a 15.ª cópia sem um job
   extra. São ~14 cópias diárias.
4. **Já está fora do Supabase.** A produção vive na Supabase; a cópia vive
   no GitHub. Um apagão do projecto de base não leva as cópias.
5. **Teto de 500 MB no GitHub Free.** 14 dumps cifrados têm de caber nesse
   orçamento (partilhado com GitHub Packages). Um dump de 20 MB × 14 ≈ 280 MB.
   Se o ficheiro cifrado passar ~30 MB de forma sustentada, mudar para o R2
   (10 GB, ainda 0 €) — os *scripts* de dump/cifra não mudam, só o passo de
   envio.

Não se enviam dumps para o git, para *releases*, nem para o Drive.

---

## Segredos (só os nomes)

Criar em **Settings → Secrets and variables → Actions** da conta/repositório.
**Nunca** os escrever no código, em `git`, nem em logs. O fluxo mascara com
`::add-mask::` a URL, a palavra-passe extraída, o destinatário e a
palavra-passe `age`.

### Obrigatórios para a cópia correr

| Nome | Conteúdo |
| --- | --- |
| `SUPABASE_BACKUP_DB_URL` | URL `postgresql://` do papel `backup_reader`, **pooler de sessão** (porta 5432) ou ligação directa, com `sslmode=require`. |
| `BACKUP_AGE_RECIPIENT` | Chave **pública** `age` (`age1…`). |

### Alternativa de cifra

| Nome | Conteúdo |
| --- | --- |
| `BACKUP_ENCRYPTION_KEY` | Palavra-passe para `age -p`, **só** se não existir `BACKUP_AGE_RECIPIENT`. A chave pública é preferível: a privada nunca fica no GitHub. |

### Opcionais — alerta por correio

O fluxo já fica **vermelho** quando a cópia falha. O GitHub envia correio a
quem tiver notificações de Actions ligadas (Settings → Notifications →
Actions). Para reutilizar o *webhook* de correio da API
(`EMAIL_WEBHOOK_URL`: POST JSON `{ from, to, subject, text }`):

| Nome | Conteúdo |
| --- | --- |
| `BACKUP_ALERT_WEBHOOK_URL` | URL do *webhook* (pode ser o mesmo da API). |
| `BACKUP_ALERT_FROM` | Remetente, p.ex. `ops@domínio`. |
| `BACKUP_ALERT_EMAIL` | Destinatário do alerta. |

Sem estes três, o passo de alerta é ignorado e o vermelho no Actions continua
a ser o sinal.

Não há credenciais de destino: os artefactos usam o `GITHUB_TOKEN` do
próprio fluxo.

---

## Preparar a produção (Iyosaldo)

Não correr isto a partir deste agente. São passos manuais no projecto
Supabase de produção.

### 1. Gerar o par `age`

Na máquina do operador, **não** no GitHub:

```bash
age-keygen -o insidemap-backup-age.key
```

A linha `age1…` é a pública — vai para `BACKUP_AGE_RECIPIENT`. O ficheiro
`insidemap-backup-age.key` (privada) fica no gestor de palavras-passe, fora
do repositório e fora dos *secrets* do GitHub.

### 2. Criar o papel `backup_reader`

No SQL Editor, como `postgres`. Palavra-passe forte, gerada à parte, **não**
a mesma do papel `postgres`:

```sql
CREATE ROLE backup_reader LOGIN PASSWORD '<palavra-passe-forte>' BYPASSRLS;
GRANT pg_read_all_data TO backup_reader;
ALTER ROLE backup_reader SET default_transaction_read_only = on;
```

Cópia versionada (sem palavra-passe) em
[`scripts/backup/create-backup-role.sql`](../scripts/backup/create-backup-role.sql).

Porquê `BYPASSRLS`: o `pg_dump` desliga o RLS da sessão e exporta todas as
linhas ou nenhuma. Sem `BYPASSRLS` a primeira tabela com política (o
InsideMap usa `FORCE ROW LEVEL SECURITY`) aborta o dump. `pg_read_all_data`
abre `public`, `auth` e `storage`. Large objects ficam de fora
(`--no-large-objects`).

O papel ainda consegue, em teoria, desligar `default_transaction_read_only`
na sessão e (se `pg_net` estiver activo) enfileirar HTTP. Não é um
superutilizador e não deve ser o papel da API (`insidemap_app`).

### 3. Montar `SUPABASE_BACKUP_DB_URL`

No painel Supabase: **Connect → Session pooler** (porta 5432, IPv4). Trocar
o utilizador `postgres.<ref>` por `backup_reader.<ref>`. Acrescentar
`sslmode=require` se a URL não o trouxer.

```text
postgresql://backup_reader.<PROJECT-REF>:<palavra-passe>@aws-0-<região>.pooler.supabase.com:5432/postgres?sslmode=require
```

Percent-encode caracteres especiais da palavra-passe (`@`, `/`, `#`, `%`).

Ligação directa (`db.<ref>.supabase.co:5432`) só se o projecto tiver IPv4
(add-on). Os *runners* do GitHub não falam IPv6.

Não usar a porta 6543 (pooler de transacção): o `pg_dump` precisa de sessão.

### 4. Colar os segredos no GitHub

Settings → Secrets and variables → Actions → New repository secret. Só os
nomes da tabela acima. Confirmar com um `workflow_dispatch` em
Actions → `postgres-backup` → Run workflow.

---

## Correr à mão

1. GitHub → **Actions** → **postgres-backup** → **Run workflow**.
2. O trabalho **Ensaio local** corre sempre no `workflow_dispatch` (Postgres
   17 efémera, sem produção).
3. O trabalho **Cópia de produção** só faz o dump se
   `SUPABASE_BACKUP_DB_URL` e um método de cifra existirem; senão regista a
   omissão e termina a verde.
4. O artefacto chama-se `insidemap-pg-<run_id>` e contém
   `insidemap-<timestamp>Z.dump.age`. Expira ao fim de 14 dias.

O `cron` do GitHub **só corre no ramo predefinido** do repositório. Se a
produção continuar em `InsideMap-V1` e o predefinido for `main`, ou o ramo
predefinido passa a `InsideMap-V1`, ou o fluxo é fundido em `main`, ou
dispara-se `workflow_dispatch` no ramo certo. Sem isso a cópia diária não
arranca.

Descarregar:

```bash
gh run download <run_id> --name insidemap-pg-<run_id>
```

Ou o botão *Artifacts* na página do run.

---

## Restaurar para uma base de ensaio

**Nunca** restaurar em cima da produção. Usar um projecto Supabase
descartável ou um Postgres 17 local.

```bash
# 1. Decifrar (chave privada age, no operador — não no GitHub)
age -d -i insidemap-backup-age.key -o insidemap.dump insidemap-YYYYMMDDThhmmssZ.dump.age

# 2. Restauro local (base scratch já criada, Postgres 17)
export PGSSLMODE=require   # ou disable em localhost
pg_restore --no-owner --no-privileges --dbname=scratch insidemap.dump
```

Atalho com o script do repositório (URL da *scratch*, nunca a de produção):

```bash
export SUPABASE_BACKUP_DB_URL='postgresql://…scratch…'
export BACKUP_DUMP=./insidemap-YYYYMMDDThhmmssZ.dump.age
export BACKUP_AGE_IDENTITY=./insidemap-backup-age.key
./scripts/backup/restore.sh
```

O cliente `pg_restore` tem de ser **17** (o mesmo *major* do dump). Instalar:

```bash
./scripts/backup/install-client.sh 17
```

### O que o dump não traz

- Ficheiros dos buckets Storage (só metadados em `storage.*`).
- Palavras-passe dos papéis.
- Segredos do Vault em claro (`backup_reader` não os decifra).
- Objectos grandes (`--no-large-objects`).
- Redis / filas: o stream é descartável; o runbook em
  `docs/change-plans.md` (WP-6.4) trata o *replay* a partir de eventos
  ainda não publicados.

Um restauro real para um projecto Supabase novo pode queixar-se de
extensões, papéis internos ou `GRANT` a papéis que não existem na scratch.
Correr sem `--exit-on-error`, ler o relatório, e preferir um projecto
Supabase de ensaio em vez de um Postgres «nu» quando o objectivo é validar
`auth`/`storage`. O ensaio do CI cobre os três esquemas com tabelas
mínimas, não o catálogo interno da Supabase.

Confirmar o ensaio:

```sql
SELECT count(*) FROM public.organizations;
SELECT count(*) FROM auth.users;
```

Apagar a scratch no fim. O dump decifrado em disco também: `shred -u insidemap.dump`.

---

## Minutos do GitHub Actions (plano Free, repositório privado)

O GitHub Free inclui **2 000 minutos/mês** e **500 MB** de armazenamento
de artefactos (partilhado com Packages) em repositórios privados. *Runners*
Linux contam 1×.

| Situação | Duração típica | × 30 dias |
| --- | --- | --- |
| Segredos ainda não criados (só o passo de verificação) | ~10–20 s | ~5–10 min |
| Cópia real (instalar cliente 17 + `pg_dump` + `age` + envio) | ~3–5 min, bases pequenas | ~90–150 min |
| Ensaio local em *pull request* / `workflow_dispatch` | ~2–3 min, só quando este fluxo muda | residual |

A cópia diária consome **cerca de 5–8 %** dos 2 000 minutos, com folga para
o `backend-ci` e o `console-ci`. Se o dump crescer (tabela `events`,
*embeddings* pgvector), o tempo e os 500 MB sobem — aí muda-se o destino
para o R2, não a frequência.

O horário (03:00 UTC) evita coincidir com o uso diurno da consola. Um
`pg_dump` de sessão não bloqueia escritas; mesmo assim corre na madrugada.

---

## RGPD

O dump é uma **cópia de dados pessoais**: endereços em `users` e
`auth.users`, sessões, tokens (só *digests*, mas mesmo assim identificadores),
eventos operacionais que podem identificar uma pessoa, preferências,
registos de auditoria.

| Controlo | Como está feito |
| --- | --- |
| Cifra em repouso | `age` (X25519) **antes** do envio. O artefacto no GitHub é texto cifrado. Sem a chave privada (ou a palavra-passe), o ficheiro não é legível. |
| Cifra em trânsito | `sslmode=require` na ligação à Postgres; HTTPS no envio do artefacto. |
| Retenção | 14 cópias diárias. O GitHub apaga o artefacto ao 14.º dia. Não há arquivo de longo prazo neste fluxo. |
| Minimização | Só `public`, `auth`, `storage`. Sem large objects. Sem buckets. Sem Redis. |
| Quem acede ao cifrado | Colaboradores com leitura neste repositório privado (podem *descarregar* o `.age`). Administradores do repositório. O GitHub, enquanto subprocessador dos artefactos. |
| Quem acede ao claro | Só quem tiver a chave privada `age` (Iyosaldo / operador). Essa chave **não** está nos *secrets*. Quem tem `SUPABASE_BACKUP_DB_URL` consegue um dump *novo*, não decifrar os antigos (com chave pública). |
| Finalidade | Continuidade e ensaio de restauro. Não é uma exportação a um titular; não é conservação de longo prazo. |
| Apagamento | Esperar os 14 dias, ou apagar artefactos à mão em Actions. Um restauro de ensaio apaga-se ao destruir a scratch. |
| Subprocessadores deste fluxo | GitHub (Actions + artefactos), Supabase (origem). |

Não chamar a isto «conformidade RGPD». São controlos: cifra, retenção curta,
acesso restrito, finalidade limitada. Um pedido de apagamento de um titular
não se resolve a apagar *backups* globais — vê WP-6.7 em
`docs/change-plans.md`.

Se um artefacto ou a chave privada vazarem: rodar a palavra-passe de
`backup_reader`, gerar um par `age` novo, actualizar `BACKUP_AGE_RECIPIENT`,
apagar artefactos ainda dentro dos 14 dias, e tratar o incidente como fuga
de dados pessoais.

---

## Ficheiros

| Caminho | Função |
| --- | --- |
| `.github/workflows/postgres-backup.yml` | Agendamento, `workflow_dispatch`, ensaio em PR. |
| `scripts/backup/dump.sh` | `pg_dump -Fc` + `age`. |
| `scripts/backup/restore.sh` | `age -d` + `pg_restore`. |
| `scripts/backup/pg_env.py` | URL → variáveis libpq; `::add-mask::`. |
| `scripts/backup/install-client.sh` | Cliente PostgreSQL 17 (PGDG). |
| `scripts/backup/create-backup-role.sql` | SQL para o Iyosaldo. |
| `scripts/backup/smoke-test.sh` | Ensaio local dos três esquemas. |
