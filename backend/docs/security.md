# Security

## Tenant isolation

The single most important invariant: **`organizationId` is derived from the
authenticated credential and from nothing else.**

An organization id appearing in a request body, query string, path or header is
attacker-controlled input. Honouring it turns every endpoint into a cross-tenant
read. `TenantContext` is therefore constructed in exactly one place — the auth
guard — and handlers reach it only through the `@Tenant()` decorator, which
throws if the context is absent rather than defaulting to anything.

The first-party event schema is `.strict()`, so a body carrying `organizationId`
is rejected outright rather than silently ignored. The caller learns the field
means nothing instead of believing it worked.

Cross-tenant reads return **404, never 403**. A 403 would confirm that the
resource exists, which is exactly the fact being protected.

## Credentials

**API keys** are `iok_<prefix>_<secret>`. The prefix is a non-secret lookup
handle so verification is one indexed read; the secret carries 160 bits of
randomness. Only a SHA-256 digest is stored — the plaintext is shown once at
issuance and never again.

SHA-256 rather than Argon2 is a deliberate choice, and the one place where "just
use a slow KDF" is wrong. Argon2 exists to make guessing *low-entropy human
passwords* expensive. An API key with 160 bits of entropy is already infeasible
to guess, so a memory-hard KDF buys nothing — while costing 50–100 ms of CPU on
every ingestion request, which on a hot webhook path is a self-inflicted denial
of service. **User passwords, which are low-entropy, must use Argon2** when the
user auth module lands.

Verification runs against a dummy hash when no record is found, so an unknown
prefix and a wrong secret take the same time. Skipping the comparison on a miss
turns prefix enumeration into a timing oracle. Comparison is `timingSafeEqual`.

Unknown, revoked and expired keys all produce the same message. The difference is
useful only to an attacker.

**The provisioning token** guards `POST /accounts`, the one endpoint that cannot
authenticate as a tenant because it creates one. It is an operator credential
read from `PROVISIONING_TOKEN` and compared in constant time over SHA-256
digests, so neither the token nor its length is observable through timing.

The guard fails closed: with `PROVISIONING_TOKEN` unset the endpoint rejects
every request instead of defaulting to open. An unconfigured deployment that
quietly accepted anonymous tenant creation would be a far worse outcome than one
that returns 401 until an operator opts in. Note the consequence for rate
limiting: the limiter is tenant-keyed and there is no tenant yet, so the token is
the only thing bounding call volume on this endpoint — treat it accordingly, and
put a gateway limit in front of it before exposing self-serve signup.

## Webhook verification

Three properties, all load-bearing:

1. **Authenticity** — HMAC-SHA256 with a per-integration secret.
2. **Integrity** — the signature covers the **raw bytes received**.
3. **Freshness** — a signed timestamp checked against a tolerance window.

Property 2 is why the JSON parser retains `rawBody` and every verifier takes a
`Buffer`. Verifying against `JSON.stringify(req.body)` is the classic mistake:
key order, unicode escaping and number formatting all change under a
parse/serialise round-trip, so the check either fails on valid deliveries or —
if loosened to compensate — stops verifying anything.

The timestamp is inside the signed material, so editing it to look fresh
invalidates the digest instead of extending the replay window. Skew is checked in
both directions: a signature from the future is as suspect as a stale one.

The integration handle in the webhook URL grants nothing on its own; without a
valid signature the request is rejected. The URL is therefore safe to hand to a
third-party provider. An unknown handle and a bad signature are reported
identically.

GitHub's scheme signs only the body and carries no timestamp, so it has no replay
protection of its own — delivery-id idempotency is what bounds the damage there.

## Idempotency as a security property

Duplicate delivery is the *expected* case for every webhook provider. The
uniqueness decision belongs to the database — a `SELECT` followed by an `INSERT`
is a race that concurrent redeliveries lose. The unique index on
`(organizationId, idempotencyKey)` is the actual guarantee; the application
catches the violation and reports the existing event.

The key is scoped to the organization, so two tenants receiving the same provider
event cannot collide and one tenant's delivery cannot suppress another's.

## Data handling

Payloads are redacted **at normalization, before storage**. A secret that arrives
in a webhook body is never written down; removing it later would still leave it
in the write-ahead log. Redaction is key-pattern based and errs toward
over-redaction — a key named `tokens` has its entire subtree removed rather than
being walked into. Losing a payload field costs debugging convenience; keeping
one costs a credential in the database.

Never logged: passwords, tokens, API secrets, payment details, full payloads.

## Error handling

One exception filter is the only exit for failures. Unexpected exceptions are
logged in full server-side and returned as an opaque `internal_error` — stack
traces, query fragments and driver messages describe internals and are a genuine
disclosure risk to an unauthenticated caller. There is an explicit test asserting
that no error body contains a stack trace.

Every response carries a `requestId`, echoed from an inbound `x-request-id` when
present, which is what makes a user-reported failure findable in the logs.

## Transport and limits

Helmet for security headers. CORS restricted to configured origins with only the
two custom headers the API actually reads. Request bodies capped before parsing
(`MAX_EVENT_PAYLOAD_BYTES`). Every list endpoint is bounded — the signals list
caps at 200 and rejects a larger request rather than silently clamping, and event
listing is cursor-paginated with a hard ceiling.

## Dependency overrides

`package.json` carries one `overrides` entry, and it exists for a reason worth
recording:

```json
"overrides": { "js-yaml": "^5.2.2" }
```

`@nestjs/swagger@11.4.6` — the latest published release — pins `js-yaml` to
exactly `5.2.1`, which is covered by
[GHSA-pm4m-ph32-ghv5](https://github.com/advisories/GHSA-pm4m-ph32-ghv5): a
high-severity denial of service via exponential parsing time in flow
collections. No swagger release depends on a patched version, so the pin cannot
be resolved by upgrading the parent.

The override lifts it to the patched line **within the same major**, so this is a
patch-level bump whose only content is the fix. It was verified rather than
assumed: the built application was started and both `/api/v1/docs-json` and
`/api/v1/docs-yaml` were exercised, the latter being the path that actually runs
js-yaml. Both serve correctly on `5.3.0`.

Remove the override once `@nestjs/swagger` ships a dependency on `js-yaml >=
5.2.2`. CI will not let it rot silently — `npm audit --audit-level=high` runs on
every pull request.

## Known gaps

Stated plainly rather than left to be discovered:

- **Rate limiting is per-process.** With N replicas the effective limit is N
  times the configured one. It needs to move to a Redis counter before
  horizontal scaling; the interface does not change.
- **No user authentication yet.** JWT access/refresh with rotation, and RBAC
  across the five roles, are specified and configured for but not implemented.
  API-key auth covers the ingestion slice.
- **No audit log table.** Authentication events and operator decisions should be
  recorded; the slice does not yet write them.
- **Webhook secret rotation** has no dual-secret grace period, so rotating one
  requires brief coordination with the provider.
- **The Postgres and Redis adapters are not covered by automated tests**, because
  no database or Redis was available in the environment where this was built.
  They typecheck and compile; they have not been executed. The in-memory
  adapters, which implement identical semantics, are fully covered.
