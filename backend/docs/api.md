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
| `validation_failed` | 400 | Query, path or body parameters are invalid |
| `unsupported_source` | 400 | No adapter registered for that source |
| `clock_skew` | 400 | Event timestamp is implausibly far into the future |
| `unauthenticated` | 401 | No credential presented, a bad sign-in, an expired session, or a user principal was required |
| `invalid_api_key` | 401 | Key unknown, revoked or expired — deliberately indistinguishable |
| `invalid_signature` | 401 | Webhook signature missing, stale or wrong |
| `invalid_provisioning_token` | 401 | Provisioning token presented but wrong |
| `invalid_verification_token` | 401 | Verification or reset link unknown, spent or expired |
| `permission_denied` | 403 | Credential lacks a required scope or permission |
| `not_found` / `signal_not_found` / `event_not_found` | 404 | Absent, or belongs to another tenant |
| `slug_taken` | 409 | Another organization already holds that slug |
| `email_taken` | 409 | Signup only; sign-in never discloses this |
| `invalid_state` | 409 | Well-formed and permitted, but the resource is not in a state that allows it |
| `payload_too_large` | 413 | Body exceeds `MAX_EVENT_PAYLOAD_BYTES` |
| `invalid_payload` | 422 | Body does not satisfy the schema, or a projection was asked for with no observed baseline behind it |
| `rate_limited` | 429 | Quota exceeded — per tenant for ingestion, per address for the public auth routes |
| `internal_error` | 500 | Unexpected; details are logged, not returned |
| `dependency_unavailable` | 503 | A capability is unconfigured or temporarily down. Not 500: nothing is broken and nothing about the request needs changing |

Sign-in failures are all `unauthenticated`. Unknown address, wrong password and
suspended account produce one identical code and one identical message — the
difference is useful only to someone probing.

## Authentication

Public routes are the health probes, the account-recovery flows, and the routes
whose purpose is to *produce* a credential: `POST /auth/login`,
`POST /auth/refresh`, `POST /auth/signup`, `POST /auth/verify-email`,
`POST /auth/forgot-password`, `POST /auth/reset-password`, the MFA challenge
routes (`POST /auth/mfa/verify`, `enroll-begin`, `enroll-complete`) and both
`GET /auth/oauth/:provider` legs. Provider webhooks take no first-party
credential but must carry a valid signature.

**API key** — `X-API-Key: iok_<prefix>_<secret>` (or `Authorization: Bearer`).
Authorization comes from the scopes stored on the key: `events:read`,
`events:write`, `processes:read`, `processes:write`, `signals:read`,
`signals:write`, `recommendations:read`, `recommendations:write`,
`simulations:read`, `simulations:write`, `integrations:read`,
`integrations:write`, `members:read`, `members:write`, `audit:read`,
`api-keys:write`, `billing:write`.

**Session** — `Authorization: Bearer <access token>`, from `POST /auth/login`.
Authorization comes from the caller's role in the organization, re-read on every
request, so a demotion or a revocation takes effect immediately.

Some endpoints require a *person* and refuse a key outright: notifications,
member management, recording a decision, and saving a simulation. Accountability
for a commitment belongs to someone, and a key in a CI job is not one. They
answer 401 with an explanation rather than 403.

Scopes and permissions are different checks. A scope lives on the credential; a
permission is a property of a role. An API key satisfies a permission
requirement **only** by holding the wildcard `*` scope, which an operator has to
grant deliberately — a key never silently inherits an administrator's rights.

**Webhook signature** — for provider deliveries, which cannot hold an API key.
The integration handle appears in the URL and the HMAC proves the body.

**Provisioning token** — `X-Provisioning-Token: <token>`, for `POST /accounts`
alone. An operator credential, not a tenant one: account creation is the one
operation that cannot present a tenant credential, because it is what produces
one. Unset `PROVISIONING_TOKEN` disables the endpoint outright rather than
leaving it open. The header is deliberately absent from the CORS allowlist: this
is a server-to-server call, and an operator token belongs nowhere near a browser.

