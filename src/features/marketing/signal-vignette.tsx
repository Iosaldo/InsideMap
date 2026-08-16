import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * A signal, rendered the way the console renders one.
 *
 * The point of putting it on the landing page is that the product's whole claim
 * is legible in a single card: measurements are stated verbatim, the causes are
 * ranked hypotheses rather than assertions, each carries the check that would
 * kill it, and the one projected number is violet, dashed and banded.
 *
 * The values are fixed rather than pulled from the mock dataset — this is a
 * static page, and a figure that shifts between server and client render is a
 * hydration mismatch waiting to happen.
 */
export function SignalVignette({ className }: { className?: string }) {
  return (
    <Card className={cn("overflow-hidden shadow-panel", className)}>
      <div className="flex items-center justify-between gap-3 border-b border-border bg-surface-sunken px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Badge variant="critical">Critical</Badge>
          <span className="font-mono text-2xs text-faint-foreground">SIG-2481</span>
        </div>
        <span className="text-2xs text-faint-foreground">Active · 19 min</span>
      </div>

      <div className="px-4 py-3.5">
        <p className="text-[0.8125rem] font-semibold tracking-[-0.01em]">
          Checkout Settlement · p95 latency above baseline
        </p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Detected by the latency detector at 14:06 UTC, sustained across four
          consecutive evaluation windows.
        </p>
      </div>

      <Ledger label="Observed" hint="Measured, stated verbatim">
        <Measurement name="p95 latency" value="2.41 s" delta="+118% vs baseline" tone="bad" />
        <Measurement name="Error rate" value="3.2%" delta="+0.9 pp" tone="bad" />
        <Measurement name="Throughput" value="1,204 / h" delta="flat" tone="neutral" />
      </Ledger>

      <Ledger label="Detected" hint="Ranked hypotheses — not causes">
        {/* Grouped so each hypothesis reads as one block rather than four loose rows. */}
        <div className="space-y-3">
          <Hypothesis
            name="Payment provider degradation"
            likelihood={0.62}
            check="Compare provider status timeline against window"
          />
          <Hypothesis
            name="Connection pool saturation"
            likelihood={0.24}
            check="Read pool wait time on the settlement worker"
          />
        </div>
      </Ledger>

      <div className="border-t border-dashed border-forecast-border bg-forecast-bg/40 px-4 py-3">
        <p className="eyebrow text-forecast/80">Projected</p>
        <div className="mt-1.5 flex items-baseline justify-between gap-3">
          <span className="text-xs text-muted-foreground">SLA breach expected in</span>
          <span className="numeric text-sm font-semibold text-forecast">42 min ± 11</span>
        </div>
        <p className="mt-1.5 text-2xs leading-relaxed text-faint-foreground">
          Model output. Assumes current arrival rate holds and no capacity change
          is applied.
        </p>
      </div>
    </Card>
  );
}

function Ledger({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div className="border-t border-border px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <p className="eyebrow">{label}</p>
        <p className="text-2xs text-faint-foreground">{hint}</p>
      </div>
      <div className="mt-2 space-y-1.5">{children}</div>
    </div>
  );
}

/** Deltas are coloured by whether the movement is *good*, never by its sign. */
function Measurement({
  name,
  value,
  delta,
  tone,
}: {
  name: string;
  value: string;
  delta: string;
  tone: "bad" | "neutral";
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <span className="text-muted-foreground">{name}</span>
      <span className="flex items-baseline gap-2">
        <span className="numeric font-medium">{value}</span>
        <span
          className={cn(
            "numeric text-2xs",
            tone === "bad" ? "text-critical" : "text-faint-foreground",
          )}
        >
          {delta}
        </span>
      </span>
    </div>
  );
}

function Hypothesis({
  name,
  likelihood,
  check,
}: {
  name: string;
  likelihood: number;
  check: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span>{name}</span>
        <span className="numeric text-2xs text-muted-foreground">
          {likelihood.toFixed(2)}
        </span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-border">
        <div
          className="h-full rounded-full bg-primary/70"
          style={{ width: `${likelihood * 100}%` }}
        />
      </div>
      <p className="text-2xs text-faint-foreground">→ {check}</p>
    </div>
  );
}
