# Change plans — enterprise security, reliability, scale

How InsideMap moves from a secure-enough pilot to something an enterprise CISO
can connect operational systems to. Derived from the 7 Sep 2026 audit. Scores
and findings live in the audit canvas; this file is the **work sequence**.

Rules that apply to every package:

- One concern per PR. Do not mix a mailer with Redis reclaim.
- Tests prove the invariant. A comment in `security.md` is not the proof.
- Do not add Kafka, Kubernetes, an OLAP store, or a new connector “while we are
  here.” Stubs stay `available: false` until their security design exists.
- Do not claim SOC 2 / ISO 27001 / GDPR-certified. Document controls; certification
  is a later, separate programme.

Effort: **S** ≤ 1 day, **M** 2–4 days, **L** a week, **XL** multi-week.

---

## Sequence

```
WP-1.*  security foundation     ← start here; blocks production internet exposure
WP-2.*  integration security    ← after 1.3 (SSRF) and 1.4 (secret URLs)
WP-3.*  reliability             ← can run in parallel with 1.* except 3.1 needs Redis
WP-4.*  entitlements + scale    ← after 1.5 (Redis rate limits)
WP-5.*  enterprise identity     ← after 1.1 (real mail)
WP-6.*  operations / DR         ← after 3.* so restore drills mean something
```

---

## WP-1 — Security foundation

Close the two ways an internet-facing API currently hands secrets to a caller,
and the ways a replica farm silently undoes rate limits.

### WP-1.1 Never return one-time tokens in API responses  **S · CRITICAL F1, F10**

**Problem.** `NoopEmailSender` reports `delivered: false`. Forgot-password and
email-verification then put the raw token in the JSON body. Anyone who can
`POST /auth/forgot-password` can reset any known address.

**Change.**

- Production (`NODE_ENV=production`): boot refuses to start unless a real
  `EmailSender` is configured. Same fail-closed pattern as `ENCRYPTION_KEY`.
- Non-production may keep the no-op, but the token must **never** appear in an
  HTTP response. Log a local-only line or write to a dev mailbox dump behind an
  explicit `DEV_RETURN_EMAIL_LINKS=true` that production configuration rejects.
- Console forgot-password / verify flows must not depend on `data.token`.

**Files.** `infrastructure.module.ts`, email port + a first SMTP or provider
adapter, `password-reset.service.ts`, signup/verify services, `configuration.ts`,
`src/features/auth/forgot-password-form.tsx`, `src/app/api/auth/forgot-password/route.ts`,
`backend/test/password-reset.e2e-spec.ts`.

**Accept.** e2e: forgot-password body is identical for known and unknown emails
and contains no token. Production config without a mailer fails to boot.
Reset still works when a token is presented from a delivered message.

### WP-1.2 Rate-limit refresh, OAuth start, and provisioning  **S · MEDIUM F11**

**Problem.** `POST /auth/refresh` and OAuth start/callback are `@Public()` with
no `PublicRateLimitGuard`. `POST /accounts` is bounded only by a shared token.

**Change.** Apply the public limiter to refresh, OAuth start, MFA public routes
already covered, and a dedicated tighter bucket for `/accounts` keyed by IP
(in-process is acceptable until WP-1.5).

**Files.** `auth.controller.ts`, `oauth.controller.ts`, `accounts.controller.ts`,
`public-rate-limit.guard.ts`, `oauth.e2e-spec.ts`, `auth.e2e-spec.ts`.

**Accept.** Flooding refresh or OAuth start returns 429. Login limiter still
fires. Legitimate sign-in still works.

### WP-1.3 Stop returning outbound webhook URLs; encrypt outbound secrets  **M · HIGH F3**

**Problem.** Slack/Teams incoming-webhook URLs are bearer credentials and are
selected in `WEBHOOK_LISTING_FIELDS`. Outbound `WebhookEndpoint.secret` is
plaintext.

**Change.**

- List/get return `urlHost` (or a redacted `https://hooks.slack.com/…****`) never
  the full URL. Full URL only on create, once, matching API-key issuance.
- Encrypt `WebhookEndpoint.secret` with the existing AES-GCM encryptor (same
  path as inbound webhook secrets). Migrate existing rows.
