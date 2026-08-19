# API

Base path `/api/v1`. Interactive schema at `/api/v1/docs` outside production.

## Envelopes

Success:

```json
{
  "data": {},
  "meta": {
    "requestId": "…",
    "generatedAt": 1772000000000,
    "pagination": { "nextCursor": null, "hasMore": false, "limit": 50 }
  }
}
```

Error:

```json
{
  "error": {
    "code": "signal_not_found",
    "message": "Signal not found",
    "detail": "No signal matched the request.",
    "requestId": "…"
  }
}
```

Clients branch on `code`; `message` is for humans and may be reworded. Error
bodies never contain stack traces.

### Codes

| Code | Status | Meaning |
| --- | --- | --- |
| `validation_failed` | 400 | Query or path parameters are invalid |
| `unsupported_source` | 400 | No adapter registered for that source |
| `unauthenticated` | 401 | No credential presented |
| `invalid_api_key` | 401 | Key unknown, revoked or expired — deliberately indistinguishable |
| `invalid_signature` | 401 | Webhook signature missing, stale or wrong |
| `invalid_provisioning_token` | 401 | Provisioning token presented but wrong |
| `permission_denied` | 403 | Credential lacks a required scope |
| `not_found` / `signal_not_found` / `event_not_found` | 404 | Absent, or belongs to another tenant |
| `slug_taken` | 409 | Another organization already holds that slug |
| `payload_too_large` | 413 | Body exceeds `MAX_EVENT_PAYLOAD_BYTES` |
| `invalid_payload` | 422 | Body does not satisfy the event schema |
| `rate_limited` | 429 | Organization quota exceeded |
| `internal_error` | 500 | Unexpected; details are logged, not returned |

## Authentication

Every endpoint requires a credential except `POST /auth/login`,
`POST /auth/refresh` and the health probes. Provider webhooks take no
first-party credential but must carry a valid signature.

**API key** — `X-API-Key: iok_<prefix>_<secret>` (or `Authorization: Bearer`).
Authorization comes from the scopes stored on the key: `events:write`,
`signals:read`, `signals:write`, and the rest listed in
`src/modules/auth/authorization.ts`.

**Session** — `Authorization: Bearer <access token>`, from `POST /auth/login`.
Authorization comes from the caller's role in the organization, re-read on every
request, so a demotion or a revocation takes effect immediately.

**Webhook signature** — for provider deliveries, which cannot hold an API key.
The integration handle appears in the URL and the HMAC proves the body.

**Provisioning token** — `X-Provisioning-Token: <token>`, for `POST /accounts`
alone. An operator credential, not a tenant one: account creation is the one
operation that cannot present a tenant credential, because it is what produces
one. Unset `PROVISIONING_TOKEN` disables the endpoint outright rather than
leaving it open. The header is deliberately absent from the CORS allowlist: this
is a server-to-server call, and an operator token belongs nowhere near a browser.

---

## `POST /accounts`

Create an organization and its first API key. Requires the provisioning token.

```json
{
  "name": "Northwind Traders",
  "slug": "northwind",
  "plan": "business",
  "region": "eu-west-1"
}
```

Only `name` is required. `slug` is derived from the name when omitted —
lower-cased, diacritics folded (`Böhm Logística` → `bohm-logistica`), punctuation
collapsed to single hyphens. A name with no Latin form yields no slug and is
rejected rather than assigned a generated one, so supply `slug` explicitly for
those. Slugs are 3–40 characters, `^[a-z0-9]+(?:-[a-z0-9]+)*$`, and a set of
platform names (`api`, `admin`, `www`, …) is reserved. `plan` is `trial`,
`business` or `enterprise`, defaulting to `trial`; `region` defaults to
`eu-west-1`. The schema is **strict** — unknown fields are rejected.

**201 Created**

```json
{
  "data": {
    "organization": {
      "id": "org_01J…",
      "name": "Northwind Traders",
      "slug": "northwind",
      "plan": "business",
      "region": "eu-west-1",
      "createdAt": 1772000000000
    },
    "apiKey": {
      "id": "key_01J…",
      "name": "bootstrap",
      "prefix": "9f2c1d4b7a3e",
      "scopes": ["events:write", "signals:read", "signals:write"],
      "createdAt": 1772000000000,
      "plaintext": "iok_9f2c1d4b7a3e_…"
    },
    "webhookSecret": "whsec_…"
  }
}
```

`plaintext` and `webhookSecret` are served here and never again. The key is
stored only as a SHA-256 digest, so it cannot be recovered even from the
database; the webhook secret is stored in full because HMAC verification needs
it, but no endpoint returns it. Losing either means issuing a new key, not
looking the old one up.

The organization and its key are written in one transaction: there is no state
in which a tenant exists without a way to reach it.

`409 slug_taken` when the slug is held by another organization. The organization
that holds it is not described — only that the name is unavailable.

---

## `POST /events`

Ingest a first-party event. Requires `events:write`.

```json
{
  "source": "checkout-service",
  "eventType": "checkout.payment.completed",
  "timestamp": "2026-08-15T10:00:00.000Z",
  "sourceEventId": "evt_abc123",
  "entityType": "order",
  "entityId": "ord_991",
  "correlationId": "corr_77",
  "outcome": "success",
  "durationMs": 210,
  "message": "Payment captured",
  "payload": { "amount": 4900 },
  "metadata": {}
}
```

