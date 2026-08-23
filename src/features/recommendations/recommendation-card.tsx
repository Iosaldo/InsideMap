"use client";

import Link from "next/link";
import { FlaskConical, Quote } from "lucide-react";

import {
  ConfidenceIndicator,
  EffortIndicator,
  ImpactIndicator,
  SeverityBadge,
} from "@/components/common/indicators";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/overlays";
import { useAppState } from "@/hooks/use-app-state";
import { formatCurrency, formatRange, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Recommendation, RecommendationStatus } from "@/types/recommendation";

export const STATUS_BADGE: Record<
  RecommendationStatus,
  { label: string; variant: "default" | "info" | "ok" | "critical" | "primary" }
> = {
  proposed: { label: "Proposed", variant: "info" },
  "under-review": { label: "Under review", variant: "default" },
  approved: { label: "Approved", variant: "ok" },
  rejected: { label: "Rejected", variant: "critical" },
  implemented: { label: "Implemented", variant: "primary" },
};

/**
 * A recommendation is an argument, so the card is laid out like one: claim,
 * evidence, projected effect, cost of being wrong. The decision buttons are
 * deliberately not on the card — approving something this consequential should
 * require opening it and reading the evidence first.
 */
export function RecommendationCard({
  recommendation,
  compact,
  className,
}: {
  recommendation: Recommendation;
  compact?: boolean;
  className?: string;
}) {
  const { now } = useAppState();
  const status = STATUS_BADGE[recommendation.status];
  const [low, high] = recommendation.improvementRange;
  const measurable = high > 0;

  return (
    <Card className={cn("flex flex-col transition-colors hover:border-border-strong", className)}>
      <div className={cn("flex-1", compact ? "p-3.5" : "p-4")}>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={status.variant}>{status.label}</Badge>
          <ImpactIndicator impact={recommendation.impact} />
          {/* The process can have been deleted since the recommendation was
              raised. Linking anyway would produce `/processes/null`, so the
              name is shown as plain text instead of a broken link. */}
          {recommendation.processId ? (
            <Link
              href={`/processes/${recommendation.processId}`}
              className="text-2xs text-muted-foreground hover:text-primary hover:underline"
            >
              {recommendation.processName}
            </Link>
          ) : (
            <span className="text-2xs text-faint-foreground">{recommendation.processName}</span>
          )}
          <span className="ml-auto shrink-0 text-2xs text-faint-foreground">
            {formatRelative(recommendation.createdAt, now)}
          </span>
        </div>

        <h3 className={cn("mt-2 font-semibold leading-snug tracking-[-0.01em]", compact ? "text-xs" : "text-[0.8125rem]")}>
          <Link href={`/recommendations/${recommendation.id}`} className="hover:text-primary hover:underline">
            {recommendation.title}
          </Link>
        </h3>

        {!compact && (
          <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
            {recommendation.problem}
          </p>
        )}

        {/* The single strongest piece of evidence, quoted verbatim. */}
        <div className="mt-2.5 flex gap-1.5 rounded-md border border-border bg-surface-inset px-2.5 py-2">
          <Quote className="mt-px size-3 shrink-0 text-faint-foreground" aria-hidden />
          <p className="line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
            {recommendation.evidenceStatements[0] ?? recommendation.reasoning}
          </p>
        </div>

        <dl className="mt-3 grid grid-cols-3 gap-3">
          <div>
            <dt className="eyebrow">Improvement</dt>
            <dd className="mt-0.5">
              {measurable ? (
                <InfoTooltip content="Modelled improvement range. The spread reflects model uncertainty, not a best/worst case.">
                  <span data-numeric className="cursor-help text-xs font-semibold text-forecast">
                    {formatRange([low, high])}
                  </span>
                </InfoTooltip>
              ) : (
                <span className="text-xs text-faint-foreground">Not quantified</span>
              )}
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Est. saving</dt>
            <dd data-numeric className="mt-0.5 text-xs font-semibold">
              {recommendation.estimatedSavings.amount > 0
                ? formatCurrency(recommendation.estimatedSavings, { compact: true })
                : "—"}
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Risk</dt>
            <dd className="mt-0.5">
              <SeverityBadge severity={recommendation.risk} uppercase={false} />
            </dd>
          </div>
        </dl>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border px-4 py-2.5">
        <ConfidenceIndicator confidence={recommendation.confidence} variant="compact" />
        <EffortIndicator effort={recommendation.effort} />

        <div className="ml-auto flex items-center gap-1.5">
          {recommendation.linkedSimulationId && (
            <Button variant="ghost" size="xs" asChild>
              <Link href={`/simulations/${recommendation.linkedSimulationId}`}>
                <FlaskConical />
                Simulation
              </Link>
            </Button>
          )}
          <Button variant="secondary" size="xs" asChild>
            <Link href={`/recommendations/${recommendation.id}`}>Review</Link>
          </Button>
        </div>
      </div>
    </Card>
  );
}