- Dispatcher decrypts only in `listDeliverable`.

**Files.** `prisma.adapters.ts`, `organization.service.ts` / controller DTO,
`schema.prisma` if a `urlHost` column is added, `ports` `WebhookRecord`,
console webhook settings panel, organization e2e.

**Accept.** List JSON has no `hooks.slack.com/services/` path. Dispatcher still
delivers. Create response still shows the URL once.

### WP-1.4 SSRF: resolve, then allow  **M · HIGH F4**

**Problem.** `assertDeliverableUrl` checks hostname **strings**. `fetch` follows
redirects. DNS rebinding and `169.254.169.254` via a public name both work.

**Change.**

- Resolve A/AAAA, reject loopback, RFC1918, link-local, ULA, metadata ranges
  (`169.254.169.254`, `fd00:ec2::254`).
- `redirect: "manual"` (or a max of 0 redirects). If a 3xx is required later,
  re-run the IP check on the Location host.
- Pin HTTPS only (already true). Timeout (align with WP-3.3).
- Tests: localhost, 10.x literal, `metadata.google.internal`, IPv6 `::1`,
  redirect-to-private. Do not ship an exploit script; ship **deny** tests.

**Files.** `organization.service.ts` `assertDeliverableUrl`, new
`infrastructure/net/ssrf.ts`, `signal-dispatcher.service.ts`, unit tests.

**Accept.** Each deny case is a unit test. Dispatcher never calls `fetch` until
the resolved addresses pass.

### WP-1.5 Redis-backed rate limits  **M · HIGH F7**

**Problem.** In-process `Map`s. N API replicas ⇒ N× the documented limit.
Console refresh coalescing is the sibling problem (WP-1.6).

**Change.** Same `RateLimitGuard` / `PublicRateLimitGuard` interface; Redis INCR
+ PEXPIRE (or a small port `RateLimiter`). Fail **closed** for ingest/webhooks
if Redis is down (prefer 503 over unlimited). Fail **open** vs closed for
browser login is a product choice — document it; recommend closed for ingest,
open-with-local-fallback for login so a Redis blip does not lock a company out.
Key: `org` for ingest, `ip|path` for public auth.

**Files.** new Redis adapter + memory adapter for tests, both guards,
`security.md`, e2e that two logical processes share one counter (memory adapter
can be a shared singleton in the harness).

**Accept.** Two harness instances (or two guard instances sharing the port)
share the budget. Docs no longer say “per-process is the production limiter.”

### WP-1.6 Console refresh coalescing across instances  **M · HIGH F7**

**Problem.** `rotations` Map in the Next proxy. Two console instances spend the
same refresh token; the API treats that as theft and revokes every session.

**Change.** Prefer fixing it in the API: a short reuse window on the *current*
refresh hash (e.g. 10–30s) that returns the already-rotated pair instead of
killing the account. Document as intentional. Proxy map stays as a single-instance
optimisation.

**Files.** `auth.service.ts` `refresh()`, session adapter, `auth.e2e-spec.ts`
(reuse-within-window vs reuse-after-window), proxy comment in `route.ts`.

**Accept.** Two overlapping refresh presentations of the same token within the
window both succeed with the new pair. A presentation after the window still
revokes.

### WP-1.7 Console security headers  **S · MEDIUM F16**

**Change.** `headers()` in `next.config.ts`: `Content-Security-Policy` (strict
enough for App Router + React Flow), `Referrer-Policy`, `X-Content-Type-Options`,
`Permissions-Policy`, HSTS already partially in middleware. Do not break OAuth
popups/redirects.

**Accept.** Middleware tests or a small headers test. Login, OAuth callback, and
process-map still load.

---

## WP-2 — Integration security

### WP-2.1 Slack inbound: Events API or un-list  **M · HIGH F5**

Either implement Slack’s `v0:` signature + timestamp + `url_verification`
challenge, **or** set catalogue `available: false` and remove “Available today”
from the landing page. Do not leave a mis-signed adapter marked available.

