"use client";

import { useRef } from "react";

import { ComparisonBars } from "@/components/charts/comparison-bars";
import {
  ConfidenceIndicator,
  EffortIndicator,
  ForecastTag,
  SeverityBadge,
} from "@/components/common/indicators";
import { StatusDot } from "@/components/common/status-indicator";
import { ProcessMapVisual } from "@/components/landing/process-map-visual";
import { useFlowPhase } from "@/components/landing/use-flow-phase";
import { cn } from "@/lib/utils";

/**
 * The hero centerpiece: the whole InsideMap chain in a single frame.
 *
 * Connected systems feed a living process map; one process drifts outside its
 * envelope; the signal is traced to what was measured; a change is modelled; a
 * recommendation follows. It runs on the product's real narrative — the same
 * processes, the same connectors and the same figures the console shows for the
 * payment-latency incident — because a hero visual that invents its numbers is
 * the fastest way to lose a technical buyer.
 *
 * Composed from the console's own primitives (severity badges, status dots,
 * confidence meters, the projected-vs-current bars), not redrawn for marketing.
 */

const STAGES = [
  "Connected systems",
  "Live process map",
  "Emerging risk",
  "Evidence",
  "Simulation",
  "Recommended action",
] as const;

/** Phase at which the risk ignites across the map. */
const DETECT_AT = 2;

/** The connectors the workspace actually models. */
const SYSTEMS = [
  { name: "Stripe", monogram: "ST", category: "Payments" },
  { name: "PostgreSQL", monogram: "PG", category: "Databases" },
  { name: "GitHub", monogram: "GH", category: "Development" },
  { name: "Jira", monogram: "JR", category: "Productivity" },
  { name: "Slack", monogram: "SL", category: "Communication" },
];

export function HeroVisual() {
  const ref = useRef<HTMLDivElement>(null);
  const phase = useFlowPhase(ref, { steps: STAGES.length, interval: 1900, holdAtEnd: 4600 });

  return (
    <div
      ref={ref}
      className="relative overflow-hidden rounded-xl border border-border bg-surface shadow-panel"
    >
      <PanelChrome phase={phase} />

      <div className="grid gap-4 p-4 sm:p-5 lg:grid-cols-[minmax(0,0.78fr)_minmax(0,1.62fr)_minmax(0,1.2fr)] lg:items-stretch">
        <SystemsColumn phase={phase} />

        <div className="flex min-w-0 flex-col">
          <ColumnLabel active={phase >= 1}>Live process map</ColumnLabel>
          <ProcessMapVisual phase={phase} detectAt={DETECT_AT} className="mt-2 flex-1" />
        </div>

        <IntelligenceColumn phase={phase} />
      </div>

      <StageRail phase={phase} />
    </div>
  );
}

/* ---------------------------------------------------------------- chrome -- */

function PanelChrome({ phase }: { phase: number }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-3 sm:px-5">
      <span className="flex items-center gap-2 text-2xs text-muted-foreground">
        <StatusDot status={phase >= DETECT_AT ? "critical" : "normal"} pulse />
        Payment Processing · live intelligence chain
      </span>
      <span className="ml-auto rounded border border-border bg-surface-inset px-1.5 py-0.5 font-mono text-[0.625rem] text-faint-foreground">
        illustrative workspace
      </span>
    </div>
  );
}

function ColumnLabel({ children, active }: { children: React.ReactNode; active: boolean }) {
  return (
    <p className={cn("eyebrow transition-colors duration-500", active && "text-primary")}>
      {children}
    </p>
  );
}

/* --------------------------------------------------------------- systems -- */

