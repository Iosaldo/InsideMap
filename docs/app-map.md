# InsideMap — app map

What exists, what backs it, and what guards it. One table per surface, so a
question like "where does the signals console get its data, and who may see it"
is answered by reading a row rather than by grepping two codebases.

Three columns matter and are kept honest:

- **Data today** — `live` means the console calls the endpoint and the API
  serves it. `calls, unserved` means the console calls it and the API has no
  such route yet, so the screen renders its error state; it never falls back to
  `src/mocks`, because an unfinished feature that looks like demo data is
  indistinguishable from an outage.
- **API** — the endpoint that serves (or will serve) the screen.
- **Tables** — where the data lives once it is real.

---

## Console routes

Every route below is protected except the four marked public. `src/middleware.ts`
redirects an unauthenticated visitor to `/login`, and both
`src/app/(app)/layout.tsx` and `src/app/onboarding/layout.tsx` re-check on the
server. The public set is exactly `/`, `/login`, `/signup`, `/verify-email` and
the `/api/auth/*` handlers.

| Route | Screen | Data today | API | Tables |
|---|---|---|---|---|
| `/` | Landing page | **public**, static | — | — |
| `/login` | Sign-in | live | `POST /auth/login`, `POST /auth/refresh` | `users`, `memberships`, `sessions`, `audit_log` |
| `/signup` | Registration | live | `POST /auth/signup` | `organizations`, `users`, `memberships`, `api_keys`, `organization_settings`, `email_verification_tokens` |
| `/verify-email` | Confirming an address | live | `POST /auth/verify-email` | `email_verification_tokens`, `users` |
| `/onboarding/organization` | Post-signup setup | `localStorage` | *planned* `PATCH /organizations` | `organization_settings` |
| `/dashboard` | Operational health, KPIs, emerging risks | live | `GET /overview/kpis`, `/operational-health`, `/emerging-risks`, `/event-volume` | derived from `events`, `signals`, `baselines` |
| `/processes` | Process inventory | calls, unserved | *planned* `GET /processes`, `/processes/domains` | `process_configs` (+ derived metrics from `events`) |
| `/processes/[id]` | One process: stages, dependencies, series | calls, unserved | *planned* `GET /processes/:id` | `process_configs`, `process_nodes`, `process_edges`, `process_dependencies` |
| `/process-map` | Cross-process graph | calls, unserved | *planned* `GET /processes/:id/graph` | `process_nodes`, `process_edges` |
| `/events` | Event timeline and inspector | live | `GET /events`, `GET /events/:id` | `events` |
| `/signals` | Signal console | live | `GET /signals` | `signals`, `signal_evidence`, `signal_hypotheses` |
| `/signals/[id]` | Signal detail: evidence, hypotheses | live | `GET /signals/:id`, `/events`, `POST /signals/:id/acknowledge`, `/mute` | `signals`, `signal_evidence`, `signal_hypotheses`, `events` |
| `/recommendations` | Recommendation queue | calls, unserved | *planned* `GET /recommendations` | `recommendations`, `recommendation_*` |
| `/recommendations/[id]` | Proposal, evidence, decision trail | calls, unserved | *planned* `GET /recommendations/:id`, `/evidence`, `POST /:id/decision` | `recommendations`, `recommendation_steps`, `recommendation_risks`, `recommendation_projected_metrics`, `recommendation_decisions`, `recommendation_signals` |
| `/simulations` | Scenario list | calls, unserved | *planned* `GET /simulations`, `/simulations/levers` | `simulations`, `scenario_levers` |
| `/simulations/[id]` | Levers, projected outcome | calls, unserved | *planned* `GET /simulations/:id`, `POST /simulations`, `/simulations/preview` | `simulations`, `scenario_levers`, `simulation_metrics`, `simulation_node_outcomes` |
| `/integrations` | Connected sources | calls, unserved | *planned* `GET /integrations`, `/integrations/:id` | `integrations`, `integration_processes`, `api_keys` |
| `/team` | Members and the permission matrix | calls, unserved | *planned* `GET /members`, `GET /permissions` | `users`, `memberships` |
| `/audit` | Audit trail | calls, unserved | *planned* `GET /audit` | `audit_log` |
| `/settings` | Org settings, API keys, webhooks, notifications | calls, unserved | *planned* `GET /organizations`, `/api-keys`, `/webhooks`, `/notifications` | `organization_settings`, `user_preferences`, `api_keys`, `webhook_endpoints`, `notifications` |

The permission matrix rendered on `/team` is not decoration: it is the same
table the API enforces, defined once in
`backend/src/modules/auth/authorization.ts`.

## API endpoints