`source` and `eventType` are required; `timestamp` accepts ISO-8601, epoch
seconds or epoch milliseconds. `outcome` is one of `success`, `failure`, `retry`,
`timeout`, `degraded`. The schema is **strict** — unknown fields are rejected so a
typo is reported rather than silently dropped. That includes `organizationId`,
which is always taken from the credential.

**202 Accepted**

```json
{ "data": { "eventId": "evt_01J…", "duplicate": false, "processId": "checkout" } }
```

`duplicate: true` means the idempotency key was already present. Nothing is
queued and no second effect occurs. Re-sending is safe and expected.

## `POST /webhooks/:source/:integrationId`

Receive a provider delivery. `source` is one of `stripe`, `github`, `slack`,
`generic`. `integrationId` is the non-secret handle; the signature is what
authenticates.

Signature headers by scheme:

| Source | Header | Format |
| --- | --- | --- |
| `stripe` | `stripe-signature` | `t=<unix>,v1=<hmac-hex>` over `<t>.<raw body>` |
| `github` | `x-hub-signature-256` | `sha256=<hmac-hex>` over the raw body |
| `slack`, `generic` | `x-insightos-signature` | `t=<unix>,v1=<hmac-hex>` over `<t>.<raw body>` |

The signature must cover the **exact bytes sent**. Deliveries outside
`WEBHOOK_TOLERANCE_SECONDS` are rejected as replays.

Same 202 response as `/events`.

## `GET /signals`

List signals, severity first then recency. Requires `signals:read`.

| Query | Notes |
| --- | --- |
| `search` | Matches title, summary, process name |
| `categories` | CSV: `anomaly`, `latency`, `failure-risk`, `capacity`, `dependency`, `sla`, `behavior-change` |
| `severities` | CSV: `low`, `medium`, `high`, `critical` |
| `states` | CSV: `active`, `acknowledged`, `resolved`, `muted` |
| `processIds` | CSV |
| `minConfidence` | 0–1 |
| `limit` | Default 50, **max 200** — a larger value is a 400, not a silent clamp |

## `GET /signals/:id`

One signal with its evidence and hypotheses. A signal belonging to another
organization returns 404.

```json
{
  "id": "sig_01J…",
  "title": "Error rate elevated on Checkout",
  "category": "failure-risk",
  "severity": "high",
  "state": "active",
  "confidence": 0.94,
  "detector": "error-rate-elevation",
  "durationMinutes": 12,
  "summary": "Failures reached 27.3% of traffic against a baseline of 2.0%…",
  "impactStatement": "Approximately 15 operations failed in this window…",
  "potentialImpact": { "amount": 0, "currency": "EUR" },
  "evidence": [
    {
      "id": "ev_…",
      "statement": "Error rate rose to 27.3% against a baseline of 2.0%.",
      "measurement": "15 failures in 55 events (27.3%)",
      "metric": "error-rate",
      "value": 0.2727,
      "baseline": 0.02,
      "deviation": 12.63,
      "source": "Checkout",
      "observedAt": 1772000000000
    }
  ],
  "hypotheses": [
    {
      "id": "hyp_…",
      "statement": "A dependency used by this process has begun returning errors.",
      "likelihood": 0.45,
      "supportingEvidenceIds": ["ev_…"],
      "contradictingEvidenceIds": [],
      "verificationStep": "Compare the failure timestamps against dependency health…"
    }
  ],
  "risk": {
    "severity": 0.75,
    "confidence": 0.94,
    "persistence": 0.45,
    "businessImpact": 0.5,
    "finalScore": 0.66,
    "weights": { "severity": 0.35, "confidence": 0.3, "businessImpact": 0.2, "persistence": 0.15 },
    "method": "weighted-geometric-mean"
  }
}
```

`potentialImpact.amount` is `0` unless the organization has configured a cost per
failed operation. The platform does not invent currency figures.

Evidence is measured; hypotheses are inferred. They are separate fields because
they are separate kinds of claim, and no hypothesis is ever promoted to a cause.

## `POST /signals/:id/acknowledge`

Records operator ownership. Requires `signals:write`. Acknowledgement survives
re-detection — the engine updates the signal in place rather than reopening it.

## Health

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | Overall status with dependency detail |
| `GET /health/live` | Liveness. Checks nothing external, by design |
| `GET /health/ready` | Readiness. Probes dependencies; 503 when not ready |

Liveness deliberately has no dependency checks: wiring them in turns a brief
database blip into a rolling restart of every replica.

---

## Frontend integration notes

The console currently runs on mock data behind `src/lib/api/client.ts`. Two small
deltas when switching it to this API:

1. **Error shape.** `http()` reads `code` and `detail` at the top level; this API
   nests them under `error` per the specification. Adjust the parse in
   `client.ts`.
2. **Success shape.** The frontend's `DataEnvelope` expects `generatedAt` at the
   top level; here it is `meta.generatedAt`.

Both are single-line changes in that one file, which is exactly what its
transport boundary was designed for.
