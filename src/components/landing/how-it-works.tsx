import { Cable, FlaskConical, Microscope, Radar, Waypoints, type LucideIcon } from "lucide-react";

import { ComparisonBars } from "@/components/charts/comparison-bars";
import { ConfidenceIndicator, ForecastTag, SeverityBadge } from "@/components/common/indicators";
import { StatusDot } from "@/components/common/status-indicator";
import { Reveal } from "@/components/landing/reveal";
import { Section, SectionIntro } from "@/components/landing/section";
import { Badge } from "@/components/ui/badge";

/**
 * The five steps, as large rows rather than five narrow cards.
 *
 * Each row carries a real fragment of the console beside its description — the
 * connector list, the process graph, the signal card, an evidence line, the
 * projected-vs-current bars. Reading down the spine is meant to feel like
 * watching one incident travel through the platform, which is exactly what the
 * numbers describe: the payment-latency signal the workspace actually models.
 */

interface Step {
  index: string;
  icon: LucideIcon;
  title: string;
  description: string;
  visual: React.ReactNode;
}

export function HowItWorks() {
  const steps: Step[] = [
    {
      index: "01",
      icon: Cable,
      title: "Connect",
      description:
        "Connect the systems already running the organisation. InsideMap reads the operational events they emit — it does not replace them or ask them to change.",
      visual: <ConnectVisual />,
    },
    {
      index: "02",
      icon: Waypoints,
      title: "Map",
      description:
        "InsideMap reconstructs how work actually flows across systems, teams and processes, including the dependencies that only show up when something goes wrong.",
      visual: <MapVisual />,
    },
    {
      index: "03",
      icon: Radar,
      title: "Detect",
      description:
        "Detect emerging operational risk before it becomes a visible incident — a process drifting outside its expected envelope, not a threshold that has already been breached.",
      visual: <DetectVisual />,
    },
    {
      index: "04",
      icon: Microscope,
      title: "Explain",
      description:
        "Trace the signal back to evidence and show what is driving the risk, with the measurement behind every statement and the hypotheses ranked by likelihood.",
      visual: <ExplainVisual />,
    },
    {
      index: "05",
      icon: FlaskConical,
      title: "Simulate & Act",
      description:
        "Test possible changes before applying them, and receive recommendations backed by the evidence and the modelled outcome — with the uncertainty stated, not hidden.",
      visual: <SimulateVisual />,
    },
  ];

  return (
    <Section id="how-it-works">
      <SectionIntro
        eyebrow="How InsideMap works"
        title="One continuous chain of intelligence"
        lede="Five steps, running continuously — not five separate tools bolted together."
      />

      <ol className="mt-16 overflow-hidden rounded-xl border border-border bg-surface lg:mt-20">
        {steps.map((step, i) => (
          <Reveal key={step.title} as="li" delay={i * 60}>
            <div className="grid gap-6 border-b border-border p-6 last:border-b-0 sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] lg:items-center lg:gap-12">
              <div className="flex gap-5">
                <div className="flex flex-col items-center gap-3">
                  <span
                    data-numeric
                    className="text-sm font-semibold tracking-[-0.01em] text-primary"
                  >
                    {step.index}
                  </span>
                  {i < steps.length - 1 && (
                    <span aria-hidden className="w-px flex-1 bg-border" />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <h3 className="flex items-center gap-2.5 text-xl font-semibold tracking-[-0.015em] text-foreground sm:text-2xl">
                    <step.icon className="size-5 shrink-0 text-primary" />
                    {step.title}
                  </h3>
                  <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground lg:text-base lg:leading-7">
                    {step.description}
                  </p>
                </div>
              </div>

              <div className="lg:justify-self-end lg:w-full">{step.visual}</div>
            </div>
          </Reveal>
        ))}
      </ol>
    </Section>
  );
}

/* ---------------------------------------------------------------- visuals -- */

function VisualShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-surface-inset p-3.5">{children}</div>
  );
}