---

## Accounts and sessions

### `POST /accounts`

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
platform names (`api`, `admin`, `www`, …) is reserved. `plan` is `free`,
`starter`, `growth`, `business` or `enterprise`, defaulting to `free` (there
is no paid trial); `region` defaults to `eu-west-1`. The schema is **strict**
— unknown fields are rejected.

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

### `POST /auth/signup`

The same creation path, for a person rather than an operator. Public, and rate
limited per address.

```json
{
  "organizationName": "Northwind Traders",
  "name": "Ada Okafor",
  "email": "ada@northwind.example",
  "password": "…"
}
```

Flat rather than nested, because this is a form: one screen, four fields. It
writes the organization, the owner, their OWNER membership, the tenant's settings
and its first API key **in one transaction**. No session is issued until the
address is verified — login after the link is what produces one.

A taken slug is resolved by appending a counter rather than by refusing —
telling a customer their own company name is unavailable would be absurd.

The response carries the API key and webhook secret (once), and
`status: "email_verification_required"`. The verification token is emailed,
never returned.

Unverified login is the same shape: `{ "status": "email_verification_required" }`
and no tokens. Leftover sessions may call `GET /auth/me`,
`POST /auth/verification-link` and `POST /auth/logout`; other console routes
return `403 email_not_verified`. API keys are not gated on verification.

### `POST /auth/login`

```json
{ "email": "ada@northwind.example", "password": "…", "organizationId": "org_…" }
```

`organizationId` is needed only by a person who belongs to more than one
organization. Only a length bound is enforced on the password: rejecting a short
one here would tell the caller something about the stored one.

Unknown address, wrong password and suspended account produce one identical
answer. Rate limited per address.

If the account has MFA enabled, the body is `{ "status": "mfa_required", "mfaToken": "…", "expiresIn": 300 }`
and **no session** is issued. `POST /auth/mfa/verify` with that token and a TOTP
or unused backup code is what produces the session. If the organization requires
MFA and this account has none, `status` is `mfa_enrollment_required`; enrolment
then confirmation (`POST /auth/mfa/enroll-begin` · `POST /auth/mfa/enroll-complete`)
issues both the factor and the session. Backup codes are returned once.

### `POST /auth/mfa/verify` · `POST /auth/mfa/enroll-begin` · `POST /auth/mfa/enroll-complete`

Public, rate limited. The challenge token is a five-minute, single-use digest —
the same shape as a password-reset token. A wrong code does not consume it.

### `POST /auth/mfa/enroll` · `POST /auth/mfa/confirm` · `POST /auth/mfa/disable`

Session required. Enrolment stores a pending TOTP secret until a code from the
authenticator confirms it. Disable needs a current code and is refused while
`requireMfa` is on.

### `POST /auth/refresh`

```json
{ "refreshToken": "…" }
```

Rotates. Re-presenting a spent token inside a short grace window returns the
same successor (two console instances sharing a cookie). After that window it is
treated as theft and revokes every session the account holds.

### `POST /auth/logout`

Session required. Revokes server-side; the access token stops being honoured at
once.

### `GET /auth/me`

Profile, role, `emailVerified`, and the permissions the API will enforce — so the
console gates on the same list the guard uses rather than a copy that can drift.
Reachable with an unverified leftover session.

### `POST /auth/verify-email` · `POST /auth/verification-link`

`verify-email` takes `{ "token": "…" }` and is public: the link may be opened on
a device where nobody is signed in. `verification-link` needs a session and
reissues, invalidating the previous link.

### `POST /auth/forgot-password` · `POST /auth/reset-password`

```json
{ "email": "ada@northwind.example" }
```

```json
{ "token": "…", "password": "…" }
```

Both public — the person asking has, by definition, no way to sign in.
`forgot-password` answers identically whether or not the address is registered.
The body is `{ "delivered": true|false }` only — never a token. `delivered` is
whether this deployment has a mailer, not whether this address received anything.

