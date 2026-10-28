# Development

## Run it with no infrastructure

The fastest path, and the one used by the test suite:

```bash
cd backend
npm install
PERSISTENCE_DRIVER=memory STREAM_DRIVER=memory npm run dev
```

The whole pipeline runs in one process. No Postgres, no Redis, no Docker. State
is lost on restart, which is the point — it is for exploring and testing.

## Run it with real infrastructure

```bash
cd backend
cp .env.example .env      # then fill it in
docker compose up
```

Brings up Postgres, Redis, a one-shot migration job, the API and the worker. The
API and worker both wait for migrations to complete, so neither ever starts
against an unapplied schema.

Then seed a tenant, an owner account and an API key:

```bash
npm run db:seed
```

The key and the owner password are printed once and neither is stored in
plaintext. Running the seed again issues a new key rather than recovering the
old. Sign in with the printed credentials:

```bash
curl -X POST http://localhost:4000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"owner@acme.test","password":"<printed>"}'
```

The console (`npm run dev` in the repository root) reaches the API through
`INSIGHTOS_API_URL`; see `.env.example` there.

## Commands

| Command                   | What it does                                |
| ------------------------- | ------------------------------------------- |
| `npm run dev`             | API with reload                             |
| `npm run dev:worker`      | Worker with reload                          |
| `npm run prisma:migrate`  | Apply migrations                            |
| `npm test`                | Full suite. Needs no services locally; CI sets `REDIS_URL` and `DATABASE_URL` so Redis stream tests and RLS isolation tests against pgvector run too. |
| `npm run test:watch`      | Watch mode                                  |
| `npm run test:coverage`   | Coverage report                             |
| `npm run typecheck`       | `tsc --noEmit`                              |
| `npm run lint`            | ESLint                                      |
| `npm run build`           | Compile to `dist/`                          |
| `npm run prisma:generate` | Regenerate the client after a schema change |
| `npm run db:seed`         | Seed an organization, an owner account and an API key |
| `npm run db:seed:demo`    | Generate demo events through the real pipeline |

Both dev scripts compile with `tsc` and run the output under `node --watch`
rather than running the TypeScript directly. That is not a stylistic
preference: Nest resolves constructor injection from `design:paramtypes`
metadata, which esbuild-based runners do not emit, so a provider injected by
type resolves to `undefined` and the application refuses to boot.

## Working on the domain

`src/domain` has no framework imports and does no I/O. Keep it that way — it is
what makes the detection engine testable by constructing inputs directly.

If a domain function needs the time, an id, or anything from outside the process,
it takes it as a parameter or through a port. `DetectionEngine` receives an
`IdGenerator`; detectors receive a `now`.

## Adding a source integration

1. Implement `SourceAdapter` in `src/domain/events/adapters/`.
2. Register it in the `SourceAdapterRegistry` factory in `app.module.ts`.
   Availability is derived from that registry — do not list a connector as
   receivable until its real signature scheme is implemented.
3. Add its signature scheme: per-integration HMAC in `webhook.guard.ts`
   `SCHEME_BY_SOURCE`, or an app-level guard (Slack: `SlackWebhookGuard` +
   `POST /webhooks/slack`) when the provider has one Request URL.

Nothing else changes. The pipeline, the detectors and storage only ever see
`NormalizedEvent`.

Two traps worth knowing, both of which have already caused real bugs here:

- **Timestamps.** Use `coerceTimestamp`. Providers send epoch seconds, epoch
  milliseconds, ISO strings and numeric strings, and `Date.parse("1772000000")`
  reads a *year*.
- **Status words.** Use `inferOutcome`. Provider status tokens are snake_case,
  and `_` is a regex word character — `\bfailed\b` does not match
  `payment_failed`.

## Adding a detector

1. Implement `Detector` in `src/domain/detection/detectors/`.
2. Add it to the array in the `DetectionEngine` factory in `app.module.ts`.

Return `NO_DETECTION` when there is nothing, `{ kind: "observed", fingerprint }`
when the condition is present but gated, and `{ kind: "finding", finding }` when
it should be reported. Getting the middle one wrong means a sustain gate can
never open.

Give every finding a `fingerprint` that identifies the *condition*, not the
occurrence — no severity, no measured values, nothing that changes as the
incident evolves.

## Testing

Unit tests live beside their subject as `*.spec.ts`; end-to-end tests live in
`test/` as `*.e2e-spec.ts` and boot the real application through the real HTTP
stack.

Some notes learned the hard way:

- Warm baselines before expecting a detector to fire — five evaluation windows
  minimum. A test that ingests failures immediately will correctly see nothing.
- Create a fresh harness per test. The in-memory adapters hold state, and a
  shared instance lets one test's events warm another's baselines.
- When testing signatures, sign and send **the same string**. Superagent
  JSON-serialises a `Buffer` body, so sending a Buffer transmits
  `{"type":"Buffer","data":[…]}` and the signature will not match what arrives.