function SystemsColumn({ phase }: { phase: number }) {
  return (
    <div className="flex min-w-0 flex-col">
      <ColumnLabel active>Connected systems</ColumnLabel>
      <ul className="mt-2 flex flex-1 flex-row flex-wrap gap-1.5 lg:flex-col lg:flex-nowrap">
        {SYSTEMS.map((system, i) => (
          <li
            key={system.name}
            className="flex flex-1 items-center gap-2 rounded-md border border-border bg-surface-inset px-2 py-1.5 lg:flex-none"
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded border border-border bg-surface font-mono text-[0.5625rem] font-bold text-muted-foreground">
              {system.monogram}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[0.6875rem] font-medium leading-tight text-foreground">
                {system.name}
              </span>
              <span className="hidden truncate text-[0.625rem] leading-tight text-faint-foreground lg:block">
                {system.category}
              </span>
            </span>
            <StatusDot status="normal" size="sm" pulse={phase === 0 && i === 0} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------------------------------------------------- intelligence -- */

function IntelligenceColumn({ phase }: { phase: number }) {
  return (
    <div className="flex min-w-0 flex-col">
      <ColumnLabel active={phase >= DETECT_AT}>Signal, evidence, action</ColumnLabel>

      <div className="mt-2 flex flex-1 flex-col gap-2">
        <Step visible={phase >= 2}>
          <div className="rounded-md border border-critical-border bg-critical-bg/30 p-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <SeverityBadge severity="high" />
              <span className="text-[0.625rem] text-muted-foreground">42 min · still rising</span>
            </div>
            <p className="mt-1.5 text-[0.6875rem] font-medium leading-snug text-foreground">
              Sustained latency increase in Payment Processing
            </p>
          </div>
        </Step>

        <Step visible={phase >= 3}>
          <div className="rounded-md border border-border bg-surface-inset p-2.5">
            <p className="eyebrow text-[0.5625rem]">Evidence</p>
            <p className="mt-1 text-[0.6875rem] leading-snug text-muted-foreground">
              PostgreSQL ledger response time rose in the same window
            </p>
            <code className="mt-1.5 inline-block rounded border border-border bg-surface px-1.5 py-px font-mono text-[0.625rem] text-foreground">
              48ms → 164ms p95
            </code>
          </div>
        </Step>

        <Step visible={phase >= 4}>
          <div className="rounded-md border border-border p-2.5">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <p className="eyebrow text-[0.5625rem]">Simulation</p>
              <ForecastTag />
            </div>
            <ComparisonBars
              baseline={517}
              simulated={392}
              unit="ms"
              polarity="lower-is-better"
              uncertainty={41}
            />
          </div>
        </Step>

        <Step visible={phase >= 5}>
          <div className="rounded-md border border-primary/35 bg-primary-muted/20 p-2.5">
            <p className="eyebrow text-[0.5625rem] text-primary">Recommended action</p>
            <p className="mt-1 text-[0.6875rem] font-medium leading-snug text-foreground">
              Move invoice ledger writes to an asynchronous queue
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              <ConfidenceIndicator confidence={0.91} variant="compact" />
              <EffortIndicator effort="medium" />
            </div>
          </div>
        </Step>
      </div>
    </div>
  );
}

function Step({ visible, children }: { visible: boolean; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "transition-[opacity,transform] duration-700 ease-out",
        visible ? "translate-y-0 opacity-100" : "translate-y-1.5 opacity-0",
      )}
    >
      {children}
    </div>
  );
}

/* ------------------------------------------------------------- stage rail -- */

function StageRail({ phase }: { phase: number }) {
  return (
    <div className="flex items-stretch overflow-x-auto border-t border-border">
      {STAGES.map((stage, i) => (
        <div
          key={stage}
          className={cn(
            "flex flex-1 shrink-0 items-center gap-1.5 border-r border-border px-3 py-2.5 transition-colors duration-500 last:border-r-0",
            i <= phase && "bg-surface-inset/60",
          )}
        >
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full transition-colors duration-500",
              i < phase && "bg-primary/45",
              i === phase && "bg-primary",
              i > phase && "bg-border-strong",
            )}
          />
          <span
            className={cn(
              "whitespace-nowrap text-[0.625rem] transition-colors duration-500",
              i === phase ? "font-medium text-foreground" : "text-faint-foreground",
            )}
          >
            {stage}
          </span>
        </div>
      ))}
    </div>
  );
}
