import { healthToStatus, STATUS_STYLE } from "@/lib/constants";
import { cn } from "@/lib/utils";
import type { HealthStatus } from "@/types/common";

const SIZE = {
  sm: { box: 32, stroke: 3, text: "text-[0.625rem]" },
  default: { box: 44, stroke: 3.5, text: "text-xs" },
  lg: { box: 96, stroke: 6, text: "text-2xl" },
} as const;

/**
 * Radial health score.
 *
 * An unknown score renders as an explicit dashed ring with an em dash rather
 * than a zero — "we cannot measure this" and "this scored zero" are completely
 * different statements and the UI must not conflate them.
 */
export function HealthScore({
  score,
  status,
  size = "default",
  className,
  showLabel = false,
  hideValue = false,
}: {
  /** Null means unmeasurable, and renders as the dashed ring. */
  score: number | null;
  status?: HealthStatus;
  size?: keyof typeof SIZE;
  className?: string;
  showLabel?: boolean;
  /** Suppress the number inside the ring when it is already shown alongside. */
  hideValue?: boolean;
}) {
  const resolved = status ?? (score === null ? "unknown" : healthToStatus(score));
  // A null score is unmeasurable however the caller labelled the status: there
  // is no number to draw, so there is no ring to fill.
  const unknown = resolved === "unknown" || score === null;
  const { box, stroke, text } = SIZE[size];
  const radius = (box - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const progress = unknown || score === null ? 0 : Math.max(0, Math.min(100, score)) / 100;

  return (
    <div className={cn("inline-flex items-center gap-2.5", className)}>
      <div className="relative shrink-0" style={{ width: box, height: box }}>
        <svg width={box} height={box} viewBox={`0 0 ${box} ${box}`} className="-rotate-90" aria-hidden>
          <circle
            cx={box / 2}
            cy={box / 2}
            r={radius}
            fill="none"
            stroke="var(--border)"
            strokeWidth={stroke}
            strokeDasharray={unknown ? "3 4" : undefined}
          />
          {!unknown && (
            <circle
              cx={box / 2}
              cy={box / 2}
              r={radius}
              fill="none"
              stroke={STATUS_STYLE[resolved].chart}
              strokeWidth={stroke}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - progress)}
              className="transition-[stroke-dashoffset] duration-700 ease-out"
            />
          )}
        </svg>
        {!hideValue && (
          <span
            data-numeric
            className={cn(
              "absolute inset-0 flex items-center justify-center font-semibold tabular-nums",
              text,
              unknown ? "text-faint-foreground" : STATUS_STYLE[resolved].text,
            )}
          >
            {unknown || score === null ? "—" : Math.round(score)}
          </span>
        )}
      </div>
      {showLabel && (
        <div className="min-w-0">
          <div className="eyebrow">Health</div>
          <div className={cn("text-xs font-medium", unknown ? "text-faint-foreground" : STATUS_STYLE[resolved].text)}>
            {unknown || score === null ? "Not measurable" : `${Math.round(score)} / 100`}
          </div>
        </div>
      )}
    </div>
  );
}

/** Compact horizontal variant for table cells, where a ring is too heavy. */
export function HealthBar({
  score,
  status,
}: {
  score: number | null;
  status?: HealthStatus;
}) {
  const resolved = status ?? (score === null ? "unknown" : healthToStatus(score));
  if (resolved === "unknown" || score === null) {
    return (
      <div className="flex items-center gap-2">
        <div className="h-1 w-14 rounded-full border border-dashed border-border-strong" />
        <span className="text-xs text-faint-foreground">—</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <div className="h-1 w-14 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", STATUS_STYLE[resolved].dot)}
          style={{ width: `${Math.max(2, Math.min(100, score))}%` }}
        />
      </div>
      <span data-numeric className={cn("text-xs font-medium", STATUS_STYLE[resolved].text)}>
        {Math.round(score)}
      </span>
    </div>
  );
}
