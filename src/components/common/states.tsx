"use client";

import Link from "next/link";
import {
  AlertTriangle,
  CloudOff,
  Hourglass,
  Lock,
  PlugZap,
  RefreshCw,
  RotateCcw,
  SearchX,
  SignalLow,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/primitives";
import { ApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";

/**
 * Every surface in the product has to answer "why is there nothing here?".
 * These are the seven answers, and they are deliberately distinct: an empty
 * result, a failed request and a permission wall are different problems with
 * different next actions, and collapsing them into one grey box is how
 * operations tools lose their users' trust.
 */

interface StateShellProps {
  icon: LucideIcon;
  title: string;
  description: string;
  tone?: "neutral" | "warn" | "critical";
  children?: React.ReactNode;
  className?: string;
  compact?: boolean;
}

function StateShell({
  icon: Icon,
  title,
  description,
  tone = "neutral",
  children,
  className,
  compact,
}: StateShellProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-grid text-center",
        compact ? "px-5 py-8" : "px-6 py-14",
        className,
      )}
    >
      <div
        className={cn(
          "flex size-9 items-center justify-center rounded-lg border",
          tone === "neutral" && "border-border bg-surface text-muted-foreground",
          tone === "warn" && "border-warn-border bg-warn-bg text-warn",
          tone === "critical" && "border-critical-border bg-critical-bg text-critical",
        )}
      >
        <Icon className="size-4" />
      </div>
      <div className="max-w-md space-y-1">
        <p className="text-[0.8125rem] font-medium">{title}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {children && <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5">{children}</div>}
    </div>
  );
}

export function EmptyState({
  title = "Nothing to show",
  description,
  action,
  className,
  compact,
  icon = SearchX,
}: {
  title?: string;
  description: string;
  action?: React.ReactNode;
  className?: string;
  compact?: boolean;
  icon?: LucideIcon;
}) {
  return (
    <StateShell icon={icon} title={title} description={description} className={className} compact={compact}>
      {action}
    </StateShell>
  );
}

/** Empty because everything is fine — a genuinely good outcome, styled as one. */
export function AllClearState({
  title = "No active signals",
  description,
  className,
  compact,
}: {
  title?: string;
  description: string;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-2.5 rounded-lg border border-ok-border bg-ok-bg/40 text-center",
        compact ? "px-5 py-7" : "px-6 py-12",
        className,
      )}
    >
      <div className="flex size-8 items-center justify-center rounded-lg border border-ok-border bg-ok-bg text-ok">
        <SignalLow className="size-4" />
      </div>
      <p className="text-[0.8125rem] font-medium">{title}</p>
      <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">{description}</p>
    </div>
  );
}

export function ErrorState({
  error,
  onRetry,
  className,
  compact,
}: {
  error: unknown;
  onRetry?: () => void;
  className?: string;
  compact?: boolean;
}) {
  if (error instanceof ApiError && error.isPermissionDenied) {
    return <PermissionDeniedState detail={error.detail} className={className} compact={compact} />;
  }

  if (error instanceof ApiError && error.isNotFound) {
    return (
      <StateShell
        icon={SearchX}
        title="This resource was not found"
        description={error.detail ?? error.message}
        className={className}
        compact={compact}
      >
        <Button size="sm" variant="ghost" asChild>
          <Link href="/dashboard">Back to overview</Link>
        </Button>
      </StateShell>
    );
  }

  /**
   * A conflict means somebody else moved this while it was on screen.
   *
   * Retrying the same request would just lose again, so the action offered is
   * to reload — which is the only thing that can actually resolve it.
   */
  if (error instanceof ApiError && error.isConflict) {
    return (
      <StateShell
        icon={RotateCcw}
        tone="warn"
        title="This changed while you were looking at it"
        description={
          error.detail ??
          "Someone else updated it. Reload to see the current state before trying again."
        }
        className={className}
        compact={compact}
      >
        {onRetry && (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            <RefreshCw />
            Reload
          </Button>
        )}
      </StateShell>
    );
  }

  /**
   * Rate limited. Offering a Retry button here invites the person to keep
   * hitting the same wall, so the guidance is to wait and the button is not
   * shown.
   */
  if (error instanceof ApiError && error.isRateLimited) {
    return (
      <StateShell
        icon={Hourglass}
        tone="warn"
        title="Too many requests"
        description={error.detail ?? "Wait a moment before trying this again."}
        className={className}
        compact={compact}
      />
    );
  }

  /**
   * A dependency is unavailable — 503. Nothing the person did is wrong and
   * nothing they can change will fix it, so the message says what is missing
   * rather than asking them to try harder.
   */
  if (error instanceof ApiError && error.isDependencyUnavailable) {
    const database = error.code === "database_unavailable";
    return (
      <StateShell
        icon={PlugZap}
        tone="warn"
        title={database ? "This data is temporarily unavailable" : "This capability is unavailable"}
        description={
          error.detail ??
          (database
            ? "The database could not accept the request. Retry shortly."
            : "A service this screen depends on is not configured or not responding.")
        }
        className={className}
        compact={compact}
      >
        {onRetry && (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            <RefreshCw />
            Try again
          </Button>
        )}
      </StateShell>
    );
  }

  const message =
    error instanceof ApiError
      ? (error.detail ?? error.message)
      : error instanceof Error
        ? error.message
        : "An unexpected error occurred while loading this view.";

  return (
    <StateShell
      icon={AlertTriangle}
      tone="critical"
      title="Could not load this data"
      description={message}
      className={className}
      compact={compact}
    >
      {onRetry && (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          <RefreshCw />
          Retry
        </Button>
      )}
      <Button size="sm" variant="ghost" asChild>
        <Link href="/dashboard">Back to overview</Link>
      </Button>

      {/*
        The request id, where the API gave one. Without it "it failed" is
        unactionable for the person reporting it and for whoever reads the logs;
        with it, both are talking about the same request.
      */}
      {error instanceof ApiError && error.requestId && (
        <p className="mt-2 w-full text-2xs text-faint-foreground">
          Reference <span data-numeric className="font-mono">{error.requestId}</span>
        </p>
      )}
    </StateShell>
  );
}