The minimum password length is enforced on reset, where a password is being set,
and not at sign-in.

Redeeming a token **revokes every session the account holds**. A reset is usually
a response to a compromise, and leaving the attacker's session alive would defeat
the point.

### `GET /auth/oauth/:provider` · `GET /auth/oauth/:provider/callback`

`provider` is `google` or `github`. Both legs are public: they exist to produce a
credential. A provider is enabled only when both its client id and secret are
set — an id without a secret fails at the token exchange, after the person has
already left and come back, so it is treated as not configured at all.

The callback redirects to `<CONSOLE_URL>/login/callback` with the session in a
**URL fragment**. A fragment is never transmitted to a server, which is why the
tokens go there rather than in a query string.

`emailVerified` from the provider decides whether an external identity may attach
to an existing password account. It is never inferred and never defaulted to
true; false results in a refusal to link, not a silent link.

---

## Ingestion

### `POST /events`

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

### `POST /webhooks/:source/:integrationId`

Receive a provider delivery. `source` is one of `stripe`, `github`,
`generic`. `integrationId` is the non-secret handle; the signature is what
authenticates. After the HMAC verifies, `source` must match the integration's
vendor (`generic` excepted). A valid signature on the wrong adapter is `404`.

### `POST /webhooks/slack`

Slack Events API. One Request URL per Slack app, authenticated by the app
Signing Secret (`X-Slack-Signature: v0=…` over `v0:{timestamp}:{raw body}`).
The workspace is `team_id` in the body, which maps to `Integration.externalId`.
`url_verification` is answered with `{ "challenge": "…" }` at HTTP 200 and is
never stored.

Signature headers by scheme:

| Source | Header | Format |
| --- | --- | --- |
| `stripe` | `stripe-signature` | `t=<unix>,v1=<hmac-hex>` over `<t>.<raw body>` |
| `github` | `x-hub-signature-256` | `sha256=<hmac-hex>` over the raw body |
| `generic` | `x-insightos-signature` | `t=<unix>,v1=<hmac-hex>` over `<t>.<raw body>` |
| `slack` | `x-slack-signature` + `x-slack-request-timestamp` | `v0=<hmac-hex>` over `v0:{timestamp}:{raw body}` |

The signature must cover the **exact bytes sent**. Deliveries outside
`WEBHOOK_TOLERANCE_SECONDS` are rejected as replays.

Same 202 response as `/events`.

### `POST /otlp/v1/traces`

OTLP/HTTP JSON trace export. Requires `events:write` (`X-API-Key`). Used by an OpenTelemetry Collector `otlphttp` exporter with `encoding: json`, and by the OpenLLMetry / Traceloop SDK pointed at this URL.

Root spans, error spans and LLM calls (`gen_ai.*` or `traceloop.span.kind` of `llm` / `tool`) are stored; other successful child spans are dropped. 1 MB body, 500 stored spans per export. Gzip is accepted. Protobuf, logs and metrics are not.

The integration vendor on the key is the `source` stamped on each event (`otel` or `openllmetry`). A first-party key stamps `otel`. Prompts, completions and message bodies are dropped before storage.

The response is the OTLP partial-success object, empty on a full accept:

```json
{ "partialSuccess": { "rejectedSpans": 1, "errorMessage": "…" } }
```

### `GET /events` · `GET /events/:id`

Requires `events:read`. Cursor-paginated; `limit` defaults to 50 and is clamped
to 200. Filters: `from`, `to` (epoch ms), `processId`, `sources` (CSV), `cursor`.

The console derives its histogram, facet counts and an event's correlated
siblings from these two endpoints. There is no `/events/histogram`.

---

## Detection

### `GET /signals`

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

### `GET /signals/:id`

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

### `GET /signals/:id/events`

The events the signal cites, resolved tenant-scoped. Compact shape — no payloads.