const CONNECTORS = [
  { name: "Stripe", monogram: "ST" },
  { name: "PostgreSQL", monogram: "PG" },
  { name: "GitHub", monogram: "GH" },
  { name: "Slack", monogram: "SL" },
];

function ConnectVisual() {
  return (
    <VisualShell>
      <ul className="space-y-1.5">
        {CONNECTORS.map((connector) => (
          <li
            key={connector.name}
            className="flex items-center gap-2 rounded-md border border-border bg-surface px-2 py-1.5"
          >
            <span className="flex size-5 shrink-0 items-center justify-center rounded border border-border bg-surface-inset font-mono text-[0.5rem] font-bold text-muted-foreground">
              {connector.monogram}
            </span>
            <span className="flex-1 truncate text-2xs font-medium">{connector.name}</span>
            <StatusDot status="normal" size="sm" />
          </li>
        ))}
      </ul>
    </VisualShell>
  );
}

function MapVisual() {
  return (
    <VisualShell>
      <div className="bg-grid rounded-md border border-border p-2">
        <svg viewBox="0 0 200 92" className="h-24 w-full" aria-hidden>
          <g stroke="var(--border-strong)" strokeWidth="1">
            <line x1="26" y1="18" x2="100" y2="46" />
            <line x1="26" y1="46" x2="100" y2="46" />
            <line x1="26" y1="74" x2="100" y2="46" />
            <line x1="100" y1="46" x2="174" y2="24" />
            <line x1="100" y1="46" x2="174" y2="68" />
          </g>
          {[
            [26, 18],
            [26, 46],
            [26, 74],
            [174, 24],
            [174, 68],
          ].map(([cx, cy], i) => (
            <circle key={i} cx={cx} cy={cy} r="4" className="fill-primary/60" />
          ))}
          <circle cx="100" cy="46" r="6" className="fill-primary" />
          <text x="100" y="66" textAnchor="middle" className="fill-faint-foreground" style={{ fontSize: "7px" }}>
            shared dependency
          </text>
        </svg>
      </div>
    </VisualShell>
  );
}

function DetectVisual() {
  return (
    <VisualShell>
      <div className="rounded-md border border-critical-border bg-critical-bg/30 p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusDot status="critical" pulse size="sm" />
          <SeverityBadge severity="high" />
          <Badge variant="outline">Latency</Badge>
        </div>
        <p className="mt-2 text-2xs font-medium leading-snug">
          Sustained latency increase in Payment Processing
        </p>
        <div className="mt-2">
          <ConfidenceIndicator confidence={0.94} variant="bar" />
        </div>
      </div>
    </VisualShell>
  );
}

function ExplainVisual() {
  return (
    <VisualShell>
      <ol className="space-y-2">
        {[
          { n: 1, text: "Authorisation latency up 23% vs baseline", value: "420ms → 517ms" },
          { n: 2, text: "Ledger response time rose in the same window", value: "48ms → 164ms p95" },
        ].map((item) => (
          <li key={item.n} className="flex gap-2">
            <span
              data-numeric
              className="mt-px flex size-4 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-[0.5rem] font-semibold text-muted-foreground"
            >
              {item.n}
            </span>
            <div className="min-w-0">
              <p className="text-2xs leading-snug">{item.text}</p>
              <code className="mt-1 inline-block rounded border border-border bg-surface px-1.5 py-px font-mono text-[0.625rem] text-faint-foreground">
                {item.value}
              </code>
            </div>
          </li>
        ))}
      </ol>
    </VisualShell>
  );
}

function SimulateVisual() {
  return (
    <VisualShell>
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="eyebrow">Authorisation latency</span>
        <ForecastTag />
      </div>
      <ComparisonBars
        baseline={517}
        simulated={392}
        unit="ms"
        polarity="lower-is-better"
        uncertainty={41}
      />
      <div className="mt-3 border-t border-border pt-2.5">
        <ConfidenceIndicator confidence={0.91} variant="compact" />
      </div>
    </VisualShell>
  );
}
