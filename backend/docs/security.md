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

## Known gaps

Stated plainly rather than left to be discovered:

- **Rate limiting is per-process.** With N replicas the effective limit is N
  times the configured one. It needs to move to a Redis counter before
  horizontal scaling; the interface does not change.
- **No MFA.** `users.mfaEnabled` and `organization_settings.requireMfa` are
  modelled and neither is enforced yet; a second factor is not part of the
  sign-in flow.
- **No email delivery.** `NoopEmailSender` reports `delivered: false` and callers
  fall back to returning the verification or reset link in the response for the
  console to display. Nothing claims a message was sent that was not — but every
  flow depending on delivery works differently from how it eventually should, and
  a link in an API response is not a link in an inbox. Replacing the sender is
  one line in `InfrastructureModule`.
- **Email verification is not enforced.** An unverified address is recorded, not
  blocked: with no way to deliver a link, gating the console behind one would
  make a new tenant unusable. Enforcement belongs with the mail service.
- **OAuth is not reachable from the console.** Both legs are implemented and
  tested, but no sign-in button starts a round trip and the callback URL the API
  builds is not on the console proxy's allowlist. Nothing is exposed by this —
  the flow simply does not run.
- **Public rate limiting is per-process and keyed by client address.**
  `AUTH_RATE_LIMIT_PER_MINUTE` bounds sign-in, signup, verification and password
  reset, which the tenant-keyed limiter could not: it runs after authentication
  and has nothing to count before one exists. The key is weak by nature — a NAT
  shares one and an attacker with addresses to spare evades it — and with N
  replicas the effective limit is N times the configured one. It makes abuse cost
  something; it does not make it impossible. Anything stronger belongs at the
  edge, where the real client address is known.
- **Signup discloses whether an address is registered.** Unavoidably: an endpoint
  that creates accounts must either create one or refuse, and a uniform answer
  would mean silently doing neither. Sign-in and password reset stay uniform,
  which is where the disclosure would actually be worth something to someone
  probing.
- **Webhook secret rotation** has no dual-secret grace period, so rotating one
  requires brief coordination with the provider.
- **Only one organization setting is enforced.** `PATCH /settings` accepts
  `sessionIdleMinutes` and strips everything else, deliberately: a value nothing
  honours must not reach the database, where it would later read as a control
  that was configured. `requireMfa` is the notable one that looks like a security
  control and is not one yet.
- **The Postgres and Redis adapters are not covered by automated tests.** The
  migration and the schema have been applied and exercised against a real
  PostgreSQL 16 — sign-in, session revocation and audit writes were verified
  end to end through the compiled API — but that run is manual and not part of
  the suite. The in-memory adapters, which implement identical semantics, are
  fully covered.
