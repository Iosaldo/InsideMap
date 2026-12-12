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

Não ligar a flag em produção neste ciclo. Não há go-live de produção.

## O que não fazer

- Não chamar a conta live nem copiar `sk_live_` / `pk_live_`.
- Não criar Prices anuais. O checkout rejeita `interval=year`.
- Não ligar trial (`BILLING_TRIAL_DAYS` fica 0; quem quer experimentar usa o Free).
- Não alterar os Prices mensais live já existentes (só mapa).
- Não escrever valores de secrets no `render.yaml` (estão `sync: false`).
