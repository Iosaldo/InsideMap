# InsideMap — app map

What exists, what backs it, and what guards it. One table per surface, so a
question like "where does the signals console get its data, and who may see it"
is answered by reading a row rather than by grepping two codebases.

**Every console screen is live against the API.** `src/mocks` no longer exists —
it was deleted once the last screen was migrated, so there is no path by which a
screen can silently fall back to invented data. A surface that cannot reach the
API renders an error state and says which one.

---

## Console routes

Public paths are the landing page, `/login`, `/signup`, and the four flows whose
premise is that the visitor cannot sign in yet: `/verify-email`,
`/login/callback`, `/forgot-password` and `/reset-password`. Everything else is
gated by `src/middleware.ts` and re-checked on the server by the `(app)` and
`/onboarding` layouts.

| Route | Screen | API | Tables |
|---|---|---|---|
| `/` | Landing page | — | — |
| `/login` | Sign-in | `POST /auth/login`, `POST /auth/refresh` | `users`, `memberships`, `sessions`, `audit_log` |
| `/login/callback` | Completes an OAuth round trip | `POST /api/auth/session` (console handler) | `sessions` |
| `/signup` | Registration | `POST /auth/signup` | `organizations`, `users`, `memberships`, `api_keys`, `organization_settings`, `email_verification_tokens` |
| `/verify-email` | Confirming an address | `POST /auth/verify-email`, `POST /auth/verification-link` | `email_verification_tokens`, `users` |
| `/forgot-password` | Requesting a reset link | `POST /auth/forgot-password` | `password_reset_tokens`, `audit_log` |
| `/reset-password` | Redeeming one | `POST /auth/reset-password` | `password_reset_tokens`, `users`, `sessions`, `audit_log` |
| `/onboarding/organization` | First-run setup | `GET`/`PATCH /settings`, `GET /organizations` | `organizations`, `organization_settings` |
| `/dashboard` | KPIs, operational health, emerging risks | `GET /overview/kpis`, `/overview/operational-health`, `/overview/emerging-risks`, `/overview/event-volume` | derived from `events`, `signals`, `baselines`, `process_configs` |
| `/processes` | Process inventory | `GET /processes`, `/processes/domains`, `/processes/options` | `process_configs` (+ metrics derived from `events`) |
| `/processes/[id]` | One process: stages, dependencies, series | `GET /processes/:id` | `process_configs`, `process_nodes`, `process_edges`, `process_dependencies` |
| `/process-map` | Cross-process graph | `GET /processes/:id/graph` | `process_nodes`, `process_edges` |
| `/events` | Event timeline and inspector | `GET /events`, `GET /events/:id` | `events` |
| `/signals` | Signal console | `GET /signals` | `signals`, `signal_evidence`, `signal_hypotheses` |
| `/signals/[id]` | Signal detail: evidence, hypotheses | `GET /signals/:id`, `/signals/:id/events`, `POST /signals/:id/acknowledge`, `/mute` | `signals`, `signal_evidence`, `signal_hypotheses`, `events` |
| `/recommendations` | Recommendation queue | `GET /recommendations` | `recommendations`, `recommendation_*` |
| `/recommendations/[id]` | Proposal, evidence, decision trail | `GET /recommendations/:id`, `/recommendations/:id/evidence`, `POST /recommendations/:id/decision` | `recommendations`, `recommendation_steps`, `recommendation_risks`, `recommendation_projected_metrics`, `recommendation_decisions`, `recommendation_signals` |
| `/simulations` | Scenario list and simulator | `GET /simulations`, `/simulations/levers`, `POST /simulations/preview`, `POST /simulations` | `simulations`, `scenario_levers`, `simulation_metrics`, `simulation_node_outcomes` |
| `/simulations/[id]` | Levers, projected outcome | `GET /simulations/:id` | as above |
| `/integrations` | Connected sources | `GET /integrations`, `/integrations/:id`, `POST /integrations/:id/test`, `/connect`, `/disconnect`, `DELETE /integrations/:id` | `integrations`, `integration_processes`, `api_keys` |
| `/team` | Members and the permission matrix | `GET /members`, `/permissions`, `POST /members`, `PATCH`/`DELETE /members/:id` | `users`, `memberships`, `audit_log` |
| `/audit` | Audit trail | `GET /audit` | `audit_log` |
| `/settings` | Org settings, API keys, webhooks, notifications | `GET`/`PATCH /settings`, `GET /api-keys`, `GET /webhooks`, `GET /notifications` | `organization_settings`, `user_preferences`, `api_keys`, `webhook_endpoints`, `notifications` |

