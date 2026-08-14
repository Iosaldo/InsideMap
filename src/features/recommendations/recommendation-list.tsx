"use client";

import { useMemo, useState } from "react";
import { Gauge, Layers, Workflow } from "lucide-react";

import { FacetFilter, FilterBar, SearchField } from "@/components/common/filter-bar";
import { CardSkeleton, EmptyState, ErrorState } from "@/components/common/states";
import { RecommendationCard, STATUS_BADGE } from "@/features/recommendations/recommendation-card";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useProcessOptions, useRecommendations } from "@/hooks/use-insight-queries";
import { formatCurrency } from "@/lib/format";
import { sum } from "@/lib/utils";
import type {
  EffortLevel,
  ImpactLevel,
  RecommendationStatus,
} from "@/types/recommendation";

const STATUS_OPTIONS = (
  ["proposed", "under-review", "approved", "rejected", "implemented"] as RecommendationStatus[]
).map((value) => ({ value, label: STATUS_BADGE[value].label }));

const IMPACT_OPTIONS: Array<{ value: ImpactLevel; label: string; tone: "critical" | "warn" | "unknown" }> = [
  { value: "high", label: "High", tone: "critical" },
  { value: "medium", label: "Medium", tone: "warn" },
  { value: "low", label: "Low", tone: "unknown" },
];

const EFFORT_OPTIONS: Array<{ value: EffortLevel; label: string }> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

export function RecommendationList() {
  const [search, setSearch] = useState("");
  const [statuses, setStatuses] = useState<RecommendationStatus[]>(["proposed", "under-review"]);
  const [impacts, setImpacts] = useState<ImpactLevel[]>([]);
  const [efforts, setEfforts] = useState<EffortLevel[]>([]);
  const [processIds, setProcessIds] = useState<string[]>([]);

  const { data: processOptions } = useProcessOptions();
  const { data, isLoading, error, refetch } = useRecommendations({
    search,
    statuses,
    impacts,
    efforts,
    processIds,
  });

  const totals = useMemo(() => {
    if (!data) return { savings: 0, high: 0 };
    return {
      savings: sum(data.map((rec) => rec.estimatedSavings.amount)),
      high: data.filter((rec) => rec.impact === "high").length,
    };
  }, [data]);

  const isDefaultStatus = statuses.length === 2 && statuses.includes("proposed") && statuses.includes("under-review");
  const hasFilters =
    search !== "" ||
    !isDefaultStatus ||
    impacts.length > 0 ||
    efforts.length > 0 ||
    processIds.length > 0;

  const reset = () => {
    setSearch("");
    setStatuses(["proposed", "under-review"]);
    setImpacts([]);
    setEfforts([]);
    setProcessIds([]);
  };

  return (
    <div className="space-y-3">
      {data && data.length > 0 && (
        <Card className="flex flex-wrap items-center gap-x-8 gap-y-3 p-4">
          <Summary label="Open recommendations" value={String(data.length)} />
          <Summary label="High impact" value={String(totals.high)} tone="warn" />
          <Summary
            label="Combined estimated saving"
            value={formatCurrency({ amount: totals.savings, currency: "EUR" }, { compact: true })}
            hint="Sum of modelled savings. These are projections and should not be treated as booked."
          />
        </Card>
      )}

      <FilterBar hasFilters={hasFilters} onReset={reset} resultCount={data?.length}>
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Search recommendations…"
          className="w-full sm:w-64"
        />
        <FacetFilter
          label="Status"
          icon={Gauge}
          options={STATUS_OPTIONS}
          selected={statuses}
          onChange={setStatuses}
        />
        <FacetFilter
          label="Impact"
          icon={Layers}
          options={IMPACT_OPTIONS}
          selected={impacts}
          onChange={setImpacts}
        />
        <FacetFilter
          label="Effort"
          icon={Layers}
          options={EFFORT_OPTIONS}
          selected={efforts}
          onChange={setEfforts}
        />
        <FacetFilter
          label="Process"
          icon={Workflow}
          options={(processOptions ?? []).map((option) => ({ value: option.id, label: option.name }))}
          selected={processIds}
          onChange={setProcessIds}
        />
      </FilterBar>

      {isLoading && (
        <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <CardSkeleton key={i} height={150} />
          ))}
        </div>
      )}

      {error && <ErrorState error={error} onRetry={() => refetch()} />}

      {data?.length === 0 && (
        <EmptyState
          title="No recommendations match these filters"
          description="Approved and rejected recommendations are hidden by default. Widen the status filter to see decided items."
          action={
            <Button size="sm" variant="secondary" onClick={reset}>
              Reset filters
            </Button>
          }
        />
      )}

      {data && data.length > 0 && (
        <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
          {data.map((recommendation) => (
            <RecommendationCard key={recommendation.id} recommendation={recommendation} />
          ))}
        </div>
      )}
    </div>
  );
}

function Summary({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: string;
  tone?: "warn";
  hint?: string;
}) {
  return (
    <div className="min-w-0">
      <p className="eyebrow">{label}</p>
      <p
        data-numeric
        className={`mt-0.5 text-lg font-semibold tracking-[-0.02em] ${tone === "warn" ? "text-warn" : ""}`}
      >
        {value}
      </p>
      {hint && <p className="mt-0.5 max-w-xs text-2xs text-faint-foreground">{hint}</p>}
    </div>
  );
}