### `POST /signals/:id/acknowledge` · `POST /signals/:id/mute`

Requires `signals:write`. Acknowledgement records the acting user, or the key
when a machine calls it, and survives re-detection — the engine updates the
signal in place rather than reopening it. Muting suppresses without resolving;
the condition is still tracked.

---

## Overview

Four aggregates behind the dashboard. All read-only, all derived from `events`,
`signals` and `process_configs` at request time — nothing here is a stored
metric, because a stale health score is worse than none.

| Endpoint | Scope | Returns |
| --- | --- | --- |
| `GET /overview/kpis` | `signals:read` | Headline counters and their deltas |
| `GET /overview/operational-health` | `signals:read` | Per-domain health, with `unknown` where a collector has stopped reporting |
| `GET /overview/emerging-risks` | `signals:read` | The signals worth looking at first |
| `GET /overview/event-volume` | `events:read` | Volume series for the sparkline |

`unknown` is a real state here, distinct from zero. A process with no recent
events is unmeasurable, and reporting it as healthy would be a lie in the one
place an operator most needs the truth.

---

## Processes

Requires `processes:read` and `processes.view`.

| Endpoint | Returns |
| --- | --- |
| `GET /processes` | The inventory, filtered and sorted |
| `GET /processes/domains` | The domain vocabulary, for filter chips |
| `GET /processes/options` | Id/name pairs, for pickers elsewhere |
| `GET /processes/:id` | One process: stages, dependencies, series |
| `GET /processes/:id/graph` | Nodes and edges for the map |

`GET /processes` accepts `search`, `statuses` (CSV of `normal`, `warning`,
`critical`, `unknown`), `domains` (CSV), `sortKey` (`name`, `healthScore`,
`errorRatePct`, `throughputPerMin`, `volume24h`, `activeSignals`) and
`sortDirection`.

A path identifier may be an id, a slug or a scope key, and is validated against
`^[A-Za-z0-9_:.-]+$` — which keeps a path segment from reaching a repository as
a wildcard.

---

## Recommendations

Reads need `recommendations:read` and `recommendations.view`.

| Endpoint | Notes |
| --- | --- |
| `GET /recommendations` | `search`, `statuses`, `impacts`, `efforts`, `processIds`, `limit` (max 200) |
| `GET /recommendations/:id` | The proposal, its steps, risks and projected metrics |
| `GET /recommendations/:id/evidence` | The signals cited. Also needs `signals:read` |
| `POST /recommendations/:id/decision` | Needs `recommendations:write`, `recommendations.approve`, and a user principal |

```json
{ "action": "approved", "note": "Agreed at the Thursday review." }
```

`action` is `approved`, `rejected`, `review-requested` or `commented`.

`actor` is deliberately **not accepted**. The console sends one and the schema
strips it silently, so the existing client keeps working while the field stops
meaning anything — identity comes from the session and nowhere else. Taking it
would let any caller file a decision under somebody else's name.

Decisions are append-only. A rejection followed by an approval is two rows.

---

## Simulations

Every route here returns **projections**. The response shape makes that
unmissable: metrics carry `uncertainty`, results carry `assumptions`, and a run
that could not be made comes back as a `failed` simulation with a stated reason
rather than as an empty success.

| Endpoint | Scope | Notes |
| --- | --- | --- |
| `GET /simulations` | `simulations:read` | `limit` max 200 |
| `GET /simulations/levers` | `simulations:read` | The lever library the editor renders |
| `GET /simulations/:id` | `simulations:read` | One stored run |
| `POST /simulations/preview` | `simulations:read` | Projects without storing. 200, not 201 |
| `POST /simulations` | `simulations:write` | Stores the run. User principal only |

Both POST routes take the same scenario body:

```json
{
  "processId": "checkout",
  "name": "Black Friday load",
  "description": "…",
  "trafficMultiplier": 2,
  "capacityMultiplier": 1,
  "latencyReductionMs": 0
}
```

