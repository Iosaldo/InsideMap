# Integration platform

InsideMap treats external systems as **event sources**. The platform is two
layers that must not be merged:

| Layer | Job | Lives in |
| --- | --- | --- |
| `ConnectorProvider` | Authorize, discover, subscribe, poll, refresh | `backend/src/modules/integrations/connectors/` |
| `SourceAdapter` | Normalize an inbound envelope into `NormalizedEvent` | `backend/src/domain/events/adapters/` |

A vendor is `available` only when a `SourceAdapter` is registered, and OAuth /
connection vendors also need a `ConnectorProvider` in `app.module.ts`. A
connector without an adapter would mint a URL that answers `unsupported_source`
forever; an adapter without a connector would send the operator into a grant
the API cannot complete.

OAuth for **sign-in** (`modules/auth/oauth`) is a different registry and a
different set of env vars (`GITHUB_CLIENT_*`). Connector GitHub uses
`GITHUB_CONNECTOR_CLIENT_*`. Connector Slack uses `SLACK_CONNECTOR_*` plus
`SLACK_SIGNING_SECRET` (app-level Events API).

## Auth modes

The catalogue `authMode` tells the wizard which step to inject:

- `webhook_handover` — mint URL + signing secret (Stripe, generic)
- `oauth` — three-leg authorize / callback / pick resource (GitHub repositories, Slack channels)
- `github_app` — installation JWT (not yet registered)
- `api_key` — encrypted secret, never returned (OpenTelemetry and OpenLLMetry share `POST /otlp/v1/traces`)
- `connection` — encrypted connection JSON (PostgreSQL). Probe before persist, then map tables.

## Evidence

Observed events are `events` rows. `integration_syncs` is the **job**, not a
second evidence store. Do not invent causation in the connector layer.

## Adding a provider

See [adding-provider.md](adding-provider.md).
