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

Postgres row-level security is a second check on the same rule. Tenant tables
have `FORCE ROW LEVEL SECURITY`: a query with no scope returns no rows, and an
insert whose `organizationId` does not match the scope is rejected. The API sets
`app.organization_id` inside the same transaction as the query, because a pooled
connection (PgBouncer transaction mode) does not keep a session setting. A few
lookups run before a tenant is known — an API key prefix, a refresh token, a
verified Stripe webhook — and those set `app.rls_bypass` for that statement
only. The event consumer is not one of them: it has no user session, so each
queued event is handled under `runWithOrganizationRls`, which puts
`app.organization_id` on the connection in the same transaction as the query
and never sets `rls_bypass`. That is what lets the API role (`insidemap_app`,
no `BYPASSRLS`) see that tenant's rows. Recovery that spans tenants is two
SECURITY DEFINER functions that return no payloads —
`app_list_organization_ids()` and `app_pending_event_backlog()` — then event
rows are read per organization. `users` and the one-time token tables stay
without policies, because they are resolved by email or secret hash before any
organization is chosen. The database role must not be a superuser and must not
have `BYPASSRLS`; the API logs a warning at startup when it is, because those
roles ignore policies even when they are forced. Production `DATABASE_URL` is
the dedicated role `insidemap_app` (created by migration
`20261028161000_insidemap_app_runtime_role`, password out of band). `DIRECT_URL`
stays the schema owner so `prisma migrate deploy` can still run. Tables added
after the original RLS migration — `rag_document_sources`, `rag_document_chunks`,
`ml_predictions` — have the same `FORCE ROW LEVEL SECURITY` / `tenant_isolation`
contract. Rollout: `docs/rls-runtime-role.md`.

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
in the write-ahead log. Secret-bearing keys (`token`, `password`, `api_key`, …)
are always stripped. Identity fields (email, address, phone, Stripe
`billing_details` / `shipping`) and Slack `event.text` are dropped by default —
`SENSITIVE`, not `SECRET`, and off until a connector setting opts them in. A
fuller per-field taxonomy is still outstanding. Redaction errs toward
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

## Encryption at rest

Integration credentials are the one class of secret the platform must be able to
*read back* — it has to present them to a provider — so hashing is not an option
and encryption is. AES-256-GCM under `ENCRYPTION_KEY`, an AEAD mode chosen
because it authenticates as well as encrypts: `final()` verifies the tag, so a
tampered ciphertext throws rather than decrypting to plausible garbage.

`ENCRYPTION_KEY` must decode to exactly 32 bytes and is **mandatory in
production** — `configuration.ts` refuses to boot without it rather than falling
back to plaintext. Outside production a missing key becomes an ephemeral
per-process one and logs a warning, so stored credentials do not survive a
restart. The failure is loud rather than hidden.

No response from the integrations controller contains credential material — not
the key, not its digest, not the webhook signing secret, and not the credential's
row id either, because it has no use to a client and is one less thing to
correlate.

## Federated sign-in

The field that carries real weight in an OAuth profile is `emailVerified`. It
decides whether an external identity may attach to an *existing password
account*, and getting it wrong is an account-takeover primitive: anyone able to
create a provider account claiming `victim@company.com` would inherit that
person's access.

So no adapter defaults it to true, each states where its answer comes from, and
false is a normal answer that results in a refusal to link rather than a silent
link. Google's comes from the signed `id_token`, which is the strongest assertion
available from any of these providers.

The identity is the provider's own stable account id, **never** the email.
`federated_accounts` is unique on `(provider, providerAccountId)` for that
reason: an address can be changed or reassigned at the provider, and treating it
as the identity is how one person ends up signed in as another.

A provider is enabled only when both its client id and secret are configured. An
id without a secret fails at the token exchange — after the person has already
left for the provider and come back — so it is treated as not configured at all.

The round trip ends by redirecting to the console with the session in a **URL
fragment**. A fragment is never transmitted to a server, which is the property
being used; the console reads it, exchanges it for httpOnly cookies, and wipes it
with `replaceState` *before* the exchange rather than after, so the tokens are
not still in the address bar if it fails.

## Password reset

`POST /auth/forgot-password` answers identically whether or not the address is
registered, which is affordable here in a way it is not at signup: this endpoint
neither creates nor refuses anything the caller can observe.

