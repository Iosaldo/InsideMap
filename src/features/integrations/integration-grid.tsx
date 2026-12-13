"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Loader2,
  Plug,
  PlugZap,
  Power,
  RefreshCw,
  Settings2,
  Stethoscope,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { Can } from "@/components/common/can";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { SearchField } from "@/components/common/filter-bar";
import { DefinitionRow, SectionHeader } from "@/components/common/page-header";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/common/states";
import { StatusBadge, StatusDot } from "@/components/common/status-indicator";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/overlays";
import { useAppState } from "@/hooks/use-app-state";
import {
  useDeleteIntegration,
  useIntegrationCatalogue,
  useIntegrations,
  useSetIntegrationState,
  useSyncIntegration,
  useTestIntegration,
} from "@/hooks/use-insight-queries";
import {
  INTEGRATION_CATEGORIES,
  type CatalogueEntry,
} from "@/lib/api/integrations.api";
import { IntegrationConfigDialog } from "./integration-config-dialog";
import { ConnectWizard, PostgresConfigureDialog } from "./connect-wizard";
import { ConnectorDocsDialog, authModeLabel } from "./connector-docs-dialog";
import { IntegrationVendorIcon } from "./integration-icon";
import { ResourcePicker } from "./resource-picker";
import { formatDuration, formatNumber, formatPercent, formatRelative } from "@/lib/format";
import { cn, groupBy } from "@/lib/utils";
import type { Integration, IntegrationState } from "@/types/organization";

const STATE_BADGE: Record<IntegrationState, { label: string; variant: "ok" | "warn" | "critical" | "outline" }> =
  {
    connected: { label: "Connected", variant: "ok" },
    degraded: { label: "Degraded", variant: "warn" },
    error: { label: "Error", variant: "critical" },
    disconnected: { label: "Disconnected", variant: "outline" },
  };

export function IntegrationGrid() {
  const [search, setSearch] = useState("");
  const [connecting, setConnecting] = useState<CatalogueEntry | null>(null);
  const { data, isLoading, error, refetch } = useIntegrations({ search });
  const catalogue = useIntegrationCatalogue();

  const byCategory = useMemo(
    () => (data ? groupBy(data, (integration) => integration.category) : null),
    [data],
  );

  const failing = data?.filter((integration) => integration.state === "error") ?? [];
  const catalogueByCategory = useMemo(
    () => (catalogue.data ? groupBy(catalogue.data, (entry) => entry.category) : null),
    [catalogue.data],
  );

  return (
    <div className="space-y-5">
      {failing.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-critical-border bg-critical-bg px-3 py-2 text-xs text-critical">
          <AlertTriangle className="size-3.5 shrink-0" />
          <span className="font-medium">
            {failing.length} integration{failing.length === 1 ? " is" : "s are"} failing.
          </span>
          <span className="text-critical/85">
            Processes that depend on {failing.map((i) => i.name).join(", ")} cannot be fully observed right
            now.
          </span>
        </div>
      )}

      <SearchField
        value={search}
        onChange={setSearch}
        placeholder="Search integrations…"
        className="max-w-xs"
      />

      {isLoading && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <CardSkeleton key={i} height={150} />
          ))}
        </div>
      )}

      {error && <ErrorState error={error} onRetry={() => refetch()} />}

      {data?.length === 0 &&
        (search ? (
          <EmptyState
            title="No integrations match"
            description="Clear the search to see everything connected to this workspace."
            icon={Plug}
          />
        ) : (
          <EmptyState
            title="Nothing connected yet"
            description="Pick a connector from the catalogue below. Each type has its own setup — OAuth, a webhook handover, or a database connection."
            icon={Plug}
          />
        ))}

      {byCategory &&
        INTEGRATION_CATEGORIES.map((category) => {
          const items = byCategory[category.key];
          if (!items?.length) return null;
          return (
            <section key={category.key} className="space-y-3">
              <SectionHeader
                title={category.label}
                actions={
                  <span data-numeric className="text-2xs text-faint-foreground">
                    {items.length} connected
                  </span>
                }
              />
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {items.map((integration) => (
                  <IntegrationCard
                    key={integration.id}
                    integration={integration}
                    catalogueEntry={
                      catalogue.data?.find((entry) => entry.vendor === integration.vendor) ?? null
                    }
                  />
                ))}
              </div>
            </section>
          );
        })}

      <section className="space-y-3">
        <SectionHeader title="Catalogue" />
        {catalogue.isLoading && (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }, (_, i) => (
              <CardSkeleton key={`cat-${i}`} height={120} />
            ))}
          </div>
        )}
        {catalogue.error && (
          <ErrorState error={catalogue.error} onRetry={() => catalogue.refetch()} />
        )}
        {catalogueByCategory &&
          INTEGRATION_CATEGORIES.map((category) => {
            const entries = catalogueByCategory[category.key];
            if (!entries?.length) return null;
            return (
              <div key={`cat-${category.key}`} className="space-y-2">
                <p className="eyebrow">{category.label}</p>
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                  {entries.map((entry) => (
                    <CatalogueCard
                      key={entry.vendor}
                      entry={entry}
                      onConnect={() => setConnecting(entry)}
                    />
                  ))}
                </div>
              </div>
            );
          })}
      </section>

      <ConnectWizard
        entry={connecting}
        open={connecting !== null}
        onOpenChange={(next) => {
          if (!next) setConnecting(null);
        }}
      />
    </div>
  );
}

