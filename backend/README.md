# InsideMap — Backend

Preventive process intelligence. The system observes operational events, detects
degradation from evidence, and explains what it found.

The governing principle, and the reason for most of the design decisions here:

> Events provide evidence. Algorithms detect signals. Analysis estimates risk.
> Humans make the important decisions.

Nothing in this system presents an inference as a fact. Every signal carries the
measurements it rests on, every confidence is bounded below 1.0, and no monetary
impact is reported unless someone configured a cost basis.

## Status

The detection pipeline is implemented and tested end to end:

```
webhook / API event → validate → normalize → idempotency → store → queue
  → worker → detect → score → evidence → signal → read back via API
```

Built on top of it, and serving the console today: user authentication with
refresh rotation, RBAC across five roles, password reset, OAuth sign-in, the
process inventory and graph, the overview aggregates, recommendations with a
decision trail, simulations over an M/M/1 projection model, integration
management with credentials encrypted at rest, notifications, organization
settings, member management and the audit log.

**437 tests pass across 32 files, with no infrastructure required.** That
includes the full pipeline driven through real HTTP, tenant isolation,
idempotency under tenfold redelivery, webhook signature forgery and replay,
account provisioning, worker retry and dead-lettering, password reset, OAuth
account linking, and every read surface the console depends on.

