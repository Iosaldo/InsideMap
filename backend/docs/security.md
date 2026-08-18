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
of service. **User passwords are low-entropy and get a slow KDF**: scrypt from
the standard library, N=2^15, r=8, p=1 — roughly 100 ms per verification, with
the parameters encoded alongside the digest so the cost can be raised later
without invalidating every stored password. scrypt rather than Argon2 because it
is memory-hard, in Node's standard library, and needs no native module (and so
no compiler) in the runtime image.

Verification runs against a dummy hash when no record is found, so an unknown
prefix and a wrong secret take the same time. Skipping the comparison on a miss
turns prefix enumeration into a timing oracle. Comparison is `timingSafeEqual`.

Unknown, revoked and expired keys all produce the same message. The difference is
useful only to an attacker.

**Sessions** are two tokens with different jobs. The access token is a
short-lived HS256 JWT (15 minutes by default), verified with a keyed hash and no
database read. The refresh token is opaque, long-lived and therefore revocable —
a self-contained token cannot be revoked without the read the JWT exists to
avoid. Only an HMAC of the refresh token is stored, keyed by a secret that lives
in configuration rather than in the database, so leaked rows cannot be matched
against guessed tokens offline.

Refresh tokens rotate. Presenting one that was already rotated away means two
copies are in circulation, so every session the account holds is revoked rather
than guessing which holder is genuine.

The JWT implementation is 20 lines over `node:crypto` rather than a dependency,
so the two mistakes that make JWT verification worthless are visibly not made:
the algorithm comes from our own code and never from the token's header (`alg:
none` is rejected), and signatures are compared with `timingSafeEqual`.

Sign-in answers identically for an unknown address, a wrong password and a
suspended account, and verifies against a decoy hash when no account exists — so
the endpoint cannot be used to enumerate who has an account here.

## Route protection

Authentication is a single global guard (`APP_GUARD`), so **every route is
protected unless it says otherwise**. Exposure is written down with `@Public()`
and the complete set of public endpoints is one grep away: health probes, the
login/refresh pair that exists to mint a credential, and provider webhooks —
which are not unauthenticated at all, but authenticated by HMAC in
`WebhookGuard`.

The default matters more than the mechanism. An allowlist of protected routes
leaves every future route unprotected until someone remembers it, and nothing
fails or warns when they do not.

Authorization has two vocabularies resolving onto one check: **scopes** for
machine credentials (stored on the key) and **roles** for people (read from
`memberships`). The membership is re-read on every request rather than trusted
from the token — one indexed lookup, in exchange for a revocation or demotion
taking effect immediately instead of when the token happens to expire. A machine
credential can never satisfy a role-based permission unless it was deliberately
granted the `*` scope.

The console adds two more checks in front of the API's: `src/middleware.ts`
redirects an unauthenticated visitor, and the `(app)` layout re-checks on the
server. Neither is the security boundary — both only decide what to *render*,
and both are backed by the API refusing the request regardless. Session tokens
live in httpOnly cookies set by `/api/auth/*` route handlers and are never
readable from JavaScript.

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

`package.json` carries two `overrides` entries, each for a reason worth
recording:

```json
"overrides": { "js-yaml": "^5.2.2", "deepmerge-ts": "^8.0.0" }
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

`prisma@6.19.3` reaches `deepmerge-ts@7.1.5` through `@prisma/config`, which is
covered by
[GHSA-ggr8-5vv4-36mx](https://github.com/advisories/GHSA-ggr8-5vv4-36mx): stack
exhaustion when merging recursive object graphs. Every published Prisma release
in the affected range depends on the vulnerable line, so again the parent cannot
be upgraded out of it.

This one is a devDependency — the Prisma CLI is not in the runtime image, so it
is a build-host exposure rather than a production one — and the override is a
major bump, which is the part that needed checking rather than assuming. It was:
`prisma validate`, `prisma generate` and `prisma migrate deploy` were all run
against a live PostgreSQL 16 on `deepmerge-ts@8.0.1`, applying both migrations
to an empty database.

Remove it once Prisma ships a release depending on `deepmerge-ts >= 8`.

## Known gaps

Stated plainly rather than left to be discovered:

- **Rate limiting is per-process.** With N replicas the effective limit is N
  times the configured one. It needs to move to a Redis counter before
  horizontal scaling; the interface does not change.
- **No MFA.** `users.mfaEnabled` and `organization_settings.requireMfa` are
  modelled and neither is enforced yet; a second factor is not part of the
  sign-in flow.
- **No password reset or invitation flow.** Accounts are created by the seed or
  directly; there is no self-service path to set or recover a password.
- **The audit log is written for authentication only.** The table covers
  operator decisions and denied attempts, and the sign-in path writes to it, but
  the rest of the API does not yet.
- **Rate limiting does not cover sign-in.** The per-tenant quota runs after
  authentication and so cannot throttle repeated failed logins, which is exactly
  where a limit is wanted. It needs a limiter keyed by address and source
  before this is exposed publicly.
- **Webhook secret rotation** has no dual-secret grace period, so rotating one
  requires brief coordination with the provider.
- **The Postgres and Redis adapters are not covered by automated tests.** The
  migration and the schema have been applied and exercised against a real
  PostgreSQL 16 — sign-in, session revocation and audit writes were verified
  end to end through the compiled API — but that run is manual and not part of
  the suite. The in-memory adapters, which implement identical semantics, are
  fully covered.