export function PermissionDeniedState({
  detail,
  className,
  compact,
}: {
  detail?: string;
  className?: string;
  compact?: boolean;
}) {
  return (
    <StateShell
      icon={Lock}
      tone="warn"
      title="You do not have access to this"
      description={
        detail ??
        "Your role does not include permission to view this resource. An owner or admin can grant it from Settings › Roles."
      }
      className={className}
      compact={compact}
    >
      <Button size="sm" variant="secondary" asChild>
        <Link href="/settings">Review roles</Link>
      </Button>
    </StateShell>
  );
}

export function OfflineBanner() {
  return (
    <div
      role="status"
      className="flex items-center gap-2 border-b border-warn-border bg-warn-bg px-4 py-1.5 text-xs text-warn"
    >
      <CloudOff className="size-3.5 shrink-0" />
      <span className="font-medium">You are offline.</span>
      <span className="text-warn/80">
        Showing the last data received. Live signals and event ingestion are paused until the connection returns.
      </span>
    </div>
  );
}

/**
 * Shown when a result set is known to be incomplete. Under-reporting silently is
 * worse than showing a smaller number with a caveat, so partiality is always
 * surfaced next to the data it affects.
 */
export function PartialDataNotice({
  reason,
  missingSources,
  coverage,
  className,
}: {
  reason: string;
  missingSources: string[];
  coverage: number;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-warn-border bg-warn-bg px-2.5 py-1.5 text-2xs text-warn",
        className,
      )}
    >
      <AlertTriangle className="size-3 shrink-0" />
      <span className="font-medium">Partial data · {Math.round(coverage * 100)}% coverage.</span>
      <span className="text-warn/85">{reason}</span>
      {missingSources.length > 0 && (
        <span className="font-mono text-warn/70">not reporting: {missingSources.join(", ")}</span>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- skeletons -- */

export function CardSkeleton({ height = 200, className }: { height?: number; className?: string }) {
  return (
    <Card className={cn("overflow-hidden", className)}>
      <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
        <Skeleton className="h-3 w-32" />
        <Skeleton className="h-3 w-16" />
      </div>
      <div className="p-4">
        <Skeleton className="w-full" style={{ height }} />
      </div>
    </Card>
  );
}

export function KpiSkeleton() {
  return (
    <Card className="p-3.5">
      <Skeleton className="h-2.5 w-24" />
      <Skeleton className="mt-3 h-6 w-20" />
      <div className="mt-3 flex items-end justify-between gap-3">
        <Skeleton className="h-3 w-14" />
        <Skeleton className="h-5 w-16" />
      </div>
    </Card>
  );
}

export function RowSkeleton({ rows = 6, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("divide-y divide-border", className)}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-2.5">
          <Skeleton className="size-2 rounded-full" />
          <Skeleton className="h-3 flex-1" style={{ maxWidth: `${60 - (i % 4) * 8}%` }} />
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-3 w-12" />
        </div>
      ))}
    </div>
  );
}

export function TableSkeleton({ rows = 8, columns = 6 }: { rows?: number; columns?: number }) {
  return (
    <div className="w-full">
      <div className="flex gap-3 border-b border-border px-3 py-2">
        {Array.from({ length: columns }, (_, i) => (
          <Skeleton key={i} className="h-2.5 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex gap-3 border-b border-border/70 px-3 py-2.5">
          {Array.from({ length: columns }, (_, c) => (
            <Skeleton key={c} className="h-3 flex-1" style={{ opacity: 1 - r * 0.07 }} />
          ))}
        </div>
      ))}
    </div>
  );
}
