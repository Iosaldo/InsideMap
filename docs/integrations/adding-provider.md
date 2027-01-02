# Adding a provider

A new connector is a plugin. It should not rewrite ingest, health, audit, or
the wizard shell.

1. **Adapter** — `SourceAdapter.normalize` in `backend/src/domain/events/adapters/`. Register it in `app.module.ts`.
2. **Auth** — implement `ConnectorProvider` with the right `authMode`. Optional methods stay unimplemented; do not stub them to fake success.
3. **Catalogue** — add a row in `catalogue.ts` (and the landing `enterprise-systems.tsx`). `available` is derived from the adapter registry.
4. **Resources** — `listResources(connection: ConnectorContext)` if the operator must pick something. Persist selection via `IntegrationResourceRepository`. For `connection` auth, metadata on each resource holds the column mapping.
5. **Subscribe or poll** — webhooks through `/webhooks/:source/:handle` (or app-level `/webhooks/:source` when the provider has one URL). Poll via `poll` / `initialSync`; the lifecycle worker runs them. Connection vendors poll by watermark; they do not install triggers or open replication slots. OTLP vendors (OpenTelemetry, OpenLLMetry) share `POST /otlp/v1/traces`; the adapter `source` must still match the catalogue `vendor`. See [openllmetry.md](openllmetry.md).
6. **Secrets** — encrypt through `IntegrationCredentialRepository`. Never return them. Use `*_CONNECTOR_*` env vars, not sign-in or billing keys. Database passwords live in the encrypted connection JSON (`accessToken` column), never in `settings`.
7. **Tests** — unit adapter, signature scheme, tenant isolation, invalid HMAC, no secret in GET. Connection vendors: blocked hosts, SSL policy, mapping normalize.
8. **Register** — `ConnectorRegistry` and `SourceAdapterRegistry` in `app.module.ts`.

`POSTGRES_CONNECTOR_ALLOW_PRIVATE=true` lets a self-hosted worker reach RFC1918. Metadata addresses stay refused.

Until steps 1 and 8 exist, leave the catalogue entry `available: false`.