Three views on `/events` — the histogram, the facet counts and an event's
correlated siblings — are computed in the console from `GET /events` rather than
served by their own endpoints. Listed here so nobody goes looking for
`/events/histogram`.

The permission matrix rendered on `/team` is not decoration: `GET /permissions`
serves the same table the API enforces, defined once in
`backend/src/modules/auth/authorization.ts`.

## API endpoints

### Public

| Endpoint | Notes |
|---|---|
| `GET /health`, `/health/live`, `/health/ready` | A probe that needs a credential cannot report that the credential store is down. |
| `POST /auth/signup` | Creates an organization, its owner and its first key in one transaction, then issues a session. Rate limited per address. |
| `POST /auth/login` | Mints a session. Uniform answer for unknown address, wrong password and suspended account. Rate limited per address. |
| `POST /auth/refresh` | Rotates. Re-presenting a spent token revokes every session the account holds. |
| `POST /auth/verify-email` | Redeems a one-time link. Public because the link may be opened where nobody is signed in. |
| `POST /auth/forgot-password` | Always answers the same way, whether or not the address is registered. |
| `POST /auth/reset-password` | Redeems a reset token and revokes every session the account holds. |
| `GET /auth/oauth/:provider` | Starts a round trip. Public: it exists to produce a credential. |
| `GET /auth/oauth/:provider/callback` | Ends one, redirecting to the console with the session in a URL fragment. |
| `POST /webhooks/:source/:integrationId` | `@Public()` only in the sense that a provider cannot hold our key; `WebhookGuard` still has to be satisfied by a valid HMAC signature. |

### Session

| Endpoint | Requires | Notes |
|---|---|---|
| `POST /auth/logout` | user principal | Revokes server-side; the access token stops being honoured at once. |
| `POST /auth/verification-link` | user principal | Reissues, invalidating the previous link. |
| `GET /auth/me` | user principal | Profile, role, and the permissions the API will enforce. |
| `GET /notifications`, `POST /notifications/read-all`, `POST /notifications/:id/read` | user principal | User-scoped by construction — a machine has no inbox. |

### Operator

| Endpoint | Requires | Notes |
|---|---|---|
| `POST /accounts` | `PROVISIONING_TOKEN` | The same creation path as signup, for operators provisioning on someone's behalf. |

### Tenant data

All of these accept an API key or a session. Scope is checked on the credential;
permission is a property of a *role*, so an API key satisfies a permission
requirement only by holding the wildcard `*` scope, which an operator has to
grant deliberately. A key never silently inherits an administrator's rights.

| Endpoint | Scope | Permission |
|---|---|---|
| `POST /events` | `events:write` | — |
| `GET /events`, `GET /events/:id` | `events:read` | — |
| `GET /overview/kpis`, `/operational-health`, `/emerging-risks` | `signals:read` | — |
| `GET /overview/event-volume` | `events:read` | — |
| `GET /signals`, `GET /signals/:id`, `GET /signals/:id/events` | `signals:read` | — |
| `POST /signals/:id/acknowledge`, `/mute` | `signals:write` | — |
| `GET /processes`, `/domains`, `/options`, `/:id`, `/:id/graph` | `processes:read` | `processes.view` |
| `GET /recommendations`, `/:id` | `recommendations:read` | `recommendations.view` |
| `GET /recommendations/:id/evidence` | `recommendations:read`, `signals:read` | `recommendations.view` |
| `POST /recommendations/:id/decision` | `recommendations:write` | `recommendations.approve` |
| `GET /simulations`, `/levers`, `/:id`, `POST /simulations/preview` | `simulations:read` | `simulations.run` |
| `POST /simulations` | `simulations:write` | `simulations.run` (user principal only) |
| `GET /integrations`, `/:id`, `POST /:id/test` | `integrations:read` | `integrations.manage` |
| `POST /integrations/:id/connect`, `/disconnect`, `DELETE /integrations/:id` | `integrations:write` | `integrations.manage` |
| `GET /organizations`, `/members`, `/permissions`, `/settings` | `members:read` | — |
| `POST /members`, `PATCH`/`DELETE /members/:id` | `members:write` | `members.manage` |
| `PATCH /settings` | `members:write` | `members.manage` |
| `GET /api-keys` | `api-keys:write` | `api-keys.manage` |
| `GET /webhooks` | `integrations:read` | `integrations.manage` |
| `GET /audit` | `audit:read` | `audit.view` |

`POST /simulations` is restricted to a user principal, unlike its preview. A
saved run carries a `createdBy` and enters an audit trail; a machine writing rows
attributed to nobody is worse than a machine that has to ask a person.

Anything not listed as public is refused by the global `AuthenticationGuard`,
registered as an `APP_GUARD`. A controller added tomorrow is protected without
anyone deciding to protect it.