function IntegrationCard({
  integration,
  catalogueEntry,
}: {
  integration: Integration;
  catalogueEntry: CatalogueEntry | null;
}) {
  const { now } = useAppState();
  const [configuring, setConfiguring] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [postgresStep, setPostgresStep] = useState<"connection" | "tables" | null>(null);
  const [docsOpen, setDocsOpen] = useState(false);
  const setState = useSetIntegrationState();
  const remove = useDeleteIntegration();
  const test = useTestIntegration();
  const pull = useSyncIntegration();

  const state = STATE_BADGE[integration.state];
  // An unmeasured lag is not a slow one, so it never lights the warning.
  const lagging = (integration.ingestLagSeconds ?? 0) > 60;
  const disconnected = integration.state === "disconnected";
  /*
    Authorized, but pointed at nothing. The operator granted access at the
    provider and then never chose a repository — so there is a real integration
    here with a real token, and one step left. Offering Reconnect would be wrong:
    there is nothing to reconnect to yet.

    `resourceLabel` is what keeps this off the manually-configured sources, whose
    `externalId` is also null and always will be.
  */
  const awaitingResource = integration.resourceLabel !== null && integration.externalId === null;
  const awaitingPostgres =
    integration.authType === "connection" && integration.state === "disconnected";
  const vendorName = catalogueEntry?.name ?? integration.vendor;

  return (
    <Card className="flex flex-col transition-colors hover:border-border-strong">
      <div className="flex items-start gap-3 p-4 pb-3">
        <IntegrationVendorIcon
          vendor={integration.vendor}
          tone={integration.state === "error" ? "critical" : "default"}
        />

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-[0.8125rem] font-semibold">{integration.name}</p>
            <StatusDot status={integration.health} />
          </div>
          <p className="truncate text-2xs text-faint-foreground">{vendorName}</p>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1">
          <Badge variant={state.variant}>{state.label}</Badge>
          {catalogueEntry && (
            <Button
              variant="link"
              size="xs"
              className="h-auto px-0 text-muted-foreground"
              onClick={() => setDocsOpen(true)}
            >
              How it works
            </Button>
          )}
        </div>
      </div>

      <p className="line-clamp-2 px-4 pb-3 text-xs leading-relaxed text-muted-foreground">
        {integration.description}
      </p>

      <dl className="grid grid-cols-2 gap-x-4 border-t border-border px-4 py-3">
        <DefinitionRow label="Last event" align="stack">
          <span className="text-xs">
            {integration.lastEventAt === null
              ? "—"
              : formatRelative(integration.lastEventAt, now)}
          </span>
        </DefinitionRow>
        <DefinitionRow label="Events · 24h" align="stack">
          <span data-numeric className="text-xs">
            {formatNumber(integration.eventsProcessed24h, { compact: true })}
          </span>
        </DefinitionRow>
        <DefinitionRow label="Error rate" align="stack">
          <span
            data-numeric
            className={cn("text-xs", (integration.errorRatePct ?? 0) > 1 && "text-warn")}
          >
            {formatPercent(integration.errorRatePct, { decimals: 1 })}
          </span>
        </DefinitionRow>
        <DefinitionRow label="Business failures · 24h" align="stack">
          <span data-numeric className="text-xs">
            {formatNumber(integration.businessFailures24h, { compact: true })}
          </span>
        </DefinitionRow>
        <DefinitionRow label="Ingest lag" align="stack">
          <InfoTooltip content="Delay between an event happening in the source system and it being available in InsideMap.">
            <span data-numeric className={cn("cursor-help text-xs", lagging && "text-warn")}>
              {integration.ingestLagSeconds === null
                ? "—"
                : formatDuration(integration.ingestLagSeconds * 1000)}
            </span>
          </InfoTooltip>
        </DefinitionRow>
      </dl>

      {integration.mappedProcesses.length > 0 && (
        <div className="border-t border-border px-4 py-2.5">
          <p className="eyebrow mb-1.5">Feeds</p>
          <ul className="flex flex-wrap gap-1">
            {integration.mappedProcesses.map((process) => (
              <li key={process}>
                <Badge variant="outline">{process}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border px-4 py-2.5">
        <StatusBadge status={integration.health} />
        <Can permission="integrations.manage">
          <Button
            variant="ghost"
            size="xs"
            className="ml-auto"
            disabled={test.isPending}
            onClick={async () => {
              try {
                const report = await test.mutateAsync(integration.id);
                toast.message(`${integration.name}: ${report.findings[0] ?? report.health}`, {
                  description: report.findings.slice(1).join(" ") || undefined,
                });
              } catch {
                toast.error(`${integration.name} could not be tested`);
              }
            }}
          >
            {test.isPending ? <Loader2 className="animate-spin" /> : <Stethoscope />}
            Test
          </Button>
          {integration.capabilities?.sync && !disconnected && (
            <Button
              variant="ghost"
              size="xs"
              disabled={pull.isPending}
              onClick={async () => {
                try {
                  await pull.mutateAsync(integration.id);
                  toast.success(`Sync queued for ${integration.name}`);
                } catch {
                  toast.error(`${integration.name} does not pull — it only receives webhooks`);
                }
              }}
            >
              {pull.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              Sync
            </Button>
          )}
          <Button
            variant="secondary"
            size="xs"
            onClick={() => {
              if (integration.authType === "connection") {
                setPostgresStep("tables");
                return;
              }
              setConfiguring(true);
            }}
          >
            <Settings2 />
            Configure
          </Button>

          {/*
            Three states, not two. An authorization that never picked anything
            is the odd one: it has a token but no subscription, so the only
            thing worth offering is the step that was abandoned.

            Reconnecting is not destructive — it restores something the same
            person turned off, with the credential the provider already holds —
            so it does not ask twice. Disconnecting does.
          */}
          {awaitingPostgres ? (
            <Button variant="default" size="xs" onClick={() => setPostgresStep("tables")}>
              <PlugZap />
              Finish setup
            </Button>
          ) : awaitingResource ? (
            <Button variant="default" size="xs" onClick={() => setChoosing(true)}>
              <PlugZap />
              Finish setup
            </Button>
          ) : disconnected ? (
            <Button
              variant="secondary"
              size="xs"
              disabled={setState.isPending}
              onClick={async () => {
                try {
                  await setState.mutateAsync({ id: integration.id, action: "connect" });
                  toast.success(`${integration.name} is accepting deliveries again`);
                } catch {
                  toast.error(`${integration.name} could not be reconnected`);
                }
              }}
            >
              <PlugZap />
              Reconnect
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="xs"
              className="shrink-0"
              onClick={() => setDisconnecting(true)}
            >
              <Power />
              Disconnect
            </Button>
          )}

          {/*
            Icon only, and last. Delete is the rarest action on this card and the
            only one that cannot be undone, so it does not compete for width with
            the two people actually use — but it is still on the card rather than
            buried, because hunting for how to remove something is its own kind
            of bad. The label lives on the button for screen readers and on the
            dialog for everyone.
          */}
          <Button
            variant="ghost"
            size="xs"
            aria-label={`Delete ${integration.name}`}
            title="Delete"
            className="text-muted-foreground hover:text-critical"
            onClick={() => setDeleting(true)}
          >
            <Trash2 />
          </Button>
        </Can>
      </div>

      <IntegrationConfigDialog
        integration={integration}
        open={configuring}
        onOpenChange={setConfiguring}
      />

      <ConnectorDocsDialog
        entry={catalogueEntry}
        open={docsOpen}
        onOpenChange={setDocsOpen}
      />

      {catalogueEntry && integration.authType === "connection" && (
        <PostgresConfigureDialog
          entry={catalogueEntry}
          integration={integration}
          open={postgresStep !== null}
          startAt={postgresStep ?? "tables"}
          onOpenChange={(next) => {
            if (!next) setPostgresStep(null);
          }}
        />
      )}

      <ResourcePicker
        integrationId={integration.id}
        resourceLabel={integration.resourceLabel ?? undefined}
        open={choosing}
        onOpenChange={setChoosing}
      />

      <ConfirmDialog
        open={disconnecting}
        onOpenChange={setDisconnecting}
        title={`Disconnect ${vendorName}?`}
        destructive
        confirmLabel="Disconnect"
        consequence={
          <>
            {integration.name} will stop sending events immediately. Any process that depends on
            this source loses its feed until you reconnect it.
            <span className="mt-2 block">
              Nothing is deleted. The signing secret stays valid, so you can reconnect without
              changing anything at {vendorName}, and events already ingested stay where they are.
            </span>
          </>
        }
        onConfirm={async () => {
          await setState.mutateAsync({ id: integration.id, action: "disconnect" });
          toast.success(`${integration.name} disconnected`);
        }}
      />

      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${integration.name}?`}
        destructive
        confirmLabel="Delete integration"
        consequence={
          <>
            This cannot be undone. The credential is revoked immediately, the
            {integration.resourceLabel ? " webhook registered at the provider is removed," : ""} and
            the signing secret is gone for good — connecting {vendorName} again means setting it up
            from scratch.
            <span className="mt-2 block">
              Everything it already delivered stays: the events remain, and the audit trail still
              shows what this integration did and when.
            </span>
            <span className="mt-2 block">
              To stop deliveries without losing the setup, disconnect it instead.
            </span>
          </>
        }
        onConfirm={async () => {
          await remove.mutateAsync(integration.id);
          toast.success(`${integration.name} deleted`);
        }}
      />
    </Card>
  );
}

export function IntegrationCatalogueHint() {
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-3 p-4">
        <Plug className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium">Each connector has its own setup</p>
          <p className="mt-0.5 text-2xs text-muted-foreground">
            GitHub authorizes at the provider. Stripe hands you a webhook. PostgreSQL connects to a
            database you already run — useful when there is no public SaaS to subscribe to.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function CatalogueCard({
  entry,
  onConnect,
}: {
  entry: CatalogueEntry;
  onConnect: () => void;
}) {
  const [docsOpen, setDocsOpen] = useState(false);
  const modeLabel = authModeLabel(entry.authMode);

  return (
    <Card className={cn("flex flex-col", !entry.available && "opacity-60")}>
      <CardContent className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-start gap-3">
          <IntegrationVendorIcon vendor={entry.vendor} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-[0.8125rem] font-semibold">{entry.name}</p>
              <Badge variant="outline">{modeLabel}</Badge>
            </div>
            <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">{entry.description}</p>
          </div>
        </div>
        {entry.unavailableReason && (
          <p className="text-2xs text-faint-foreground">{entry.unavailableReason}</p>
        )}
        <div className="mt-auto flex items-center justify-end gap-2">
          <Button variant="ghost" size="xs" onClick={() => setDocsOpen(true)}>
            How it works
          </Button>
          {!entry.available ? (
            <Badge variant="outline">In development</Badge>
          ) : entry.connected ? (
            <Badge variant="ok">Connected</Badge>
          ) : (
            <Can permission="integrations.manage">
              <Button variant="secondary" size="xs" onClick={onConnect}>
                Connect
              </Button>
            </Can>
          )}
        </div>
        <ConnectorDocsDialog
          entry={entry}
          open={docsOpen}
          onOpenChange={setDocsOpen}
          onConnect={entry.available && !entry.connected ? onConnect : undefined}
        />
      </CardContent>
    </Card>
  );
}
