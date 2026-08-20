"use client";

import { CircleHelp, FlaskConical, Microscope, ScanSearch } from "lucide-react";

import { Sparkline } from "@/components/charts/sparkline";
import { ConfidenceIndicator } from "@/components/common/indicators";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/overlays";
import { useLiveClock } from "@/hooks/use-live-clock";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Evidence, SignalHypothesis } from "@/types/signal";

/**
 * The evidence ledger.
 *
 * Every item is something that was *measured*, listed with its source and the
 * raw figure. Nothing inferred appears here — inference lives in the hypothesis
 * panel below, visually separated, because the difference between "we observed"
 * and "we think" is the whole product.
 */
export function EvidenceList({ evidence }: { evidence: Evidence[] }) {
  // Evidence carries the instant it was measured, and that measurement came
  // from the API — so it is read against the wall clock, not the mock dataset's.
  const now = useLiveClock();

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Microscope className="size-3.5 text-muted-foreground" />
          <CardTitle>Observed evidence</CardTitle>
        </div>
        <span className="text-2xs text-faint-foreground">
          {evidence.length} measurement{evidence.length === 1 ? "" : "s"}
        </span>
      </CardHeader>

      <ol className="divide-y divide-border">
        {evidence.map((item, index) => (
          <li key={item.id} className="flex gap-3 px-4 py-3">
            <span
              data-numeric
              className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-surface-inset text-2xs font-semibold text-muted-foreground"
            >
              {index + 1}
            </span>

            <div className="min-w-0 flex-1">
              <p className="text-xs leading-relaxed">{item.statement}</p>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <code className="rounded border border-border bg-surface-inset px-1.5 py-px font-mono text-2xs text-foreground">
                  {item.measurement}
                </code>
                <span className="text-2xs text-faint-foreground">{item.source}</span>
                <span className="text-2xs text-faint-foreground">
                  <span suppressHydrationWarning>{formatRelative(item.observedAt, now)}</span>
                </span>
              </div>
            </div>

            {item.series && item.series.length > 1 && (
              <Sparkline data={item.series} width={72} height={26} stroke="var(--chart-1)" />
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}

/**
 * Candidate explanations, ranked.
 *
 * Deliberately never renders "the cause is X". The platform has correlational
 * evidence only, so it presents ranked hypotheses with likelihoods and — the
 * part that makes this useful rather than hedging — the specific check that
 * would confirm or kill each one.
 */
export function HypothesisPanel({
  hypotheses,
  evidence,
  confidence,
}: {
  hypotheses: SignalHypothesis[];
  evidence: Evidence[];
  confidence: number;
}) {
  const evidenceIndex = new Map(evidence.map((item, index) => [item.id, index + 1]));
  const [leading, ...alternatives] = hypotheses;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <ScanSearch className="size-3.5 text-muted-foreground" />
          <CardTitle>Possible explanations</CardTitle>
        </div>
        <InfoTooltip content="InsideMap observes correlation, not causation. These are ranked candidate explanations, each with the check that would confirm it.">
          <Badge variant="forecast" className="cursor-help gap-1">
            <CircleHelp className="size-2.5" />
            Inferred
          </Badge>
        </InfoTooltip>
      </CardHeader>

      <CardContent className="space-y-3 p-4">
        {leading && (
          <div className="rounded-md border border-forecast-border bg-forecast-bg/50 px-3 py-2.5">
            <p className="eyebrow mb-1 text-forecast">Leading explanation</p>
            <p className="text-xs leading-relaxed">{leading.statement}</p>
            <div className="mt-2">
              <ConfidenceIndicator confidence={confidence} variant="bar" />
            </div>
            <p className="mt-2 flex items-start gap-1.5 border-t border-forecast-border/60 pt-2 text-2xs leading-relaxed text-muted-foreground">
              <FlaskConical className="mt-px size-3 shrink-0 text-faint-foreground" />
              <span>
                <span className="font-medium text-foreground">To verify: </span>
                {leading.verificationStep}
              </span>
            </p>
          </div>
        )}

        {alternatives.length > 0 && <p className="eyebrow">Alternatives considered</p>}

        <ul className="space-y-2">
          {alternatives.map((hypothesis) => (
            <li key={hypothesis.id} className="rounded-md border border-border px-3 py-2.5">
              <div className="flex items-start gap-3">
                <p className="min-w-0 flex-1 text-xs leading-relaxed">{hypothesis.statement}</p>
                <span className="shrink-0 text-right">
                  <span data-numeric className="block text-xs font-semibold">
                    {Math.round(hypothesis.likelihood * 100)}%
                  </span>
                  <span className="block text-[0.5625rem] uppercase tracking-wider text-faint-foreground">
                    likelihood
                  </span>
                </span>
              </div>

              <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn(
                    "h-full rounded-full",
                    hypothesis.likelihood >= 0.7
                      ? "bg-forecast"
                      : hypothesis.likelihood >= 0.4
                        ? "bg-warn"
                        : "bg-border-strong",
                  )}
                  style={{ width: `${hypothesis.likelihood * 100}%` }}
                />
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs">
                {hypothesis.supportingEvidenceIds.length > 0 && (
                  <span className="flex items-center gap-1">
                    <span className="text-faint-foreground">Supported by</span>
                    <EvidenceRefs ids={hypothesis.supportingEvidenceIds} index={evidenceIndex} tone="ok" />
                  </span>
                )}
                {hypothesis.contradictingEvidenceIds.length > 0 && (
                  <span className="flex items-center gap-1">
                    <span className="text-faint-foreground">Contradicted by</span>
                    <EvidenceRefs
                      ids={hypothesis.contradictingEvidenceIds}
                      index={evidenceIndex}
                      tone="critical"
                    />
                  </span>
                )}
              </div>

              <p className="mt-2 flex items-start gap-1.5 rounded border border-dashed border-border px-2 py-1.5 text-2xs leading-relaxed text-muted-foreground">
                <FlaskConical className="mt-px size-3 shrink-0 text-faint-foreground" />
                <span>
                  <span className="font-medium text-foreground">To verify: </span>
                  {hypothesis.verificationStep}
                </span>
              </p>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function EvidenceRefs({
  ids,
  index,
  tone,
}: {
  ids: string[];
  index: Map<string, number>;
  tone: "ok" | "critical";
}) {
  return (
    <span className="flex gap-0.5">
      {ids.map((id) => {
        const position = index.get(id);
        if (!position) return null;
        return (
          <span
            key={id}
            data-numeric
            className={cn(
              "flex size-3.5 items-center justify-center rounded-full border text-[0.5625rem] font-semibold",
              tone === "ok" ? "border-ok-border bg-ok-bg text-ok" : "border-critical-border bg-critical-bg text-critical",
            )}
          >
            {position}
          </span>
        );
      })}
    </span>
  );
}