**Files.** `webhook.guard.ts`, `webhook-signature.service.ts`, `slack.adapter.ts`,
`ingestion.controller.ts`, `catalogue.ts`, `enterprise-systems.tsx`, webhook e2e.

### WP-2.2 Bind `:source` to `integration.vendor`  **S · MEDIUM F12**

After the handle resolves to an integration, the path source must match its
vendor (generic excepted). Wrong adapter + valid HMAC must 404.

### WP-2.3 GitHub connector scopes  **M · HIGH F6**

Re-evaluate whether `repo` is required. If GitHub still has no narrower scope
that lists private repos and registers a hook, keep `repo,admin:repo_hook` but:

- Document in catalogue: data accessed, actions, blast radius.
- Store granted scopes on the credential row.
- UI must show the grant **before** redirect (already has `grantSummary` — make
  it unavoidable).
- Prefer GitHub Apps later (WP-2.x follow-up, XL); out of this package.

### WP-2.4 Payload classification and redaction  **L · MEDIUM F13**

Replace “key name contains secret” as the only control.

- Classify adapter fields: `PUBLIC | INTERNAL | CONFIDENTIAL | SENSITIVE | SECRET`.
- `SECRET` never stored. `SENSITIVE` (email, Slack `text`) stored only if the
  connector config opts in; default off for Slack message bodies.
- Stripe: keep amount/status/id; drop customer email/address unless an org
  setting enables it.

**Files.** `payload.ts`, each adapter, ingest e2e snapshots, `security.md`.

### WP-2.5 Dual-secret webhook rotation  **M · MEDIUM**

Inbound `webhookSecret` rotation accepts the previous secret for a configurable
grace (e.g. 24h). Stripe/GitHub/generic verifiers try current then previous.

Do **not** build Stripe Connect, Sheets, Salesforce, or a Postgres source in
this phase.

---

## WP-3 — Reliability

### WP-3.1 Reclaim idle pending Redis entries  **M · CRITICAL F2**

`XAUTOCLAIM` (or `XCLAIM` of idle PEL entries) before or after `XREADGROUP >`.
Idle time ≥ worker visibility timeout. Memory adapter already has this; Redis
must match.

**Accept.** Kill the worker mid-batch in a test (or a scripted e2e against Redis);
another consumer delivers the message. Not “documentation says at-least-once.”

### WP-3.2 Fix `deliveryCount`  **S · HIGH F9**

Do not use `XPENDING COUNT 1` + `find(id)`. Read the pending entry for that id
(`XPENDING … id id` or the claim response’s delivery count). Then the existing
`EVENT_STREAM_MAX_DELIVERIES` + DLQ path can actually fire.

**Accept.** A poison payload is dead-lettered after N deliveries on the Redis
adapter, not only on memory.

### WP-3.3 Outbound fetch timeouts + bounded concurrency  **S**

Dispatcher `fetch` must have AbortSignal timeout (5s is already mentioned —
enforce). Cap in-flight deliveries. A hung Slack URL must not stall the worker
loop.

### WP-3.4 Circuit breaker for providers  **M**

Per `(organizationId, vendor)`: consecutive failures → `DEGRADED` / skip poll
for a cooldown. GitHub 429 respected (`Retry-After`). One tenant’s GitHub outage
must not block Stripe ingest (ingest is already inbound — this is for connector
sync and outbound dispatch).

### WP-3.5 Postgres/Redis adapter tests in CI  **L · MEDIUM F15**

Optional job with Compose Postgres 16 + Redis. Run a slice: login, ingest+idempotency,
webhook HMAC, stream consume+ack+reclaim. Not the full 400+ suite on day one.

---

## WP-4 — Entitlements and scale

### WP-4.1 Central entitlement module  **L · HIGH F8**

One module. Plans stay on `organizations.plan`. Limits live in one table or
config map keyed by plan: events/min, events/month, members, integrations,
retention days, SSO, SCIM. Controllers ask `entitlements.can(org, "sso")` /
`entitlements.consume(org, "ingest")`. No `if (plan === "enterprise")` in
random handlers.

Ingest already has a per-org rate limit; bind it to the entitlement, not a
global env default only.

### WP-4.2 Enforce retention  **M · F17**

