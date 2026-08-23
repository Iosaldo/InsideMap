"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, Plug, Settings2 } from "lucide-react";
import { toast } from "sonner";

import { SearchField } from "@/components/common/filter-bar";
import { DefinitionRow, SectionHeader } from "@/components/common/page-header";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/common/states";
import { StatusBadge, StatusDot } from "@/components/common/status-indicator";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/overlays";
import { useAppState } from "@/hooks/use-app-state";
import { useIntegrations } from "@/hooks/use-insight-queries";
import { INTEGRATION_CATEGORIES } from "@/lib/api/integrations.api";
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
  const { data, isLoading, error, refetch } = useIntegrations({ search });

  const byCategory = useMemo(
    () => (data ? groupBy(data, (integration) => integration.category) : null),
    [data],
  );

  const failing = data?.filter((integration) => integration.state === "error") ?? [];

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

      {data?.length === 0 && (
        <EmptyState
          title="No integrations match"
          description="Clear the search to see everything connected to this workspace."
          icon={Plug}
        />
      )}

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
                  <IntegrationCard key={integration.id} integration={integration} />
                ))}
              </div>
            </section>
          );
        })}
    </div>
  );
}

function IntegrationCard({ integration }: { integration: Integration }) {
  const { now } = useAppState();
  const state = STATE_BADGE[integration.state];
  // An unmeasured lag is not a slow one, so it never lights the warning.
  const lagging = (integration.ingestLagSeconds ?? 0) > 60;

  return (
    <Card className="flex flex-col transition-colors hover:border-border-strong">
      <div className="flex items-start gap-3 p-4 pb-3">
        <span
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-md border text-2xs font-bold",
            integration.state === "error"
              ? "border-critical-border bg-critical-bg text-critical"
              : "border-border bg-surface-inset text-muted-foreground",
          )}
          aria-hidden
        >
          {integration.name.slice(0, 2).toUpperCase()}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-[0.8125rem] font-semibold">{integration.name}</p>
            <StatusDot status={integration.health} />
          </div>
          <p className="truncate text-2xs text-faint-foreground">{integration.vendor}</p>
        </div>

        <Badge variant={state.variant} className="shrink-0">
          {state.label}
        </Badge>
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

      <div className="mt-auto flex items-center gap-2 border-t border-border px-4 py-2.5">
        <StatusBadge status={integration.health} />
        <Button
          variant="secondary"
          size="xs"
          className="ml-auto"
          onClick={() =>
            toast.info(`${integration.name} configuration`, {
              description: "Scopes, field mapping and retry policy would open here.",
            })
          }
        >
          <Settings2 />
          Configure
        </Button>
      </div>
    </Card>
  );
}

export function IntegrationCatalogueHint() {
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-3 p-4">
        <Plug className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium">Looking for something that is not here?</p>
          <p className="mt-0.5 text-2xs text-muted-foreground">
            InsideMap ingests any system that can emit webhooks or expose a polling API. Cloud providers,
            message brokers and internal services are all supported through the generic collector.
          </p>
        </div>
        <Button variant="outline" size="sm">
          Browse catalogue
        </Button>
      </CardContent>
    </Card>
  );
}