`trafficMultiplier` is bounded to 0.25–5, `capacityMultiplier` to 0.5–4,
`latencyReductionMs` to 0–2000. A caller asking for 500× traffic is not exploring
a scenario, and the model has nothing useful to say that far outside what was
observed.

`preview` answers **422 `invalid_payload`** — "Not enough observed data to
project from" — when the process has no observed baseline. A curve drawn from
defaults would be indistinguishable from a real result, so it refuses rather than
inventing one.

`POST /simulations` requires a user principal. A saved run carries a `createdBy`
and enters an audit trail; a machine writing rows attributed to nobody is worse
than a machine that has to ask a person. A run that cannot be made is **stored**
as a `failed` simulation carrying its reason rather than discarded — it is the
answer to why a process has no simulations, and dropping it would make the
refusal look like a bug.

> **Known mismatch.** The console currently posts `{ name, processId, levers,
> createdBy }`. `levers` and `createdBy` are not in this schema and zod strips
> them, so lever changes never reach the model and every projection runs with
> defaults. Fix in progress; the shapes above are what the API accepts today.

---

## Integrations

Every route needs `integrations.manage`, including the reads. The list discloses
which systems an organization has connected, which is infrastructure information
rather than operational data.

| Endpoint | Scope |
| --- | --- |
| `GET /integrations` (`states`, `categories` CSV filters) | `integrations:read` |
| `GET /integrations/:id` | `integrations:read` |
| `POST /integrations/:id/test` | `integrations:read` |
| `POST /integrations/:id/connect` | `integrations:write` |
| `POST /integrations/:id/disconnect` | `integrations:write` |
| `DELETE /integrations/:id` | `integrations:write` |

`states` are `connected`, `degraded`, `error`, `disconnected`; `categories` are
`development`, `communication`, `payments`, `databases`, `cloud`,
`productivity`.

**No response from this controller contains credential material** — not the API
key, not its digest, not the webhook signing secret, and not the credential's id
either, because it has no use to a client and is one less thing to correlate.

Credentials supplied on connect are encrypted at rest with AES-256-GCM under
`ENCRYPTION_KEY`. Without that key set, the API refuses to boot in production
rather than storing provider secrets in plaintext.

`DELETE` answers 204. Callers behind the console proxy should note that a
bodiless status stays bodiless.

---

## Organization

| Endpoint | Scope | Permission |
| --- | --- | --- |
| `GET /organizations` | `members:read` | — |
| `GET /members` (`search`) | `members:read` | — |
| `POST /members` | `members:write` | `members.manage` |
| `PATCH /members/:id` | `members:write` | `members.manage` |
| `DELETE /members/:id` | `members:write` | `members.manage` |
| `POST /members/:id/mfa/reset` | `members:write` | `members.manage` |
| `GET /permissions` | `members:read` | — |
| `GET /settings` | `members:read` | — |
| `PATCH /settings` | `members:write` | `security.manage` |
| `GET /api-keys` | `api-keys:write` | `api-keys.manage` |
| `GET /webhooks` | `integrations:read` | `integrations.manage` |
| `GET /audit` | `audit:read` | `audit.view` |

Invite body:

```json
{ "email": "sam@northwind.example", "name": "Sam Ali", "role": "analyst", "team": "Payments" }
```

Role change body is `{ "role": "operator" }`. Roles are `owner`, `admin`,
`operator`, `analyst`, `viewer`.

`GET /permissions` serves the role/permission matrix the guard enforces, so the
console renders the same table the API applies rather than a copy that drifts.

`PATCH /settings` accepts **only the settings that are actually enforced** —
`sessionIdleMinutes` (5 minutes to 30 days), `requireMfa`, `eventRetentionDays`,
`signalRetentionDays`, and `allowedCidrs` (max 50). Retention is clamped to the
organization's plan cap and the worker deletes events and signals older than the
effective window. Audit history is not a setting and is never deleted by that
sweep. An empty IP list is unrestricted; inbound provider webhooks skip it.
Unknown keys are stripped silently, so a console sending the whole object keeps
working. Turning `requireMfa` on requires the caller to already have MFA, and
revokes sessions in this organization for members who do not. Only the owner
holds `security.manage`.