| Endpoint | Auth | Requires | Notes |
|---|---|---|---|
| `GET /health`, `/health/live`, `/health/ready` | **public** | — | A probe that needs a credential cannot report that the credential store is down. |
| `POST /auth/signup` | **public** | — | Creates an organization, its owner and its first key in one transaction, then issues a session. Rate limited per address. |
| `POST /auth/verify-email` | **public** | — | Redeems a one-time link. Public because the link may be opened where nobody is signed in. |
| `POST /auth/verification-link` | session | user principal | Reissues, invalidating the previous link. |
| `POST /accounts` | operator token | `PROVISIONING_TOKEN` | The same creation path for operators provisioning on someone's behalf. |
| `POST /auth/login` | **public** | — | Mints a session. Uniform answer for unknown address, wrong password and suspended account. Rate limited per address. |
| `POST /auth/refresh` | **public** | — | Rotates. Re-presenting a spent token revokes every session the account holds. |
| `POST /auth/logout` | session | user principal | Revokes server-side; the access token stops being honoured at once. |
| `GET /auth/me` | session | user principal | Profile, role, and the permissions the API will enforce. |
| `POST /events` | API key or session | scope `events:write` | Rate limited per tenant. |
| `GET /events`, `GET /events/:id` | API key or session | scope `events:read` | Cursor-paginated; there is no unbounded fetch. |
| `GET /overview/kpis`, `/operational-health`, `/emerging-risks` | API key or session | scope `signals:read` | Derived on read from events, signals and baselines — nothing is precomputed. |
| `GET /overview/event-volume` | API key or session | scope `events:read` | |
| `POST /webhooks/:source/:integrationId` | **HMAC signature** | valid signature | `@Public()` only in the sense that a provider cannot hold our key; `WebhookGuard` still has to be satisfied. |
| `GET /signals` | API key or session | scope `signals:read` | |
| `GET /signals/:id` | API key or session | scope `signals:read` | A signal in another tenant is reported absent, never forbidden. |
| `GET /signals/:id/events` | API key or session | scope `signals:read` | The events the signal cites, resolved tenant-scoped. Compact shape — no payloads. |
| `POST /signals/:id/acknowledge` | API key or session | scope `signals:write` | Records the acting user, or the key when a machine calls it. |
| `POST /signals/:id/mute` | API key or session | scope `signals:write` | Suppresses without resolving; the condition is still tracked. |

Anything not listed as public is refused by the global `AuthenticationGuard`,
which is registered as an `APP_GUARD`. A controller added tomorrow is protected
without anyone deciding to protect it.

## Roles

Defined once, enforced in the guard, rendered on `/team`.

| Permission | viewer | analyst | operator | admin | owner |
|---|:--:|:--:|:--:|:--:|:--:|
| `processes.view` | ● | ● | ● | ● | ● |
| `signals.view` | ● | ● | ● | ● | ● |
| `recommendations.view` | ● | ● | ● | ● | ● |
| `simulations.run` | | ● | ● | ● | ● |
| `signals.acknowledge` | | | ● | ● | ● |
| `processes.edit` | | | ● | ● | ● |
| `recommendations.approve` | | | | ● | ● |
| `integrations.manage` | | | | ● | ● |
| `members.manage` | | | | ● | ● |
| `audit.view` | | | | ● | ● |
| `api-keys.manage` | | | | ● | ● |
| `billing.manage` | | | | | ● |

Each role is a superset of the one to its left, which is asserted in
`authorization.spec.ts` — a promotion never removes something and a demotion
never leaves something behind.

## Two kinds of credential

| | API key | Session |
|---|---|---|
| Holder | a machine (collector, integration) | a person |
| Presented as | `X-API-Key`, or `Authorization: Bearer iok_…` | `Authorization: Bearer <jwt>` |
| Lifetime | until revoked or expired | 15 minutes, refreshed for up to 30 days |
| Authorization from | scopes stored on the credential | role, re-read from `memberships` on every request |
| Stored as | SHA-256 of the key | nothing; only a keyed digest of the refresh token |
| Revocation | `revokedAt` on the key | `revokedAt` on the session, effective immediately |

Both resolve onto one `TenantContext`, and that context is the *only* source of
`organizationId` anywhere in the API. An organization id arriving in a body, a
query string or a header is attacker-controlled input and is never honoured.

## How the console reaches the API

The browser never calls the API directly. It calls `/api/proxy/<path>`, a route
handler that attaches the session server-side, because the access token lives in
an httpOnly cookie that script cannot read — which is the point of putting it
there.

The proxy carries an explicit allowlist rather than tunnelling everything: its
only authorization is "holds a session cookie", and that is too weak a gate for
every endpoint the API has. It currently admits `signals`, `events`, `health`,
`integrations`, `overview`, `processes`, `recommendations`, `simulations`,
`organizations`, `members`, `permissions`, `audit`, `notifications`, `api-keys`
and `webhooks`, plus the single path `auth/me`. The rest of `auth/` is
deliberately absent: login, refresh and logout mint or rotate the cookies this
handler only reads, and they have their own routes under `/api/auth`.

When the API answers 401, the proxy rotates the refresh token and retries once.
Rotations are remembered for a minute, keyed by the token that was spent, because
parallel requests all carry the same cookie until a response updates it — and
without that memory the second request to arrive re-presents a spent token, which
the API correctly treats as theft and answers by revoking every session the
account holds.

## Where the console keeps its session

In two httpOnly cookies set by `/api/auth/login`: `insightos_session` (the
access token, path `/`) and `insightos_refresh` (path `/api/auth`, so it is not
attached to every request the console makes). No token is ever readable from
JavaScript, which is the difference between an XSS bug that defaces a page and
one that walks off with a session.

## Data model

### Creating an account

`POST /auth/signup` writes the organization, the owner, their OWNER membership,
the tenant's settings and its first API key **in one transaction**. That is not
tidiness: an organization with a key but no member authenticates machines and
locks out every person, because the console resolves each session through a
membership. The endpoint used to produce exactly that and report success.

A company name is not unique but a slug is, so a taken slug is resolved by
appending a counter rather than by refusing the signup — telling a customer that
their own company name is unavailable would be absurd.

There is no email service, so the verification link is returned once and shown
on screen for the person to open or copy. Nothing claims a message was sent.

### Getting data on screen

`npm run db:seed` creates an organization, an owner account and an API key.
`npm run db:seed:demo` then generates events **through the real pipeline** —
ingestion, the queue, the detectors — so the signals the console displays were
detected rather than inserted. Re-running it is absorbed by the idempotency
index; `--fresh` draws a new dataset.

`backend/docs/database.md` covers the tables — what each one holds, why it is
shaped that way, and which are written by running code today.
