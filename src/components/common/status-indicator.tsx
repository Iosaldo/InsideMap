import { STATUS_LABEL, STATUS_STYLE } from "@/lib/constants";
import { cn } from "@/lib/utils";
import type { HealthStatus } from "@/types/common";

import { Badge } from "@/components/ui/badge";

const VARIANT_BY_STATUS = {
  normal: "ok",
  warning: "warn",
  critical: "critical",
  unknown: "unknown",
} as const;

/**
 * A status dot with an accessible label.
 *
 * `pulse` is reserved for genuinely live critical states — an animation that
 * runs on everything stops meaning anything.
 */
export function StatusDot({
  status,
  pulse,
  className,
  size = "default",
}: {
  status: HealthStatus;
  pulse?: boolean;
  className?: string;
  size?: "sm" | "default";
}) {
  const dimension = size === "sm" ? "size-1.5" : "size-2";
  return (
    <span className={cn("relative inline-flex shrink-0", dimension, className)}>
      {pulse && status !== "normal" && status !== "unknown" && (
        <span
          className={cn(
            "absolute inset-0 rounded-full opacity-60 motion-safe:animate-pulse-ring",
            STATUS_STYLE[status].dot,
          )}
        />
      )}
      <span className={cn("relative rounded-full", dimension, STATUS_STYLE[status].dot)} />
      <span className="sr-only">{STATUS_LABEL[status]}</span>
    </span>
  );
}

export function StatusBadge({
  status,
  label,
  className,
  showDot = true,
}: {
  status: HealthStatus;
  label?: string;
  className?: string;
  showDot?: boolean;
}) {
  return (
    <Badge variant={VARIANT_BY_STATUS[status]} className={className}>
      {showDot && <StatusDot status={status} size="sm" />}
      {label ?? STATUS_LABEL[status]}
    </Badge>
  );
}

/** Full-height coloured rule used to mark the status of a list row or card. */
export function StatusRail({ status, className }: { status: HealthStatus; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("absolute inset-y-0 left-0 w-0.5 rounded-r", STATUS_STYLE[status].dot, className)}
    />
  );
}
