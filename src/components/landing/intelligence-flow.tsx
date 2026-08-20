"use client";

import { useEffect, useRef, useState } from "react";
import { CircleCheck, Quote } from "lucide-react";

import { ComparisonBars } from "@/components/charts/comparison-bars";
import {
  ConfidenceIndicator,
  EffortIndicator,
  ForecastTag,
  ImpactIndicator,
  SeverityBadge,
} from "@/components/common/indicators";
import { StatusDot } from "@/components/common/status-indicator";
import { ProcessMapVisual } from "@/components/landing/process-map-visual";
import { Reveal } from "@/components/landing/reveal";
import { Section, SectionIntro } from "@/components/landing/section";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * The visual centerpiece: one real incident walked end to end.
 *
 * Every figure on this screen is the workspace's own — a 23% authorisation
 * latency rise against a flat volume band, ledger lock wait up 5.1×, a modelled
 * 517ms → 392ms with ±41ms of stated uncertainty, and the recommendation that
 * follows at 0.91 confidence. The section advances on its own so a visitor who
 * scrolls past still sees the chain move, and stops the moment they take
 * control of it, because an animation that fights the reader is worse than none.
 */

const STAGES = [
  { id: "events", index: "01", label: "Operational events" },
  { id: "map", index: "02", label: "Process map" },
  { id: "signal", index: "03", label: "Risk signal" },
  { id: "evidence", index: "04", label: "Evidence" },
  { id: "simulation", index: "05", label: "Simulation" },
  { id: "recommendation", index: "06", label: "Recommendation" },
] as const;

