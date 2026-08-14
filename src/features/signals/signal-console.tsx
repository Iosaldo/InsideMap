"use client";

import { useMemo, useState } from "react";
import { AlertOctagon, Gauge, Radar, Workflow } from "lucide-react";

import { FacetFilter, FilterBar, SearchField } from "@/components/common/filter-bar";
import { AllClearState, ErrorState, RowSkeleton } from "@/components/common/states";
import { SignalRow } from "@/features/signals/signal-row";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useProcessOptions, useSignals } from "@/hooks/use-insight-queries";
import {
  SEVERITY_LABEL,
  SIGNAL_CATEGORY_LABEL,
  SIGNAL_CATEGORY_ORDER,
} from "@/lib/constants";
import { cn } from "@/lib/utils";
import type { Severity } from "@/types/common";
import type { SignalCategory, SignalState } from "@/types/signal";

const SEVERITY_OPTIONS = (["critical", "high", "medium", "low"] as Severity[]).map((value) => ({
  value,
  label: SEVERITY_LABEL[value],
  tone:
    value === "critical" || value === "high"
      ? ("critical" as const)
      : value === "medium"
        ? ("warn" as const)
        : ("unknown" as const),
}));

const STATE_OPTIONS = (["active", "acknowledged", "resolved", "muted"] as SignalState[]).map(
  (value) => ({ value, label: value[0].toUpperCase() + value.slice(1) }),
);

export function SignalConsole() {
  const [search, setSearch] = useState("");
  const [categories, setCategories] = useState<SignalCategory[]>([]);
  const [severities, setSeverities] = useState<Severity[]>([]);
  const [states, setStates] = useState<SignalState[]>(["active"]);
  const [processIds, setProcessIds] = useState<string[]>([]);

  const { data: processOptions } = useProcessOptions();
  const { data, isLoading, error, refetch } = useSignals({
    search,
    categories,
    severities,
    states,
    processIds,
  });

  const { data: allSignals } = useSignals({});

  // Category counts come from the unfiltered set so the rail keeps working as a
  // navigation aid rather than collapsing to whatever is currently selected.
  const categoryCounts = useMemo(() => {
    const counts = new Map<SignalCategory, number>();
    for (const signal of allSignals ?? []) {
      if (signal.state !== "active") continue;
      counts.set(signal.category, (counts.get(signal.category) ?? 0) + 1);
    }
    return counts;
  }, [allSignals]);

  const hasFilters =
    search !== "" ||
    categories.length > 0 ||
    severities.length > 0 ||
    processIds.length > 0 ||
    states.length !== 1 ||
    states[0] !== "active";

  const reset = () => {
    setSearch("");
    setCategories([]);
    setSeverities([]);
    setStates(["active"]);
    setProcessIds([]);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <CategoryRail
        counts={categoryCounts}
        selected={categories}
        onSelect={setCategories}
        total={allSignals?.filter((s) => s.state === "active").length ?? 0}
      />

      <div className="min-w-0 space-y-3">
        <FilterBar hasFilters={hasFilters} onReset={reset} resultCount={data?.length}>
          <SearchField
            value={search}
            onChange={setSearch}
            placeholder="Search signals, processes, detectors…"
            className="w-full sm:w-64"
          />
          <FacetFilter
            label="Severity"
            icon={AlertOctagon}
            options={SEVERITY_OPTIONS}
            selected={severities}
            onChange={setSeverities}
          />
          <FacetFilter
            label="State"
            icon={Gauge}
            options={STATE_OPTIONS}
            selected={states}
            onChange={setStates}
          />
          <FacetFilter
            label="Process"
            icon={Workflow}
            options={(processOptions ?? []).map((option) => ({
              value: option.id,
              label: option.name,
              tone:
                option.status === "critical"
                  ? ("critical" as const)
                  : option.status === "warning"
                    ? ("warn" as const)
                    : option.status === "unknown"
                      ? ("unknown" as const)
                      : ("ok" as const),
            }))}
            selected={processIds}
            onChange={setProcessIds}
          />
        </FilterBar>

        {isLoading && (
          <Card>
            <RowSkeleton rows={7} />
          </Card>
        )}

        {error && <ErrorState error={error} onRetry={() => refetch()} />}

        {data?.length === 0 && !hasFilters && (
          <AllClearState
            title="No active signals"
            description="Nothing has crossed a detection threshold across any monitored process. This is what a healthy operation looks like."
          />
        )}

        {data?.length === 0 && hasFilters && (
          <Card className="px-6 py-14 text-center">
            <p className="text-[0.8125rem] font-medium">No signals match these filters</p>
            <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">
              Try widening the severity or state filter — resolved and muted signals are hidden by default.
            </p>
            <Button size="sm" variant="secondary" className="mt-3" onClick={reset}>
              Clear filters
            </Button>
          </Card>
        )}

        {data && data.length > 0 && (
          <Card className="divide-y divide-border overflow-hidden">
            {data.map((signal) => (
              <SignalRow key={signal.id} signal={signal} />
            ))}
          </Card>
        )}
      </div>
    </div>
  );
}

function CategoryRail({
  counts,
  selected,
  onSelect,
  total,
}: {
  counts: Map<SignalCategory, number>;
  selected: SignalCategory[];
  onSelect: (categories: SignalCategory[]) => void;
  total: number;
}) {
  return (
    <Card className="h-fit overflow-hidden lg:sticky lg:top-4">
      <div className="flex items-center gap-1.5 border-b border-border px-3 py-2">
        <Radar className="size-3.5 text-faint-foreground" />
        <span className="eyebrow">Categories</span>
      </div>

      <ul>
        <li>
          <RailButton
            label="All active"
            count={total}
            active={selected.length === 0}
            onClick={() => onSelect([])}
          />
        </li>
        {SIGNAL_CATEGORY_ORDER.map((category) => (
          <li key={category}>
            <RailButton
              label={SIGNAL_CATEGORY_LABEL[category]}
              count={counts.get(category) ?? 0}
              active={selected.includes(category)}
              onClick={() =>
                onSelect(
                  selected.includes(category)
                    ? selected.filter((value) => value !== category)
                    : [...selected, category],
                )
              }
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function RailButton({
  label,
  count,
  active,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "flex w-full items-center gap-2 border-l-2 px-3 py-1.5 text-left text-xs transition-colors",
        active
          ? "border-primary bg-accent font-medium text-foreground"
          : "border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span
        data-numeric
        className={cn(
          "shrink-0 rounded px-1 text-2xs tabular-nums",
          count > 0 ? "bg-muted text-muted-foreground" : "text-faint-foreground",
        )}
      >
        {count}
      </span>
    </button>
  );
}
