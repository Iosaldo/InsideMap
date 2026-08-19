"use client";

import Link from "next/link";
import { ArrowRight, Repeat2 } from "lucide-react";

import { ConfidenceIndicator, SeverityBadge } from "@/components/common/indicators";
import { StatusRail } from "@/components/common/status-indicator";
import { Badge } from "@/components/ui/badge";
import { InfoTooltip } from "@/components/ui/overlays";
import { useLiveClock } from "@/hooks/use-live-clock";
import { SEVERITY_TO_STATUS, SIGNAL_CATEGORY_LABEL } from "@/lib/constants";
import { formatCurrency, formatMinutes, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Signal, SignalState } from "@/types/signal";

const STATE_BADGE: Record<SignalState, { label: string; variant: "default" | "ok" | "outline" }> = {
  active: { label: "Active", variant: "default" },
  acknowledged: { label: "Acknowledged", variant: "outline" },
  resolved: { label: "Resolved", variant: "ok" },
  muted: { label: "Muted", variant: "outline" },
};

/**
 * A signal row leads with severity and the process, then the claim, then the
 * single most load-bearing measurement. The measurement is shown verbatim
 * rather than paraphrased — that is what lets an operator judge the signal
 * instead of just trusting it.
 */
export function SignalRow({
  signal,
  onSelect,
  selected,
  className,
}: {
  signal: Signal;
  onSelect?: (signal: Signal) => void;
  selected?: boolean;
  className?: string;
}) {
  // Signals come from the API, so they are timed against the wall clock rather
  // than the fixed clock the mock dataset is generated around.
  const now = useLiveClock();
  const status = SEVERITY_TO_STATUS[signal.severity];
  const state = STATE_BADGE[signal.state];
  const topEvidence = signal.evidence[0];
  const muted = signal.state === "resolved" || signal.state === "muted";

  const content = (
    <>
      <StatusRail status={muted ? "unknown" : status} />

      <div className="flex flex-wrap items-center gap-1.5">
        <SeverityBadge severity={signal.severity} />
        <Badge variant="outline">{SIGNAL_CATEGORY_LABEL[signal.category]}</Badge>
        {signal.state !== "active" && <Badge variant={state.variant}>{state.label}</Badge>}
        {/*
          Plain text, not a link: the whole row is already a link (or a button),
          and nesting an anchor inside either is invalid HTML. The process is one
          click away from the signal it belongs to.
        */}
        <span className="text-2xs text-muted-foreground">{signal.processName}</span>

        {signal.recurrence > 1 && (
          <InfoTooltip content={`This pattern has fired ${signal.recurrence} times in the last 30 days.`}>
            <span className="flex cursor-help items-center gap-0.5 text-2xs text-faint-foreground">
              <Repeat2 className="size-3" />
              {signal.recurrence}×
            </span>
          </InfoTooltip>
        )}

        <span suppressHydrationWarning className="ml-auto shrink-0 text-2xs text-faint-foreground">
          {formatRelative(signal.detectedAt, now)} · {formatSignalDuration(signal.durationMinutes)}
        </span>
      </div>

      <p className={cn("mt-1.5 text-[0.8125rem] font-medium leading-snug", muted && "text-muted-foreground")}>
        {signal.title}
      </p>
      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{signal.summary}</p>

      {topEvidence && (
        <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-2xs">
          <span className="eyebrow">Evidence</span>
          <span className="text-muted-foreground">{topEvidence.statement}</span>
          <span data-numeric className="font-mono text-faint-foreground">
            {topEvidence.measurement}
          </span>
        </p>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <ConfidenceIndicator confidence={signal.confidence} variant="compact" />

        <span className="flex items-center gap-1 text-xs">
          <span className="text-faint-foreground">Potential impact</span>
          <span
            data-numeric
            className={cn(
              "font-medium",
              signal.potentialImpact.amount === 0 ? "text-faint-foreground" : "text-critical",
            )}
          >
            {signal.potentialImpact.amount === 0
              ? "Not measurable"
              : formatCurrency(signal.potentialImpact, { compact: true })}
          </span>
        </span>

        <span className="font-mono text-2xs text-faint-foreground">{signal.detector}</span>

        <span className="ml-auto flex items-center gap-1 text-2xs font-medium text-primary">
          Why was this detected?
          <ArrowRight className="size-3" />
        </span>
      </div>
    </>
  );

  const shell = cn(
    "relative block w-full px-4 py-3 text-left transition-colors",
    selected ? "bg-primary-muted/30" : "hover:bg-accent/40",
    muted && "opacity-75",
    className,
  );

  if (onSelect) {
    return (
      <button type="button" onClick={() => onSelect(signal)} className={shell} aria-current={selected}>
        {content}
      </button>
    );
  }

  return (
    <Link href={`/signals/${signal.id}`} className={shell}>
      {content}
    </Link>
  );
}

/**
 * How long a condition has been present.
 *
 * A signal detected moments ago has a duration of zero minutes, and passing that
 * through the duration formatter renders "0µs" — a precision nobody measured and
 * a unit that makes no sense for something measured in minutes.
 */
export function formatSignalDuration(minutes: number): string {
  if (minutes < 1) return "just detected";
  return `ongoing ${formatMinutes(minutes)}`;
}
