"use client";

import { UNKNOWN_DISPLAY, formatNumber, formatPercent } from "@/lib/format";
import type { AiImpactSnapshot, StepBreakdown } from "@/types/ai-change";

const STEP_LABEL: Record<StepBreakdown["step"], string> = {
  commit: "Commit",
  pr: "PR",
  review: "Review",
  merge: "Merge",
  deploy: "Deploy",
};

export function AiImpactPanel({ snapshot }: { snapshot: AiImpactSnapshot | undefined }) {
  if (!snapshot) {
    return (
      <div className="border-t border-border px-3 py-4 text-xs text-muted-foreground">
        Impact metrics load with the selected process.
      </div>
    );
  }

  return (
    <div className="border-t border-border">
      <div className="flex items-center gap-1.5 px-3 py-2">
        <span className="eyebrow">AI impact</span>
        <span className="ml-auto text-2xs text-faint-foreground">
          n={formatNumber(snapshot.coverage.total)}
        </span>
      </div>

      <dl className="grid grid-cols-2 gap-px bg-border px-3 pb-3">
        <Stat
          label="Classified"
          value={pctOrUnknown(snapshot.coverage.classifiedPct)}
          hint={`${snapshot.coverage.classified} of ${snapshot.coverage.total}`}
        />
        <Stat
          label="Unknown"
          value={formatNumber(snapshot.coverage.unknown)}
          hint="kept separate, never zeroed"
        />
      </dl>

      <table className="w-full text-2xs">
        <thead>
          <tr className="border-y border-border bg-surface-sunken text-faint-foreground">
            <th className="px-3 py-1 text-left font-medium">Step</th>
            <th className="px-1 py-1 text-right font-medium">AI</th>
            <th className="px-1 py-1 text-right font-medium">Human</th>
            <th className="px-3 py-1 text-right font-medium">Unk.</th>
          </tr>
        </thead>
        <tbody>
          {snapshot.steps.map((step) => (
            <tr key={step.step} className="border-b border-border/60">
              <td className="px-3 py-1">{STEP_LABEL[step.step]}</td>
              <td data-numeric className="px-1 py-1 text-right tabular-nums">
                {pctOrUnknown(step.aiPct)}
              </td>
              <td data-numeric className="px-1 py-1 text-right tabular-nums">
                {pctOrUnknown(step.humanPct)}
              </td>
              <td data-numeric className="px-3 py-1 text-right tabular-nums text-faint-foreground">
                {formatNumber(step.counts.unknown)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="px-3 py-3 text-2xs text-muted-foreground">
        {snapshot.rework.comparisonHidden ? (
          <p>
            AI vs human rework is hidden until each side has at least {snapshot.rework.minSample}{" "}
            merges. Unknown stays listed on its own.
          </p>
        ) : (
          <p>
            Rework (reverts + follow-up fixes): AI{" "}
            {pctOrUnknown(snapshot.rework.ai_agent?.rate ?? null)} · human{" "}
            {pctOrUnknown(snapshot.rework.human?.rate ?? null)}. Correlation is not causation.
          </p>
        )}
        <p className="mt-1">
          Unknown rework n={formatNumber(snapshot.rework.unknown.merged)}, rate{" "}
          {pctOrUnknown(snapshot.rework.unknown.rate)}.
        </p>
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="bg-surface px-0 py-2">
      <dt className="text-2xs uppercase tracking-wider text-faint-foreground">{label}</dt>
      <dd data-numeric className="text-sm font-semibold tabular-nums">
        {value}
      </dd>
      <p className="text-2xs text-faint-foreground">{hint}</p>
    </div>
  );
}

/** Percentages are stored as 0–1. Null means no classified sample — not 0%. */
function pctOrUnknown(fraction: number | null): string {
  if (fraction === null) return UNKNOWN_DISPLAY;
  return formatPercent(fraction * 100, { decimals: 0 });
}