export function IntelligenceFlow() {
  const ref = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const [pinned, setPinned] = useState(false);

  useEffect(() => {
    if (pinned) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    const node = ref.current;
    if (!node) return;

    let timer: ReturnType<typeof setInterval> | undefined;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && timer === undefined) {
          timer = setInterval(() => setIndex((i) => (i + 1) % STAGES.length), 3600);
        } else if (!entry.isIntersecting) {
          clearInterval(timer);
          timer = undefined;
        }
      },
      { threshold: 0.25 },
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
      clearInterval(timer);
    };
  }, [pinned]);

  const active = STAGES[index].id;

  return (
    <Section tone="sunken">
      <SectionIntro
        eyebrow="The product, end to end"
        title="From operational noise to a clear decision."
        lede="One incident, followed from the events that produced it to the change that resolves it."
      />

      <Reveal
        delay={100}
        className="mt-16 w-full min-w-0 overflow-hidden rounded-xl border border-border bg-surface shadow-panel lg:mt-20"
      >
        <div ref={ref} className="grid min-w-0 lg:grid-cols-[17rem_minmax(0,1fr)]">
          <div
            role="tablist"
            aria-label="Intelligence chain stages"
            className="flex min-w-0 max-w-full gap-1 overflow-x-auto border-b border-border p-2 lg:flex-col lg:overflow-visible lg:border-b-0 lg:border-r lg:p-3"
          >
            {STAGES.map((stage, i) => (
              <button
                key={stage.id}
                type="button"
                role="tab"
                aria-selected={active === stage.id}
                onClick={() => {
                  setIndex(i);
                  setPinned(true);
                }}
                className={cn(
                  "flex shrink-0 items-center gap-2.5 rounded-md px-3 py-2.5 text-left transition-colors lg:shrink",
                  active === stage.id
                    ? "bg-primary-muted/30 text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <span
                  data-numeric
                  className={cn(
                    "text-2xs font-semibold",
                    active === stage.id ? "text-primary" : "text-faint-foreground",
                  )}
                >
                  {stage.index}
                </span>
                <span className="whitespace-nowrap text-[0.8125rem] font-medium">{stage.label}</span>
              </button>
            ))}
          </div>

          <div className="min-h-[22rem] p-5 sm:p-8">
            {active === "events" && <EventsPanel />}
            {active === "map" && <MapPanel />}
            {active === "signal" && <SignalPanel />}
            {active === "evidence" && <EvidencePanel />}
            {active === "simulation" && <SimulationPanel />}
            {active === "recommendation" && <RecommendationPanel />}
          </div>
        </div>
      </Reveal>
    </Section>
  );
}

function PanelHeading({ eyebrow, title }: { eyebrow: string; title: string }) {
  return (
    <div className="mb-5">
      <p className="eyebrow text-primary">{eyebrow}</p>
      <h3 className="mt-1.5 text-base font-semibold tracking-[-0.01em] sm:text-lg">{title}</h3>
    </div>
  );
}

/* ----------------------------------------------------------------- panels -- */

/** Real event types from the workspace's event stream. */
const EVENTS = [
  { text: "invoice.rendered", source: "Internal API", age: "2s ago", status: "normal" as const },
  { text: "ledger.write", source: "PostgreSQL", age: "2s ago", status: "warning" as const },
  { text: "payment.authorized", source: "Stripe", age: "4s ago", status: "normal" as const },
  { text: "invoice.queued", source: "Kafka", age: "11s ago", status: "normal" as const },
  { text: "order.created", source: "Internal API", age: "18s ago", status: "normal" as const },
];

function EventsPanel() {
  return (
    <div>
      <PanelHeading eyebrow="Step 01" title="Every connected system streams what it observes." />
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
        {EVENTS.map((event) => (
          <li key={event.text} className="flex items-center gap-3 px-3.5 py-3">
            <StatusDot status={event.status} size="sm" />
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
              {event.text}
            </code>
            <Badge variant="outline">{event.source}</Badge>
            <span className="shrink-0 text-2xs text-faint-foreground">{event.age}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-2xs text-faint-foreground">
        Roughly 1,240 payment authorisations a minute, alongside every other stream.
      </p>
    </div>
  );
}

function MapPanel() {
  return (
    <div>
      <PanelHeading eyebrow="Step 02" title="Events resolve into how work actually flows." />
      {/* detectAt above the phase we pass, so the map shows the healthy state:
          at this point in the story nothing has been flagged yet. */}
      <ProcessMapVisual phase={1} detectAt={99} compact />
      <p className="mt-3 text-2xs text-faint-foreground">
        Three processes write to the same ledger relation. Two more sit downstream of them.
      </p>
    </div>
  );
}

function SignalPanel() {
  return (
    <div>
      <PanelHeading eyebrow="Step 03" title="A deviation from the expected envelope is flagged." />
      <div className="rounded-lg border border-critical-border bg-critical-bg/30 p-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <SeverityBadge severity="high" />
          <Badge variant="outline">Latency</Badge>
          <span className="text-2xs text-muted-foreground">Payment Processing · 42 min</span>
        </div>
        <p className="mt-3 text-sm font-medium leading-snug">
          Sustained latency increase in Payment Processing
        </p>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          Authorisation latency has risen steadily for 42 minutes while transaction volume stayed
          flat. Three dependent processes are already showing knock-on delay.
        </p>
        <div className="mt-4">
          <ConfidenceIndicator confidence={0.94} variant="bar" />
        </div>
      </div>
    </div>
  );
}

/** The signal's real evidence, verbatim from the workspace. */
const EVIDENCE = [
  {
    statement: "Mean authorisation latency increased 23% against the 7-day baseline for this hour.",
    measurement: "420ms → 517ms (baseline 419ms ±18ms)",
    source: "Internal API · payment.authorize",
  },
  {
    statement: "Request volume remained inside its normal band throughout the window.",
    measurement: "1,240/min (7-day band 1,180–1,310/min)",
    source: "Internal API · payment.authorize",
  },
  {
    statement: "PostgreSQL ledger response time rose in the same window.",
    measurement: "48ms → 164ms p95, lock wait time up 5.1×",
    source: "PostgreSQL · ledger",
  },
];

function EvidencePanel() {
  return (
    <div>
      <PanelHeading
        eyebrow="Step 04"
        title="The signal is traced back to what was actually measured."
      />
      <ol className="divide-y divide-border overflow-hidden rounded-lg border border-border">
        {EVIDENCE.map((item, i) => (
          <li key={item.statement} className="flex gap-3 px-4 py-3">
            <span
              data-numeric
              className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-surface-inset text-2xs font-semibold text-muted-foreground"
            >
              {i + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs leading-relaxed">{item.statement}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <code className="rounded border border-border bg-surface-inset px-1.5 py-px font-mono text-2xs text-foreground">
                  {item.measurement}
                </code>
                <span className="text-2xs text-faint-foreground">{item.source}</span>
              </div>
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-2xs text-faint-foreground">
        Leading hypothesis: write contention on the shared ledger relation — 0.87 likelihood.
      </p>
    </div>
  );
}

function SimulationPanel() {
  return (
    <div>
      <PanelHeading
        eyebrow="Step 05"
        title="A candidate change is tested against the model before it ships."
      />
      <div className="rounded-lg border border-border p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="gap-1 border-ok-border bg-ok-bg text-ok">
            <CircleCheck className="size-2.5" />
            Favourable
          </Badge>
          <ForecastTag />
          <span className="text-2xs text-muted-foreground">Low modelled risk</span>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          Moving invoice ledger writes off the request path removes the contention driving the lock
          wait increase. Payment and refund writes keep their existing synchronous path, so the
          revenue flow is unchanged.
        </p>
        <div className="mt-5 space-y-4">
          <div>
            <p className="eyebrow mb-2">Payment authorisation latency</p>
            <ComparisonBars
              baseline={517}
              simulated={392}
              unit="ms"
              polarity="lower-is-better"
              uncertainty={41}
            />
          </div>
          <div>
            <p className="eyebrow mb-2">Ledger lock wait</p>
            <ComparisonBars
              baseline={71}
              simulated={11}
              unit="ms"
              polarity="lower-is-better"
              uncertainty={6}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function RecommendationPanel() {
  return (
    <div>
      <PanelHeading eyebrow="Step 06" title="A recommendation arrives with its evidence attached." />
      <div className="rounded-lg border border-border p-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="info">Proposed</Badge>
          <ImpactIndicator impact="high" />
          <span className="ml-auto text-2xs text-faint-foreground">Invoice Generation</span>
        </div>
        <h4 className="mt-3 text-sm font-semibold tracking-[-0.01em] sm:text-base">
          Move invoice ledger writes to an asynchronous queue
        </h4>
        <div className="mt-3 flex gap-2 rounded-md border border-border bg-surface-inset px-3 py-2.5">
          <Quote className="mt-0.5 size-3 shrink-0 text-faint-foreground" />
          <p className="text-2xs leading-relaxed text-muted-foreground">
            Ledger lock wait time rose 5.1× in the same window, and the onset follows the start of
            the invoicing batch cycle by roughly six minutes. Three processes write to this
            relation, and the two that degraded are exactly the two that share it.
          </p>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3">
          <ConfidenceIndicator confidence={0.91} variant="compact" />
          <EffortIndicator effort="medium" />
          <span className="text-2xs text-muted-foreground">
            Projected improvement <span data-numeric>24–38%</span>
          </span>
        </div>
      </div>
    </div>
  );
}
