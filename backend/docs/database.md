# Database

PostgreSQL, through Prisma. 32 tables across six areas. This document says what
each holds and why it is shaped that way; `prisma/schema.prisma` is the
authority on columns.

Run `npm run prisma:migrate` to apply migrations, `npm run db:seed` to create a
development organization with an owner account and an API key.

## Conventions

- **Tenancy.** Every tenant-owned row carries `organizationId` and is indexed on
  it first. The value always comes from the authenticated credential — never
  from a request body, query string or header.
- **Time.** Domain instants are `BigInt` epoch milliseconds, matching the domain
  model and the frontend; only row lifecycle columns (`createdAt`, `updatedAt`)
  are `DateTime`. Storing an event's timestamp as `timestamptz` and the same
  instant as a number in three other places is how a timezone bug gets three
  chances to appear.
- **Derived values are not stored.** Health scores, latencies, throughput and
  SLA compliance are computed from `events` on read. A stored metric is a cache
  with no invalidation story, and a stale health score is worse than none.
- **Deletion is soft where an audit trail matters** — credentials, memberships,
  processes — and hard where it does not.
- **Enums** carry the frontend's vocabulary in screaming case, so a value maps
  mechanically rather than through a lookup nobody maintains.

## Tenancy and identity

| Table | Holds | Notes |
|---|---|---|
| `organizations` | Tenant root | Everything cascades from here. |
| `users` | People | Global, not tenant-scoped: one human can belong to several organizations, and duplicating them would duplicate their password. |
| `memberships` | Who belongs to which tenant, in what role | The only place a role is recorded, so authorization always names a tenant. Unique on `(organizationId, userId)`. |
| `sessions` | Refresh-token lineage | Access tokens are stateless JWTs and are not stored; this row is what makes logout and revocation real. Holds a keyed digest, never the token. `rotatedToId` makes a replayed refresh token recognisable as theft. |
| `api_keys` | Machine credentials | SHA-256 of the key only. `prefix` is a non-secret lookup handle and doubles as the integration handle in webhook URLs. `webhookSecret` verifies inbound signatures. |
| `organization_settings` | Tenant preferences | One row per tenant, enforced by using `organizationId` as the primary key. |
| `user_preferences` | Console preferences | Presentation only — nothing here may affect authorization. |

## Events and detection — *written by running code*

| Table | Holds | Notes |
|---|---|---|
| `events` | Canonical operational events | Idempotency is a unique index on `(organizationId, idempotencyKey)`, enforced by the database rather than by a read-then-write that concurrent deliveries would race. |
| `signals` | Detected conditions | Unique on `(organizationId, fingerprint, state)`: one open signal per condition. Risk score is stored decomposed so a ranking stays explainable after the weighting changes. |
| `signal_evidence` | Measurements backing a signal | Never an inference. |
| `signal_hypotheses` | Candidate explanations, ranked, each with what would confirm it | The platform has correlational evidence only, and the schema refuses to call it a cause. |
| `baselines` | EWMA state per (tenant, series, metric) | |
| `detected_conditions` | How long a condition has been continuously present | Drives the consecutive-hit threshold before a signal is raised. |

## Process topology

| Table | Holds | Notes |
|---|---|---|
| `process_configs` | What the platform cannot observe and must be told: business impact, SLA target, cost per failure, ownership | Unique on both `scopeKey` and `slug` per tenant. |
| `process_nodes` | Steps in the process map | Positions are stored because the layout is authored; an auto-layout that reshuffles on every render destroys the spatial memory operators build up. |
| `process_edges` | Transitions, with branch shares | Referenced by node key, so a rename never breaks the graph. |
| `process_dependencies` | Databases, APIs and queues a process relies on | Health against them is measured from events, not stored. |

## Integrations

| Table | Holds | Notes |
|---|---|---|
| `integrations` | Connected sources | References an `api_keys` row rather than copying the secret, so revoking a key revokes the integration with it. |
| `integration_processes` | Which processes an integration feeds | A join table, not an array column, so the mapping is referentially sound both ways. |
| `webhook_endpoints` | Outbound delivery targets | Success and failure are two counters, not a percentage: counters can be incremented concurrently without losing writes. |

## Recommendations

| Table | Holds |
|---|---|
| `recommendations` | The proposal, with `improvementLow`/`improvementHigh` as two columns because the value is a forecast and a point estimate reads as a promise |
| `recommendation_steps` | Ordered implementation plan |
| `recommendation_risks` | What could go wrong, and the mitigation |
| `recommendation_projected_metrics` | Expected effect per metric, with a mandatory uncertainty band |
| `recommendation_decisions` | Append-only decision trail; a rejection followed by an approval is two rows |
| `recommendation_signals` | The signals cited as evidence |

## Simulations

| Table | Holds |
|---|---|
| `simulations` | The run, its verdict and the assumptions the model made — carried alongside the result so a verdict cannot be read without its caveats |
| `scenario_levers` | What was changed; numeric levers carry a value, structural ones are on/off |
| `simulation_metrics` | Baseline vs simulated, with a mandatory uncertainty band |
| `simulation_node_outcomes` | Per-node saturation, allowed to exceed 100% because a node at 140% *is* the finding |

Time series are JSON columns on `simulations`: they are written once and read
whole, never queried by point, so a row per sample would be a large table with
no query that needs it.

## Governance

| Table | Holds | Notes |
|---|---|---|
| `audit_log` | Who did what, including what was refused | `organizationId` is nullable: a failed sign-in may not resolve to a tenant, and that is exactly the row an operator wants to find. Actor identity is duplicated as text so the row survives deletion of the user or key it names. |
| `notifications` | In-app notifications | `userId` is nullable — addressed to a person when personal, to the tenant when not. |

## Migrations

| Migration | What it does |
|---|---|
| `00000000000000_init` | Ingestion, detection and credentials — the first vertical slice |
| `20260818120000_platform_tables` | Identity, sessions, process topology, integrations, recommendations, simulations and governance |

The second migration adds `slug` and `updatedAt` to a table that may already
hold rows, so it adds them nullable, backfills the slug from `scopeKey`, breaks
any collision by appending the id, and only then applies `NOT NULL`. Prisma's
generated one-shot `ADD COLUMN ... NOT NULL` aborts on any non-empty database —
that is, on every environment that matters.

## Signal fingerprints

`signals` is unique on `(organizationId, fingerprint, state)`. A partial unique
index over open states only would be better; Prisma cannot express one, so the
repository releases the fingerprint when a signal resolves. If this moves to raw
SQL, the index to write is:

```sql
CREATE UNIQUE INDEX signals_open_fingerprint
    ON signals ("organizationId", fingerprint)
 WHERE state IN ('ACTIVE', 'ACKNOWLEDGED');
```