Only a SHA-256 digest of the token is stored. `consumedAt` is set rather than the
row deleted, so a second presentation is recognisable as a *replay* instead of as
an unknown token. The address is captured at issue time — a reset requested
before an address change must not work after it — and so is the requesting IP,
because a reset is the single most valuable thing an attacker can trigger and who
asked is worth keeping.

Redeeming a token **revokes every session the account holds**. A reset is usually
a response to a compromise, and leaving the attacker's session alive would defeat
the point of the reset.

## Multi-factor authentication

TOTP (RFC 6238, SHA-1, 6 digits, 30-second steps) plus hashed backup codes. A
correct password is not a session when the account has a factor: login returns a
five-minute challenge token, and `POST /auth/mfa/verify` is what issues the
session. The TOTP secret is encrypted at rest with `ENCRYPTION_KEY`; backup codes
are SHA-256 digests, like every other one-time token.

`organization_settings.requireMfa` is enforced at sign-in. An account without a
factor must enrol before a session exists. The person turning the setting on
must already have MFA, otherwise they would lock themselves out of the control
that turns it off.

## Known gaps

Stated plainly rather than left to be discovered:

- **Email verification is enforced on console sessions.** Signup and unverified
  login return `email_verification_required` and no tokens. Leftover sessions
  may call `/auth/me`, `/auth/verification-link` and `/auth/logout`; everything
  else is `403 email_not_verified`. API keys are not gated on this — collectors
  are not people. Redeeming a password-reset link, or linking a provider that
  asserted `emailVerified`, counts as proof of the inbox.
- **GitHub sign-in does not create InsideMap accounts.** The console offers
  the button; the API links a verified GitHub email to an existing seat of any
  role. An unknown address is `no_account`. Google is the same linking rule.
  The callback lives on the API host (`PUBLIC_API_URL`), not the console proxy,
  because the proxy requires a session and this route exists to produce one.
- **Public rate limiting is keyed by client address.**
  `AUTH_RATE_LIMIT_PER_MINUTE` bounds sign-in, signup, verification, password
  reset, refresh and OAuth start. `ACCOUNTS_RATE_LIMIT_PER_MINUTE` is a tighter
  IP bucket for provisioning. Counters live in Redis when `STREAM_DRIVER=redis`,
  so replicas share one budget. The key is still weak by nature — a NAT shares
  one and an attacker with addresses to spare evades it. Anything stronger
  belongs at the edge, where the real client address is known. Ingest fails
  closed if Redis is down; public auth falls back to an in-process map so a
  Redis blip does not freeze login. Ingest's per-minute budget is
  `min(INGEST_RATE_LIMIT_PER_MINUTE, plan.eventsPerMinute)`; seats, integrations
  and retention are the same entitlement map. SSO/SCIM `can()` is false below
  enterprise; those features are not built yet (WP-5.2 / 5.3).
- **Signup discloses whether an address is registered.** Unavoidably: an endpoint
  that creates accounts must either create one or refuse, and a uniform answer
  would mean silently doing neither. Sign-in and password reset stay uniform,
  which is where the disclosure would actually be worth something to someone
  probing.
- **Webhook secret rotation** keeps the previous inbound secret valid for
  `WEBHOOK_SECRET_GRACE_HOURS` (default 24h) so a provider still signing with
  the old value is not dropped mid-switch.
- **Slack inbound** uses the Events API app Signing Secret and
  `POST /webhooks/slack`, routed by `team_id`. Do not verify Slack deliveries
  with the InsightOS or per-integration HMAC schemes.
- **IP allowlists bind console sessions and first-party API keys.** Empty means
  unrestricted. A missing client address against a non-empty list is a refusal.
  Inbound provider webhooks skip this check — they authenticate by HMAC and
  arrive from ranges the customer cannot list. `PATCH /settings` is
  `security.manage` (owner), not `members.manage`.
- **SSO, SCIM and WebAuthn are not built.** `EntitlementsService.can(org, "sso"|"scim")`
  is true on enterprise; the protocol surfaces are not.
- **The Postgres adapters are not covered by automated tests.** Redis stream
  reclaim and poison-message dead-lettering run in CI against Redis 7 when
  `REDIS_URL` is set. The rest of the suite uses in-memory adapters, which
  implement identical semantics. Postgres has been exercised manually against a
  real PostgreSQL — sign-in, session revocation and audit writes — but that run
  is not part of the suite.