`GET /audit` accepts `search`, `actions` (CSV), `statuses` (CSV of `success`,
`failure`, `denied`), `from`, `to`, `limit` (max 200) and `cursor`.

**There is no route that writes to the audit log.** Its append-only property is
protected by there being no handler, not by a check somebody could relax.

---

## Billing

Catalogue routes are public. Tenant billing routes need a **user** principal
with `billing:write` and `billing.manage` (owner). Billing is per organization:
one Stripe customer, one subscription row.

| Endpoint | Auth | Notes |
| --- | --- | --- |
| `GET /plans` | public | Commercial catalogue |
| `GET /plans/:id` | public | One plan (`free`, `starter`, `growth`, `business`, `enterprise`) |
| `GET /billing` | `billing:write` | Subscription, usage, entitlements, invoices |
| `GET /billing/subscription` | `billing:write` | Current subscription only |
| `GET /billing/usage` | `billing:write` | Seat and usage counters |
| `GET /billing/entitlements` | `billing:write` | Effective entitlements |
| `POST /billing/checkout` | `billing:write` | Stripe Checkout session. Returns `{ url }` |
| `POST /billing/portal` | `billing:write` | Stripe Customer Portal. Returns `{ url }` |
| `POST /billing/cancel` | `billing:write` | Default `atPeriodEnd: true` |
| `POST /billing/reactivate` | `billing:write` | Undo a pending cancellation |
| `POST /billing/webhooks/stripe` | Stripe signature | Public; `PublicRateLimitGuard`. Dashboard endpoint must use API version `2024-06-20` |

Checkout body:

```json
{ "plan": "starter", "interval": "month", "successUrl": "https://…", "cancelUrl": "https://…" }
```

`plan` is a paid plan (`starter`, `growth`, `business`). `interval` defaults to
`month`. `year` is rejected until yearly prices exist. `successUrl` / `cancelUrl`
are optional; they fall back to the console billing page.

Automatic Stripe Tax is off unless `BILLING_AUTOMATIC_TAX=true`. When false,
Checkout and subscription updates omit `automatic_tax`. `tax_id_collection` and
`billing_address_collection` still run. Turn the flag on only after VAT is
registered in Stripe Tax. See `backend/docs/billing-go-live.md`. There is no
production go-live in this work.

The Stripe Dashboard webhook must be created with API version **2024-06-20**
(same as the provider). Events: `checkout.session.*`,
`customer.subscription.*`, `invoice.paid`, `invoice.payment_failed`,
`invoice.payment_action_required`.

---

## Notifications

| Endpoint | Notes |
| --- | --- |
| `GET /notifications` | The caller's inbox |
| `POST /notifications/read-all` | Marks everything read |
| `POST /notifications/:id/read` | Marks one read |

User principal only — a machine has no inbox. Notifications are addressed to a
person when personal and to the tenant when not.

---

## Health

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | Overall status with dependency detail |
| `GET /health/live` | Liveness. Checks nothing external, by design |
| `GET /health/ready` | Readiness. Probes Postgres and the stream; 503 when not ready |

Liveness deliberately has no dependency checks: wiring them in turns a brief
database blip into a rolling restart of every replica. A readiness failure logs
its reason rather than returning it — the endpoint is public, and what is broken
is not something an unauthenticated caller needs told.

---

## Notes for console work

The console never calls this API from the browser. It calls `/api/proxy/<path>`,
which attaches the session server-side from an httpOnly cookie and forwards. The
proxy carries an allowlist; adding a surface to the console means adding a line
to it. `docs/app-map.md` in the repository root covers the proxy, the cookies and
the refresh-rotation behaviour.