Not yet built: the execution engine that would apply an approved recommendation,
the full correlation engine, MFA, and email delivery. See
[Known limitations](#known-limitations).

## Quick start

No Docker, no database, no Redis:

```bash
npm install
PERSISTENCE_DRIVER=memory STREAM_DRIVER=memory npm run dev
```

```bash
npm test
```

The real stack:

```bash
cp .env.example .env
docker compose up
npm run db:seed        # prints an API key and an owner password, once
```

Then generate a dataset **through the real pipeline** — ingestion, the queue, the
detectors — so the signals the console shows were detected rather than inserted:

```bash
npm run db:seed:demo
```

Behind a transaction pooler (Supabase's 6543, or any PgBouncer) `DATABASE_URL`
must carry `?pgbouncer=true&connection_limit=1` and `DIRECT_URL` must point at
the session port. Without the flag every query fails with `42P05`. `.env.example`
explains it.

Further tenants come from the API rather than the seed. Set `PROVISIONING_TOKEN`
first — the endpoint is disabled without it:

```bash
curl -X POST localhost:4000/api/v1/accounts \
  -H "X-Provisioning-Token: $PROVISIONING_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Northwind Traders","plan":"business"}'
```

The API key and webhook secret in that response are shown once and are not
recoverable afterwards.

## What is worth looking at

| Path | Why |
| --- | --- |
| [`src/domain/detection/`](src/domain/detection) | The statistical core: EWMA baselines, three detectors, explainable scoring |
| [`src/domain/detection/scoring.ts`](src/domain/detection/scoring.ts) | Weighted geometric mean, and why the arithmetic product is wrong |
| [`src/domain/simulation/queueing.ts`](src/domain/simulation/queueing.ts) | The M/M/1 projection model, and why legibility beat accuracy |
| [`src/domain/events/idempotency.ts`](src/domain/events/idempotency.ts) | Key derivation and the content-digest fallback |
| [`src/ports/index.ts`](src/ports/index.ts) | Every external interaction, as an interface |
| [`src/modules/auth/`](src/modules/auth) | API keys, sessions, HMAC verification, tenant derivation, RBAC |
| [`src/modules/auth/oauth/providers.ts`](src/modules/auth/oauth/providers.ts) | Why `emailVerified` is the field that matters |
| [`src/infrastructure/crypto/aes-encryptor.ts`](src/infrastructure/crypto/aes-encryptor.ts) | AES-256-GCM for integration credentials at rest |
| [`test/vertical-slice.e2e-spec.ts`](test/vertical-slice.e2e-spec.ts) | The whole pipeline, asserted through HTTP |

## Documentation

- [Architecture](docs/architecture.md) — layers, ports, the pipeline, and the two
  orderings that are load-bearing
- [Detection and scoring](docs/detection.md) — the statistics, and why each gate
  exists
- [Security](docs/security.md) — tenancy, credentials, signatures, and a frank
  list of known gaps
- [API](docs/api.md) — endpoints, envelopes, error codes
- [Database](docs/database.md) — the 35 tables and why each is shaped that way
- [Development](docs/development.md) — how to work on it, including traps that
  have already caused real bugs
- Decisions: [ADR-001 modular monolith](docs/decisions/ADR-001-modular-monolith.md) ·
  [ADR-002 ports and adapters](docs/decisions/ADR-002-ports-and-adapters.md) ·
  [ADR-003 idempotency](docs/decisions/ADR-003-database-enforced-idempotency.md) ·
  [ADR-004 deterministic detection](docs/decisions/ADR-004-deterministic-detection.md) ·
  [ADR-005 signal continuity](docs/decisions/ADR-005-signal-continuity-by-fingerprint.md)

## A few decisions, briefly

**Ports and adapters, with in-memory as a supported driver.** Every port has a
production implementation and an in-memory one — twenty of them now, not the
original six. The in-memory stream reproduces Redis Streams *semantics* —
at-least-once, explicit ack, redelivery count, visibility timeout — not just its
interface, because a queue double that delivered exactly once would let every
at-least-once bug pass the suite untouched.

**Idempotency belongs to the database.** A `SELECT` then `INSERT` is a race, and
concurrent webhook redeliveries lose it. A unique index on
`(organizationId, idempotencyKey)` is the actual guarantee.

**Detect before updating baselines, and damp the update when anomalous.**
Otherwise a sustained incident walks the baseline up to meet it and the signal
resolves itself while the problem is still happening.

**Two gates on every detector.** A minimum sample size, and a minimum *effect
size* independent of statistical significance. The second is the one usually
omitted, and it is why high-volume services drown in alerts nobody reads.

**Signals have continuity.** A fingerprint identifies the condition, not the
occurrence, so an hour-long problem is one row an operator watches — and their
acknowledgement is not undone by the next evaluation.

**SHA-256 for API keys, scrypt for passwords.** Argon2 and its relatives make
guessing low-entropy human passwords expensive. A 160-bit random key is already
infeasible to guess, and a memory-hard KDF on every ingestion request is a
self-inflicted denial of service. Passwords get scrypt from the standard library
— memory-hard, no native module, parameters stored alongside the digest so the
cost can be raised later without invalidating anything.

**A model, in the API, that says it is a model.** The simulator projects with an
M/M/1 queue because every number it produces traces back to two observed
quantities and one formula a reader can check. Every result carries the
assumptions it rests on, and nothing in `src/domain/simulation` may be presented
as a measurement.

**An email sender that admits it did not send.** `NoopEmailSender` returns
`delivered: false`, and callers fall back to returning the link for the console
to display. A no-op that claimed success would make password reset look finished
while being a dead end.

## Known limitations

Stated here rather than left to be found:

- **The Postgres and Redis adapters are not covered by automated tests.** The
  schema and migrations have been applied and exercised against a real
  PostgreSQL 16, but that run is manual and not part of the suite. The in-memory
  adapters, which implement identical semantics, are fully covered. A contract
  suite run against both drivers is the right next step.
- **Rate limiting is per-process**, so with N replicas the effective limit is N×.
  It needs a Redis counter before horizontal scaling; the interface does not
  change.
- **No email delivery.** Verification and reset links are returned in the
  response for the console to display. Every flow that depends on delivery is
  honest about it, but none of them work the way they eventually should.
- **No MFA.** `users.mfaEnabled` and `organization_settings.requireMfa` are
  modelled; neither is enforced.
- **OAuth is unreachable from the console.** Both legs are implemented and
  tested, but no sign-in button starts a round trip, and the callback URL the API
  builds is not on the console proxy's allowlist. See the gaps section in
  `docs/app-map.md`.
- **Process correlation is a deterministic prefix rule**, not the full
  correlation engine. It is stated as a rule and carries no confidence score,
  precisely so it is not mistaken for one.
- **No execution engine.** An approved recommendation records a decision; nothing
  applies it to a connected system.

## Next

1. A contract suite for the Postgres and Redis adapters
2. Email delivery, then enforcing verification
3. Wiring OAuth through to the console
4. The correlation engine, with relationship types and confidence
5. MFA
6. The execution engine, with retries and a dead-letter queue
7. OpenTelemetry traces and metrics
