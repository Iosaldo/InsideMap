"use client";

import Link from "next/link";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatNumber, formatPercent } from "@/lib/format";
import type { QuotaUsage } from "@/lib/api/organization.api";
import { planById, type PlanId } from "@/lib/plans";

export function PlanBadge({ plan }: { plan: string }) {
  const entry = planById(plan);
  return (
    <span className="inline-flex items-center rounded-md border border-border px-1.5 py-0.5 text-2xs font-medium uppercase tracking-wide">
      {entry.name}
    </span>
  );
}

export function SubscriptionStatusBadge({
  status,
  writeAccess,
}: {
  status: string;
  writeAccess: boolean;
}) {
  const label = status.replaceAll("_", " ");
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md border px-1.5 py-0.5 text-2xs capitalize",
        writeAccess ? "border-border text-foreground" : "border-critical-border text-critical",
      )}
    >
      {label}
    </span>
  );
}

export function UsageBar({ label, quota }: { label: string; quota: QuotaUsage }) {
  if (quota.limit === null) {
    return (
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <span className="eyebrow">{label}</span>
          <span data-numeric className="text-2xs text-muted-foreground">
            {formatNumber(quota.used)} / unlimited
          </span>
        </div>
      </div>
    );
  }

  const ratio = quota.limit === 0 ? 0 : Math.min(1, quota.used / quota.limit);
  const tone = ratio >= 1 ? "bg-critical" : ratio >= 0.9 ? "bg-critical/80" : ratio >= 0.8 ? "bg-chart-2" : "bg-chart-1";
  const pct = formatPercent(ratio * 100, { decimals: 1 });

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="eyebrow">{label}</span>
        <span data-numeric className="text-2xs text-muted-foreground">
          {formatNumber(quota.used)} / {formatNumber(quota.limit)} · {pct}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="meter" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div className={cn("h-full rounded-full", tone)} style={{ width: `${ratio * 100}%` }} />
      </div>
    </div>
  );
}

export function LimitReachedBanner({ resource, plan }: { resource: string; plan: string }) {
  return (
    <div className="rounded-md border border-critical-border bg-critical-bg px-3 py-2 text-sm text-critical" role="status">
      {resource} limit reached on {planById(plan).name}. Existing data is kept. Upgrade to create more.
    </div>
  );
}

export function UpgradePrompt({
  feature,
  requiredPlan,
}: {
  feature: string;
  requiredPlan: PlanId;
}) {
  const entry = planById(requiredPlan);
  const href = requiredPlan === "enterprise" ? "/pricing" : "/settings/billing";
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
      <p className="text-sm text-muted-foreground">
        {feature} is available on {entry.name}
        {requiredPlan === "growth" ? "+" : requiredPlan === "starter" ? "+" : ""}.
      </p>
      <Button size="sm" variant="outline" asChild>
        <Link href={href}>{requiredPlan === "enterprise" ? "Talk to Sales" : "Upgrade"}</Link>
      </Button>
    </div>
  );
}

export function EntitlementGate({
  allowed,
  feature,
  requiredPlan,
  children,
}: {
  allowed: boolean;
  feature: string;
  requiredPlan: PlanId;
  children: React.ReactNode;
}) {
  if (allowed) return <>{children}</>;
  return <UpgradePrompt feature={feature} requiredPlan={requiredPlan} />;
}