## Roles

Defined once, enforced in the guard, served by `GET /permissions`, rendered on
`/team`.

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

Some endpoints are marked `@AllowPrincipals("user")` and refuse a key outright —
notifications, member management, saving a simulation. These are operations that
must name a person, and letting a key perform them would produce audit rows
attributed to nobody.

## How the console reaches the API

The browser never calls the API directly. It calls `/api/proxy/<path>`, a route
handler that attaches the session server-side, because the access token lives in
an httpOnly cookie that script cannot read — which is the point of putting it
there.

The proxy carries an allowlist rather than tunnelling everything: its only
authorization is "holds a session cookie", and that is too weak a gate for every
endpoint the API has. The list is currently:

```text
signals  events     health      integrations  overview   processes
recommendations     simulations organizations members    permissions
audit    notifications          api-keys      webhooks   settings
```

plus the single path `auth/me`. The rest of `auth/` is deliberately absent:
login, refresh and logout mint or rotate the cookies this handler only reads, and
they have their own routes under `/api/auth` that know how to set them.

When the API answers 401, the proxy rotates the refresh token and retries once.
Rotations are remembered for a minute, keyed by the token that was spent, because
parallel requests all carry the same cookie until a response updates it — and
without that memory the second request to arrive re-presents a spent token, which
the API correctly treats as theft and answers by revoking every session the
account holds.

A 204 or 304 from the API is returned bodiless. Constructing a `Response` with a
body on those statuses throws, which turned every successful DELETE behind this
proxy into a 500 for an operation that had already happened.

## Where the console keeps its session

In two httpOnly cookies set by `/api/auth/login`: `insightos_session` (the
access token, path `/`) and `insightos_refresh` (path `/api`). No token is ever
readable from JavaScript, which is the difference between an XSS bug that defaces
a page and one that walks off with a session.

The refresh cookie's path is `/api` rather than `/api/auth`, and that is load
bearing: `/api/proxy` is what spends it when an access token expires mid-session,
and a cookie scoped to `/api/auth` alone is simply never sent there — which would
sign people out every fifteen minutes.

The access cookie deliberately outlives its token by a minute. An expired cookie
is indistinguishable from no session, and the console can do better than asking
for a password while it still holds a refresh token that works.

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

### Signing in with a provider

`GET /auth/oauth/:provider` starts the round trip and the callback ends it by
redirecting to `/login/callback` with the session in a **URL fragment**. A
fragment is never sent to a server, which is why it carries the tokens instead of
a query string; the console reads it, exchanges it for cookies through
`/api/auth/session`, and wipes it from the address bar with `replaceState` before
navigating — before the network call, not after, so the tokens are not still in
the address bar if the exchange fails.

The field that carries real weight is `emailVerified`. It decides whether an
external identity may attach to an existing password account, and defaulting it
to true would be an account-takeover primitive. No provider adapter defaults it.

### Recovering a password

`POST /auth/forgot-password` answers identically whether or not the address
exists. Redeeming a token revokes every session the account holds — a reset is
usually a response to a compromise, and leaving the attacker's session alive
would defeat it.

### Delivery, or the lack of it

There is no email provider. `NoopEmailSender` reports `delivered: false` rather
than claiming success, and the callers read that flag and return the link for the
console to display. Nothing in the product ever claims a message was sent that
was not. Swapping in a real provider is one line in `InfrastructureModule`.

### Getting data on screen

`npm run db:seed` creates an organization, an owner account and an API key.
`npm run db:seed:demo` then generates events **through the real pipeline** —
ingestion, the queue, the detectors — so the signals the console displays were
detected rather than inserted. Re-running it is absorbed by the idempotency
index; `--fresh` draws a new dataset.

`backend/docs/database.md` covers the tables — what each one holds, why it is
shaped that way, and which are written by running code today.

## Known gaps in the console

- **No provider button starts an OAuth sign-in.** The API implements both legs
  and `/login/callback` handles the return, but no sign-in form offers Google or
  GitHub, so the flow is unreachable from the UI today.
- **The proxy allowlist does not cover the OAuth callback.** The API builds its
  redirect URI as `<CONSOLE_URL>/api/proxy/api/v1/auth/oauth/<provider>/callback`,
  and that path begins with `api`, which is not an allowed prefix — so the proxy
  answers 404. Both halves of this need settling together before OAuth is wired
  to a button.
- **Refresh-rotation memory is per-process.** A second console instance has its
  own map, so overlapping requests across instances can still spend the same
  refresh token twice. Closing that properly means a tolerance window on rotation
  in the API, which is the API's decision to make, not something the console can
  fake.