`organization_settings` retention is stored and ignored. Worker or a scheduled
job deletes/archives events older than the entitlement cap. Audit log has its
own, longer, floor that org admins cannot shorten below.

### WP-4.3 Detection window bound  **S · F18**

Lower `findInWindow` take, or page the window. A 10k-row load is not a query
limit, it is a memory limit. Measure before partitioning.

**Do not** introduce event partitioning or an analytics DB in this phase.

---

## WP-5 — Enterprise identity

Depends on WP-1.1 (mail actually arrives).

### WP-5.1 Enforce email verification  **M · F10**

Block console session (not ingest API keys) until verified, once mail works.
Existing unverified owners need a grace or a forced verify screen.

### WP-5.2 SSO (OIDC first, SAML later)  **XL**

Authentication (IdP) remains separate from authorization (membership + role).
Map IdP `groups` → InsideMap roles in org settings. Do not invent a second
RBAC. Microsoft Entra and Okta as OIDC; SAML is a follow-up because it is a
different protocol surface.

### WP-5.3 SCIM 2.0 deprovision  **XL**

Create/deactivate users and memberships. Leaving employee → membership revoked
+ sessions revoked (the revoke path already exists).

### WP-5.4 WebAuthn / passkeys  **L**

After TOTP. Org policy: optional → required. Do not replace TOTP in the first
cut; add a second factor type.

### WP-5.5 `security.manage` / SECURITY_ADMIN  **M**

New role or permission for SSO/SCIM/retention/IP allowlists, so an org admin
who manages members is not automatically the security admin. Owner still can.

### WP-5.6 IP allowlists that bind  **M**

Settings already pretend. Enforce on session establishment and API keys. Ingest
webhooks **cannot** use the customer IP allowlist (providers egress from their
own ranges) — document that exception.

---

## WP-6 — Operations, privacy, DR

### WP-6.1 Observability  **L · F19**

Wire `OTEL_EXPORTER_OTLP_ENDPOINT` that already exists. Traces on HTTP + worker
consume. Metrics: ingest 202/401/429, queue depth, PEL size, worker lag, login
failures. P50/P95/P99 on ingest and `/overview/*`.

### WP-6.2 Security detections  **M**

Count: failed logins / org / 15m, 403 storm, mass API-key create, mass role
change, export volume. Write to audit (already append-only) and a metric.
SIEM export is a webhook of those events, not a new product.

### WP-6.3 Audit durability  **M · F14**

Stop cascading audit rows on org delete, or copy them to an operator-only
table first. Org admin still cannot DELETE via API (already true).

### WP-6.4 Backup / restore drill  **M · DR 12/100**

Runbook: Supabase PITR, Redis is expendable (replay from Postgres unpublished
events — only if persist-before-publish is strictly true; verify). Quarterly
restore to a scratch project. Record RPO/RTO as **targets after the drill**,
not claims.

### WP-6.5 Trust center + incident procedure  **M**

Public page: what we access, encryption, subprocessors (Render, Supabase,
Vercel), “controls implemented / certification pending.” Internal: credential
leak, tenant exposure, webhook abuse — detect, revoke, notify, postmortem
template. No fake badges.

### WP-6.6 Load tests  **L**

k6 or similar against a staging API: 1k/10k events/min ingest; tenant A flood /
tenant B dashboard SLO; login 429 behaviour; webhook replay. Gate none of this
on 100k until 10k is green.

### WP-6.7 GDPR-ready export/delete  **L · Privacy 34/100**

Org-scoped export of a user’s rows; deletion of personal fields with audit.
Do not call this “GDPR compliant.” Call it “erasure request tooling.”

---

## First two weeks (if only one engineer)

1. WP-1.1 tokens out of API (even before a real mailer: stop returning them).
2. WP-1.3 redact outbound URLs.
3. WP-3.1 + WP-3.2 Redis reclaim and deliveryCount.
4. WP-1.2 throttle refresh/OAuth.
5. WP-2.1 unlist Slack or fix signatures.
6. WP-1.4 SSRF resolve-then-allow.

That set removes the two CRITICAL findings and the loudest HIGH credential leaks.
Everything else can wait a sprint without pretending the platform is finished.
