"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

import { ConfidenceIndicator } from "@/components/common/indicators";
import { AllClearState, ErrorState, RowSkeleton } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { useSignals } from "@/hooks/use-insight-queries";
import { SEVERITY_TO_STATUS, SIGNAL_CATEGORY_LABEL, STATUS_STYLE } from "@/lib/constants";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Compact vertical timeline.
 *
 * Time runs down the left edge in a fixed-width monospace column so the
 * timestamps form a scannable ruler; the connecting rule makes the sequence
 * legible without any additional chrome.
 */
export function RecentSignalsPanel() {
  const { data, isLoading, error, refetch } = useSignals({ states: ["active"], limit: 8 });

  return (
    <Card className="flex h-full min-w-0 flex-col">
      <CardHeader>
        <CardTitle>Recent Signals</CardTitle>
        <Button variant="ghost" size="xs" asChild>
          <Link href="/signals">
            All
            <ArrowUpRight />
          </Link>
        </Button>
      </CardHeader>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {isLoading && <RowSkeleton rows={6} className="-mx-4 divide-y-0" />}
        {error && <ErrorState error={error} onRetry={() => refetch()} compact />}
        {data?.length === 0 && (
          <AllClearState
            compact
            title="No active signals"
            description="Nothing has crossed a detection threshold in the selected window."
          />
        )}

        {data && data.length > 0 && (
          <ol className="relative space-y-0">
            {data.map((signal, index) => {
              const status = SEVERITY_TO_STATUS[signal.severity];
              const last = index === data.length - 1;
              return (
                <li key={signal.id} className="relative flex gap-3 pb-3.5 last:pb-0">
                  {!last && (
                    <span aria-hidden className="absolute bottom-0 left-[3.25rem] top-4 w-px bg-border" />
                  )}

                  <time
                    dateTime={new Date(signal.detectedAt).toISOString()}
                    className="w-11 shrink-0 pt-px text-right font-mono text-2xs text-faint-foreground"
                  >
                    {formatTime(signal.detectedAt)}
                  </time>

                  <span
                    aria-hidden
                    className={cn(
                      "relative z-10 mt-1 size-2 shrink-0 rounded-full ring-4 ring-card",
                      STATUS_STYLE[status].dot,
                    )}
                  />

                  <Link
                    href={`/signals/${signal.id}`}
                    className="group -mt-0.5 min-w-0 flex-1 rounded p-0.5 transition-colors hover:bg-accent/50"
                  >
                    <p className="truncate text-xs font-medium group-hover:text-primary">{signal.title}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
                      <span className="truncate">{signal.processName}</span>
                      <span aria-hidden className="text-border-strong">
                        ·
                      </span>
                      <span className="shrink-0">{SIGNAL_CATEGORY_LABEL[signal.category]}</span>
                    </p>
                    <div className="mt-1">
                      <ConfidenceIndicator confidence={signal.confidence} variant="compact" />
                    </div>
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </Card>
  );
}
