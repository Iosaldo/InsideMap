"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  FlaskConical,
  ListChecks,
  MessageSquare,
  ShieldQuestion,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { ComparisonBars } from "@/components/charts/metric-chart";
import {
  ConfidenceIndicator,
  EffortIndicator,
  ForecastTag,
  ImpactIndicator,
  SeverityBadge,
  UncertaintyValue,
} from "@/components/common/indicators";
import { DefinitionRow, PageHeader, SectionHeader } from "@/components/common/page-header";
import { CardSkeleton, ErrorState } from "@/components/common/states";
import { STATUS_BADGE } from "@/features/recommendations/recommendation-card";
import { SignalRow } from "@/features/signals/signal-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/overlays";
import { Skeleton } from "@/components/ui/primitives";
import { Textarea } from "@/components/ui/input";
import { useAppState } from "@/hooks/use-app-state";
import {
  useCurrentUser,
  useRecommendation,
  useRecommendationEvidence,
  useRecordDecision,
} from "@/hooks/use-insight-queries";
import { formatCurrency, formatDateTime, formatMetric, formatRange } from "@/lib/format";
import { hasPermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import type { DecisionRecord } from "@/types/recommendation";

export function RecommendationDetail({ recommendationId }: { recommendationId: string }) {
  const { now } = useAppState();
  const { data: recommendation, isLoading, error, refetch } = useRecommendation(recommendationId);
  const { data: evidenceSignals } = useRecommendationEvidence(recommendationId);

  if (isLoading) return <RecommendationDetailSkeleton />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!recommendation) return null;

  const status = STATUS_BADGE[recommendation.status];
  const decided = recommendation.status === "approved" || recommendation.status === "rejected";

  return (
    <div className="space-y-4 pb-20">
      <PageHeader
        title={recommendation.title}
        meta={
          <>
            <Badge variant={status.variant}>{status.label}</Badge>
            <ImpactIndicator impact={recommendation.impact} />
            <Badge variant="outline">{recommendation.category}</Badge>
            {recommendation.processId ? (
              <Link
                href={`/processes/${recommendation.processId}`}
                className="text-2xs text-muted-foreground hover:text-primary hover:underline"
              >
                {recommendation.processName}
              </Link>
            ) : (
              <span className="text-2xs text-faint-foreground">{recommendation.processName}</span>
            )}
            <span className="text-2xs text-faint-foreground">
              Generated {formatDateTime(recommendation.createdAt)} UTC
            </span>
          </>
        }
        actions={
          recommendation.linkedSimulationId ? (
            <Button variant="secondary" size="sm" asChild>
              <Link href={`/simulations/${recommendation.linkedSimulationId}`}>
                <FlaskConical />
                Open simulation
              </Link>
            </Button>
          ) : (
            <Button variant="secondary" size="sm" asChild>
              <Link
                href={
                  recommendation.processId
                    ? `/simulations?process=${recommendation.processId}`
                    : "/simulations"
                }
              >
                <FlaskConical />
                Run a simulation
              </Link>
            </Button>
          )
        }
      />

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle>Problem</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 p-4">
              <p className="text-xs leading-relaxed">{recommendation.problem}</p>
              <div className="rounded-md border border-border bg-surface-inset px-3 py-2.5">
                <p className="eyebrow mb-1">Reasoning</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {recommendation.reasoning}
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Evidence</CardTitle>
              <span className="text-2xs text-faint-foreground">
                Measurements this recommendation rests on
              </span>
            </CardHeader>
            <CardContent className="space-y-3 p-4">
              <ol className="space-y-1.5">
                {recommendation.evidenceStatements.map((statement, index) => (
                  <li key={statement} className="flex gap-2.5">
                    <span
                      data-numeric
                      className="mt-px flex size-4 shrink-0 items-center justify-center rounded-full border border-border bg-surface-inset text-[0.5625rem] font-semibold text-muted-foreground"
                    >
                      {index + 1}
                    </span>
                    <p className="text-xs leading-relaxed">{statement}</p>
                  </li>
                ))}
              </ol>

              {evidenceSignals && evidenceSignals.length > 0 && (
                <div className="overflow-hidden rounded-md border border-border">
                  <p className="eyebrow border-b border-border bg-surface-sunken px-3 py-1.5">
                    Supporting signals
                  </p>
                  <div className="divide-y divide-border">
                    {evidenceSignals.map((signal) => (
                      <SignalRow key={signal.id} signal={signal} />
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Proposed solution</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4 p-4">
              <p className="text-xs leading-relaxed">{recommendation.proposedSolution}</p>

              <div>
                <div className="mb-2 flex items-center gap-1.5">
                  <ListChecks className="size-3.5 text-muted-foreground" />
                  <p className="eyebrow">Implementation</p>
                </div>
                <ol className="relative space-y-0">
                  {recommendation.implementationSteps.map((step, index) => {
                    const last = index === recommendation.implementationSteps.length - 1;
                    return (
                      <li key={step.order} className="relative flex gap-3 pb-3 last:pb-0">
                        {!last && (
                          <span aria-hidden className="absolute bottom-0 left-[0.6875rem] top-6 w-px bg-border" />
                        )}
                        <span
                          data-numeric
                          className="relative z-10 flex size-5.5 size-[1.375rem] shrink-0 items-center justify-center rounded-full border border-border bg-surface text-2xs font-semibold"
                        >
                          {step.order}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-medium">{step.title}</p>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            {step.detail}
                          </p>
                          <p className="mt-1 flex items-center gap-2 text-2xs text-faint-foreground">
                            <span>{step.owner}</span>
                            <span aria-hidden>·</span>
                            <span>{step.estimate}</span>
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Expected impact</CardTitle>
              <ForecastTag />
            </CardHeader>
            <CardContent className="space-y-4 p-4">
              <p className="text-2xs leading-relaxed text-muted-foreground">
                Projected values come from a model of the current topology. Each carries an uncertainty
                band; a projection without one would be a guess dressed up as a measurement.
              </p>

              <div className="space-y-4">
                {recommendation.projectedMetrics.map((metric) => {
                  const better =
                    metric.polarity === "higher-is-better"
                      ? metric.projected > metric.current
                      : metric.projected < metric.current;
                  const change =
                    metric.current === 0 ? 0 : ((metric.projected - metric.current) / metric.current) * 100;

                  return (
                    <div key={metric.key}>
                      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
                        <span className="text-xs font-medium">{metric.label}</span>
                        <span className="flex items-center gap-2">
                          <UncertaintyValue
                            value={metric.projected}
                            uncertainty={metric.uncertainty}
                            format={(value) => formatMetric(value, metric.unit)}
                            className="text-forecast"
                          />
                          <span
                            data-numeric
                            className={cn("text-2xs font-medium", better ? "text-ok" : "text-critical")}
                          >
                            {change > 0 ? "+" : ""}
                            {change.toFixed(1)}%
                          </span>
                        </span>
                      </div>
                      <ComparisonBars
                        baseline={metric.current}
                        simulated={metric.projected}
                        unit={metric.unit}
                        polarity={metric.polarity}
                        uncertainty={metric.uncertainty}
                      />
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <AlertTriangle className="size-3.5 text-warn" />
                <CardTitle>Risks and side effects</CardTitle>
              </div>
            </CardHeader>
            <ul className="divide-y divide-border">
              {recommendation.risks.map((risk) => (
                <li key={risk.id} className="px-4 py-3">
                  <div className="flex items-start gap-2">
                    <SeverityBadge severity={risk.likelihood} uppercase={false} className="mt-px shrink-0" />
                    <p className="min-w-0 flex-1 text-xs leading-relaxed">{risk.statement}</p>
                  </div>
                  <p className="mt-1.5 flex items-start gap-1.5 pl-1 text-2xs leading-relaxed text-muted-foreground">
                    <ShieldQuestion className="mt-px size-3 shrink-0 text-faint-foreground" />
                    <span>
                      <span className="font-medium text-foreground">Mitigation: </span>
                      {risk.mitigation}
                    </span>
                  </p>
                </li>
              ))}
            </ul>
          </Card>

          {recommendation.decisions.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Decision history</CardTitle>
              </CardHeader>
              <ul className="divide-y divide-border">
                {recommendation.decisions.map((decision) => (
                  <DecisionEntry key={`${decision.at}-${decision.by}`} decision={decision} now={now} />
                ))}
              </ul>
            </Card>
          )}
        </div>

        <aside className="space-y-3 xl:sticky xl:top-4 xl:self-start">
          <Card>
            <CardHeader>
              <CardTitle>Assessment</CardTitle>
            </CardHeader>
            <CardContent className="p-4">
              <ConfidenceIndicator confidence={recommendation.confidence} variant="bar" />
              <dl className="mt-3 divide-y divide-border">
                <DefinitionRow label="Impact">
                  <span className="capitalize">{recommendation.impact}</span>
                </DefinitionRow>
                <DefinitionRow label="Effort">
                  <EffortIndicator effort={recommendation.effort} />
                </DefinitionRow>
                <DefinitionRow label="Risk">
                  <SeverityBadge severity={recommendation.risk} uppercase={false} />
                </DefinitionRow>
                <DefinitionRow label="Improvement">
                  <span className="text-forecast">
                    {recommendation.improvementRange[1] > 0
                      ? formatRange(recommendation.improvementRange)
                      : "Not quantified"}
                  </span>
                </DefinitionRow>
                <DefinitionRow label="Estimated saving">
                  {recommendation.estimatedSavings.amount > 0
                    ? formatCurrency(recommendation.estimatedSavings)
                    : "—"}
                </DefinitionRow>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Decision</CardTitle>
              {decided && <Badge variant={status.variant}>{status.label}</Badge>}
            </CardHeader>
            <CardContent className="space-y-2 p-4">
              <p className="text-2xs leading-relaxed text-muted-foreground">
                Decisions are recorded in the audit log against your account and cannot be edited after the
                fact.
              </p>
              <DecisionActions recommendationId={recommendation.id} disabled={decided} />
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- decision -- */

const ACTION_LABEL: Record<DecisionRecord["action"], string> = {
  approved: "Approved",
  rejected: "Rejected",
  "review-requested": "Requested review",
  commented: "Commented",
};

function DecisionEntry({ decision, now }: { decision: DecisionRecord; now: number }) {
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          variant={
            decision.action === "approved" ? "ok" : decision.action === "rejected" ? "critical" : "outline"
          }
        >
          {ACTION_LABEL[decision.action]}
        </Badge>
        <span className="font-mono text-2xs text-muted-foreground">{decision.by}</span>
        <span className="ml-auto text-2xs text-faint-foreground">
          {formatDateTime(decision.at)} UTC
        </span>
      </div>
      {decision.note && (
        <p className="mt-1.5 flex gap-1.5 text-xs leading-relaxed text-muted-foreground">
          <MessageSquare className="mt-px size-3 shrink-0 text-faint-foreground" />
          {decision.note}
        </p>
      )}
      <span className="sr-only">{now}</span>
    </li>
  );
}

function DecisionActions({
  recommendationId,
  disabled,
}: {
  recommendationId: string;
  disabled: boolean;
}) {
  const { data: user } = useCurrentUser();
  const recordDecision = useRecordDecision();
  const [pendingAction, setPendingAction] = useState<DecisionRecord["action"] | null>(null);
  const [note, setNote] = useState("");
  const canDecide = hasPermission(user, "recommendations.approve");

  const submit = () => {
    if (!pendingAction) return;
    recordDecision.mutate(
      // No `actor`: the API takes the acting identity from the session and
      // ignores anything sent here, because a decision filed under a name the
      // client chose is an audit trail that can be forged.
      { id: recommendationId, action: pendingAction, note: note.trim() || undefined },
      {
        onSuccess: () => {
          toast.success(`Recommendation ${ACTION_LABEL[pendingAction!].toLowerCase()}`, {
            description: "The decision has been written to the audit log.",
          });
          setPendingAction(null);
          setNote("");
        },
        onError: (error: unknown) => {
          // The API's own reason, where it gave one. A 409 here means somebody
          // else decided first, and "try again" would be exactly the wrong
          // advice — the person needs to reload and see what happened.
          const conflict = error instanceof ApiError && error.isConflict;

          toast.error(
            conflict ? "Somebody else decided this first" : "Could not record the decision",
            {
              description:
                error instanceof ApiError
                  ? (error.detail ?? error.message)
                  : "Nothing was changed.",
            },
          );
        },
      },
    );
  };

  return (
    <>
      {canDecide ? (
        <div className="grid grid-cols-2 gap-2">
          <Button
            size="sm"
            disabled={disabled || recordDecision.isPending}
            onClick={() => setPendingAction("approved")}
          >
            <Check />
            Approve
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled || recordDecision.isPending}
            onClick={() => setPendingAction("rejected")}
          >
            <X />
            Reject
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="col-span-2"
            disabled={disabled || recordDecision.isPending}
            onClick={() => setPendingAction("review-requested")}
          >
            Request review
          </Button>
        </div>
      ) : (
        <p className="rounded-md border border-border bg-surface px-3 py-2 text-xs text-muted-foreground">
          Your role can view this recommendation but cannot record decisions.
        </p>
      )}

      <Dialog open={pendingAction !== null} onOpenChange={(open) => !open && setPendingAction(null)}>
        <DialogContent className="max-w-md">
          <div className="space-y-3 p-5">
            <DialogTitle>
              {pendingAction === "approved"
                ? "Approve this recommendation?"
                : pendingAction === "rejected"
                  ? "Reject this recommendation?"
                  : "Request a review"}
            </DialogTitle>
            <DialogDescription>
              {pendingAction === "approved"
                ? "Approving records your decision and hands the change to the owning team. It does not apply anything to production."
                : pendingAction === "rejected"
                  ? "Rejecting closes this recommendation. It can be regenerated if the underlying evidence changes."
                  : "Flag this for a second opinion before a binding decision is made."}
            </DialogDescription>

            <div className="space-y-1.5">
              <label htmlFor="decision-note" className="eyebrow block">
                Note {pendingAction === "rejected" ? "(recommended)" : "(optional)"}
              </label>
              <Textarea
                id="decision-note"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Why you are making this call — future readers of the audit log will thank you."
                rows={3}
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <DialogClose asChild>
                <Button variant="ghost" size="sm">
                  Cancel
                </Button>
              </DialogClose>
              <Button
                size="sm"
                variant={pendingAction === "rejected" ? "danger" : "default"}
                onClick={submit}
                disabled={recordDecision.isPending}
              >
                {recordDecision.isPending ? "Recording…" : "Confirm"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function RecommendationDetailSkeleton() {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-6 w-2/3 max-w-xl" />
        <Skeleton className="h-4 w-72" />
      </div>
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-3">
          <CardSkeleton height={120} />
          <CardSkeleton height={180} />
          <CardSkeleton height={220} />
        </div>
        <div className="space-y-3">
          <CardSkeleton height={200} />
          <CardSkeleton height={120} />
        </div>
      </div>
    </div>
  );
}
