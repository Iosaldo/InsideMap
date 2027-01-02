# Checklist de go-live Stripe (sandbox test-mode)

Este documento é o passo **depois** do código. Não é um go-live de produção.
Não usar a conta live. Não colar chaves neste repositório.

Iyosaldo ainda tem de **criar a sandbox Stripe em test-mode**. Sem essa
conta, `stripe listen` / `stripe trigger` não têm destino.

## Pré-requisitos (Iyosaldo)

1. Criar (ou recuperar) uma conta Stripe **test-mode** dedicada. Não a conta live.
2. Instalar a [Stripe CLI](https://docs.stripe.com/stripe-cli).
3. `stripe login` contra essa sandbox.
4. No Dashboard test-mode: Products / Prices. Os Prices mensais usam
   `lookup_key` `starter_month`, `growth_month`, `business_month`.
   Correr só contra test-mode:

   ```bash
   cd backend
   node scripts/stripe-create-prices.mjs --dry-run   # zero chamadas
   STRIPE_SECRET_KEY=sk_test_… node scripts/stripe-create-prices.mjs
   ```

   `--dry-run` não chama a API. O script sem `--dry-run` é o único sítio
   em que um operador deve falar com Stripe, e só com `sk_test_`.
5. Preencher no Render (Dashboard, não no `render.yaml`):
   `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_*_MONTH`.
   Deixar `STRIPE_PRICE_*_YEAR` vazio. `BILLING_TRIAL_DAYS=0`.
   **`BILLING_AUTOMATIC_TAX=false`** até haver registo de IVA no Stripe Tax.

## Webhook

O provider envia `Stripe-Version: 2024-06-20`. O endpoint no Dashboard
**tem** de ser criado com a mesma `api_version`. Sem isso, o payload
diverge do parser.

Eventos a subscrever:

- `checkout.session.completed`
- `checkout.session.expired`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `customer.subscription.trial_will_end` (no-op; não há trial)
- `invoice.paid`
- `invoice.payment_failed`
- `invoice.payment_action_required`

URL: `https://<api>/api/v1/billing/webhooks/stripe`

### Stripe CLI (sandbox)

Encaminhar para a API local ou de preview. A CLI usa a API version da
conta; confirmar que a sandbox está em 2024-06-20 ou criar o endpoint
pelo Dashboard com essa versão.

```bash
stripe listen --forward-to localhost:4000/api/v1/billing/webhooks/stripe
```

Guardar o `whsec_…` que a CLI imprime em `STRIPE_WEBHOOK_SECRET`.

Disparar eventos de teste (ainda sandbox):

```bash
stripe trigger checkout.session.completed
stripe trigger customer.subscription.updated
stripe trigger invoice.payment_failed
stripe trigger checkout.session.expired
```

Um handler que falha **tem** de devolver 5xx para o Stripe repetir. O
id do evento só fica gravado depois de sucesso.

## Stripe Tax / IVA

Não há ainda registo de IVA no Stripe Tax. Por isso:

| `BILLING_AUTOMATIC_TAX` | Comportamento |
| --- | --- |
| `false` (predefinição) | Checkout e updates de subscription **não** enviam `automatic_tax`. `tax_id_collection` e `billing_address_collection` continuam. |
| `true` | Envia `automatic_tax[enabled]=true`. Só depois do IVA estar registado no Dashboard Stripe Tax (test-mode primeiro). |

Não ligar a flag até o passo 2 da secção seguinte estar cumprido. Este
repositório não faz go-live de produção.

## Depois de abrir atividade nas Finanças

Checklist para o Iyosaldo **depois** do início de atividade. Este PR não
executa nenhum destes passos. Não inventar NIF, nome legal, política de
reembolso nem chaves. Não colar secrets aqui.

- [ ] **Registar IVA de Portugal no Stripe Tax.** Dashboard → Tax →
      Registrations → Portugal (PT). Confirmar o endereço de origem e as
      definições de imposto na conta. Só avançar quando o registo estiver
      **activo**.
- [ ] **`BILLING_AUTOMATIC_TAX=true` no env da API** (Render, só o Iyosaldo),
      **depois** do registo Stripe Tax estar activo. Até lá a flag fica
      `false` (predefinição). Não alterar produção a partir deste PR.
- [ ] **Preencher nome legal, NIF e política de reembolso** em
      `src/lib/site.ts`, substituindo os placeholders `TODO:` introduzidos
      no PR #54. Não inventar valores; só copiar o que a Finanças / a
      entidade já tiverem publicado.
- [ ] **Chaves live no Render, nunca no git.** `render.yaml` continua
      `sync: false`. O Iyosaldo define-as via secret-request no Dashboard:
      chave secreta **restrita** (`sk_live_…`, não a chave secreta padrão),
      `STRIPE_WEBHOOK_SECRET` de um endpoint **live** criado com
      `api_version` **2024-06-20**, e IDs de Price live (`STRIPE_PRICE_*_MONTH`)
      **ou** `lookup_key` `starter_month` / `growth_month` / `business_month`.
      `STRIPE_PRICE_*_YEAR` continua vazio. Sem `sk_live_` / `whsec_` /
      `price_` neste repositório.
      Ids `cus_` gravados em test-mode **não existem** na conta live. Depois
      da troca de chaves, `GET /billing` deixa de responder 503: devolve
      zero faturas e um aviso no log (organization id; nunca a chave).
      Checkout, portal e `ensureCustomer` criam um Customer live com o mesmo
      `metadata.organizationId` (um por organização) e persistem o novo id.
      Não copiar `cus_` de test-mode para produção.
- [ ] **Smoke test live** de um checkout + portal + entrega do webhook,
      antes de anunciar. Confirmar que o evento chega a
      `/api/v1/billing/webhooks/stripe` e que o handler responde 2xx só
      depois de persistir. Sem anúncio até este passo passar.

## O que não fazer

- Não chamar a conta live nem copiar `sk_live_` / `pk_live_` **neste ciclo de código**.
  Live só pelo Iyosaldo, no Dashboard Render, depois da checklist acima.
- Não criar Prices anuais. O checkout rejeita `interval=year`.
- Não ligar trial (`BILLING_TRIAL_DAYS` fica 0; quem quer experimentar usa o Free).
- Não alterar os Prices mensais live já existentes (só mapa).
- Não escrever valores de secrets no `render.yaml` (estão `sync: false`).
- Não inventar nome legal, NIF ou política de reembolso.
