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
<<<<<<< HEAD
| `not_found` / `signal_not_found` / `event_not_found` / `process_not_found` / `integration_not_found` | 404 | Absent, or belongs to another tenant |
=======
| `not_found` / `signal_not_found` / `event_not_found` | 404 | Absent, or belongs to another tenant |
| `slug_taken` | 409 | Another organization already holds that slug |
>>>>>>> origin/main
| `payload_too_large` | 413 | Body exceeds `MAX_EVENT_PAYLOAD_BYTES` |
| `invalid_payload` | 422 | Body does not satisfy the event schema |
| `rate_limited` | 429 | Organization quota exceeded |
| `internal_error` | 500 | Unexpected; details are logged, not returned |

## Authentication

Every endpoint requires a credential except `POST /auth/login`,
`POST /auth/refresh` and the health probes. Provider webhooks take no
first-party credential but must carry a valid signature.

**API key** — `X-API-Key: iok_<prefix>_<secret>` (or `Authorization: Bearer`).
<<<<<<< HEAD

Scopes: `events:write`, `events:read`, `signals:read`, `signals:write`,
`processes:read`.

Read and write are separate scopes on purpose: a collector credential posting
events has no business reading the organisation's history, and a console
credential reading it has no business injecting events.

**Session token** — `Authorization: Bearer <access token>`, for requests made by
a person. Issued by `POST /auth/login`, valid for 15 minutes, and authorized by
the role in its claims rather than by scopes.

The two are complementary, not alternatives. The console's proxy sends both: the
key authorizes the call, the token names the actor in the audit log. An endpoint
that changes something records the person when one is present and the credential
when one is not — an audit trail that attributes a machine's action to a human is
worse than one that admits it was a machine.

| Endpoint | Purpose |
| --- | --- |
| `POST /auth/login` | Exchange credentials for a session |
| `POST /auth/refresh` | Rotate. Single-use; replaying a spent token revokes its whole family |
| `POST /auth/logout` | End the session and everything rotated from it |
| `GET /auth/me` | The signed-in person, their role, and the permissions it resolves to |
| `GET /members` | Workspace members — requires `members.manage` |
| `GET /permissions` | The permission matrix — any session may read it |
| `GET /audit` | Who did what, cursor-paginated — requires `audit.view` |
| `GET /organizations` | Workspaces this person belongs to |
=======
Authorization comes from the scopes stored on the key: `events:write`,
`signals:read`, `signals:write`, and the rest listed in
`src/modules/auth/authorization.ts`.

**Session** — `Authorization: Bearer <access token>`, from `POST /auth/login`.
Authorization comes from the caller's role in the organization, re-read on every
request, so a demotion or a revocation takes effect immediately.
>>>>>>> origin/main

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

## Read endpoints

All of these are window-scoped by `from` and `to` (epoch milliseconds),
defaulting to the last 24 hours. A window wider than **30 days is rejected**, not
clamped — silently narrowing a caller's range answers a question they did not
ask and labels it as the one they did.

Repeatable filters are comma-separated (`?severities=high,critical`). An empty
value (`?severities=`) is a validation error rather than "no filter": it almost
always means a client built the string wrong, and answering it with every row
hides the bug.

| Endpoint | Scope | Purpose |
| --- | --- | --- |
| `GET /events` | `events:read` | Cursor-paginated stream, newest first |
| `GET /events/:id` | `events:read` | One event with payload and correlation group |
| `GET /events/:id/related` | `events:read` | The correlation group, **oldest first** |
| `GET /events/histogram` | `events:read` | Fixed-width buckets, empty ones included |
| `GET /events/facets` | `events:read` | Distinct sources, types and process ids present |
| `GET /processes` | `processes:read` | Observed health per process |
| `GET /processes/:id` | `processes:read` | Detail, series, and the health decomposition |
| `GET /processes/domains` | `processes:read` | Distinct domains |
| `GET /processes/options` | `processes:read` | Id, name and status only |
| `GET /overview/kpis` | `processes:read` | Headline metrics with deltas |
| `GET /overview/health` | `processes:read` | Composite health, impact-weighted |
| `GET /overview/risks` | `processes:read` + `signals:read` | Open signals by risk score |
| `GET /overview/volume` | `processes:read` | Estate-wide event volume |
| `GET /integrations` | `processes:read` | Sources and their ingestion health |
| `GET /integrations/:id` | `processes:read` | One source, by handle |
| `GET /search?q=` | `processes:read` + `signals:read` | Processes, signals and events |
| `GET /signals/category-counts` | `signals:read` | Open counts per category |
| `GET /signals/:id/events` | `signals:read` + `events:read` | The events a signal cites |
| `POST /signals/:id/mute` | `signals:write` | Suppress an expected condition |

Three properties hold across every one of them, and they are the reason this
API is worth trusting:

**Unmeasured is null, never zero.** A process that reported nothing returns
`healthScore: null` and `status: "unknown"`. A source that has gone silent
reports `unknown` health, not `critical` — silence is an absence of measurement,
not a measurement of failure. `slaCompliancePct` is null without a configured
target, because an unmeasured obligation is not a met one.

**A field whose domain does not exist is absent, not zero.** There is no
`openRecommendations` on a process, because recommendations do not exist yet. An
absent field is a question the client can decline to ask; a zero is an answer.

**Derived at read time, from the same code the detectors use.** Process metrics
come from `computeObservations` — the function that builds the windows detectors
judge — so a process page and the detector that fired on it cannot disagree about
what happened. There is no summary table to fall out of date.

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

The console currently runs on mock data behind `src/lib/api/client.ts`. Every
call it makes is mapped to the endpoint that has to answer it in
[`docs/frontend-backend-contract.md`](../../docs/frontend-backend-contract.md),
including the field-level delta for `Signal` — the one pair where both sides
already exist.

Five deltas live in `client.ts`, so they are fixed once rather than per endpoint:

1. **Error shape.** `http()` reads `code` and `detail` at the top level; this API
   nests them under `error` per the specification.
2. **Success shape.** The frontend's `DataEnvelope` expects `generatedAt` at the
   top level; here it is `meta.generatedAt`, and `http()` does not unwrap `data`
   at all.
3. **Pagination.** The frontend models offset pages with a total; this API is
   cursor-paginated and returns no total. A product decision, not a parse fix.
4. **Array parameters.** Filters are arrays in the frontend and
   comma-separated strings here; `http()` has no query serializer.
5. **Credentials.** A browser cannot hold an organization-scoped API key. Until
   user auth exists, the console needs a server-side proxy to inject it.

The first, second and fourth are contained changes in that one file, which is
what the transport boundary was designed for. The third and fifth are decisions —
both are argued out in the contract document.
