"use client";

import Link from "next/link";
import { ArrowUpRight, TrendingUp } from "lucide-react";

import { ConfidenceIndicator, SeverityBadge } from "@/components/common/indicators";
import { AllClearState, ErrorState, RowSkeleton } from "@/components/common/states";
import { StatusRail } from "@/components/common/status-indicator";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/overlays";
import { useAppState } from "@/hooks/use-app-state";
import { useEmergingRisks } from "@/hooks/use-insight-queries";
import { SEVERITY_TO_STATUS } from "@/lib/constants";
import { formatCurrency, formatRelative } from "@/lib/format";
import type { EmergingRisk } from "@/types/overview";

export function EmergingRisksPanel() {
  const { data, isLoading, error, refetch } = useEmergingRisks();

  return (
    <Card className="flex h-full min-w-0 flex-col">
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>Emerging Risks</CardTitle>
          {data && data.length > 0 && (
            <span data-numeric className="rounded bg-muted px-1 text-2xs text-muted-foreground">
              {data.length}
            </span>
          )}
        </div>
        <Button variant="ghost" size="xs" asChild>
          <Link href="/signals">
            All signals
            <ArrowUpRight />
          </Link>
        </Button>
      </CardHeader>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {isLoading && <RowSkeleton rows={4} />}
        {error && <ErrorState error={error} onRetry={() => refetch()} compact className="m-4" />}
        {data?.length === 0 && (
          <AllClearState
            className="m-4"
            compact
            title="No emerging risks"
            description="Every monitored process is inside its expected envelope for the selected window."
          />
        )}
        {data && data.length > 0 && (
          <ul className="divide-y divide-border">
            {data.map((risk) => (
              <li key={risk.id}>
                <RiskRow risk={risk} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function RiskRow({ risk }: { risk: EmergingRisk }) {
  const { now } = useAppState();
  const status = SEVERITY_TO_STATUS[risk.severity];
  const unmeasurable = risk.potentialImpact.amount === 0;

  return (
    <div className="relative px-4 py-3 transition-colors hover:bg-accent/40">
      <StatusRail status={status} />

      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={risk.severity} />
        <Link
          href={`/processes/${risk.processId}`}
          className="text-[0.8125rem] font-medium hover:text-primary hover:underline"
        >
          {risk.processName}
        </Link>
        <span className="ml-auto shrink-0 text-2xs text-faint-foreground">
          {formatRelative(risk.detectedAt, now)}
        </span>
      </div>

      <p className="mt-1.5 text-xs font-medium leading-snug">{risk.headline}</p>
      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{risk.detail}</p>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <ConfidenceIndicator confidence={risk.confidence} variant="compact" />

        <InfoTooltip
          content={
            unmeasurable
              ? "No exposure has been measured because this process cannot currently be observed."
              : "Modelled exposure over the next 6 hours if the current trajectory continues. This is a projection, not a booked loss."
          }
        >
          <span className="flex cursor-help items-center gap-1 text-xs">
            <span className="text-faint-foreground">Impact</span>
            <span data-numeric className={unmeasurable ? "text-faint-foreground" : "font-medium text-critical"}>
              {unmeasurable ? "Not measurable" : formatCurrency(risk.potentialImpact, { compact: true })}
            </span>
          </span>
        </InfoTooltip>

        {risk.velocity > 0 && (
          <InfoTooltip content={`The underlying indicator is moving ${Math.round(risk.velocity * 100)}% per hour.`}>
            <span className="flex cursor-help items-center gap-1 text-xs text-muted-foreground">
              <TrendingUp className="size-3" />
              <span data-numeric>{Math.round(risk.velocity * 100)}%/h</span>
            </span>
          </InfoTooltip>
        )}

        <Button variant="secondary" size="xs" className="ml-auto" asChild>
          <Link href={`/signals/${risk.signalId}`}>Investigate</Link>
        </Button>
      </div>
    </div>
  );
}
