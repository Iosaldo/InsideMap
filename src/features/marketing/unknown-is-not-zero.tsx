import { Section } from "@/features/marketing/section";

/**
 * The single most load-bearing rule in the interface, given a section of its
 * own because it is the one operators check for before they trust a dashboard.
 */
export function UnknownIsNotZero() {
  return (
    <Section
      eyebrow="A rule worth a section"
      title={
        <>
          <code className="font-mono text-[0.9em]">unknown</code> is not{" "}
          <code className="font-mono text-[0.9em]">zero</code>
        </>
      }
      lead="A process whose collector stopped reporting has no errors, no latency and no throughput. Rendering that as a healthy green zero is not a rounding decision — it is telling an operator that a blind spot is fine."
    >
      <div className="grid gap-3 md:grid-cols-2">
        <Panel
          verdict="What a silent collector usually looks like"
          tone="wrong"
          caption="Nothing was measured, so nothing looks wrong. The operator moves on."
        >
          <Ring
            className="stroke-ok"
            dashed={false}
            value="0"
            valueClassName="fill-ok"
          />
          <div>
            <p className="text-xs font-medium text-ok">Healthy</p>
            <p className="numeric mt-0.5 text-2xs text-muted-foreground">
              0 errors · 0 ms · 0 events
            </p>
          </div>
        </Panel>

        <Panel
          verdict="What InsightOS shows instead"
          tone="right"
          caption="Unmeasurable is its own state, with its own colour, its own ring and its own next action."
        >
          <Ring
            className="stroke-unknown"
            dashed
            value="—"
            valueClassName="fill-unknown"
          />
          <div>
            <p className="text-xs font-medium text-unknown">Unmeasurable</p>
            <p className="mt-0.5 text-2xs text-muted-foreground">
              Collector silent for 3 h 12 m — health cannot be computed
            </p>
          </div>
        </Panel>
      </div>

      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
        The same discipline runs through the rest of the interface. Loading,
        empty, error, permission-denied, offline and partial-data are six distinct
        states, not one grey box — an empty result, a failed request and a
        permission wall are different problems with different next actions.
        Under-reporting silently is worse than showing a smaller number with a
        caveat, which is why the events endpoint carries its own coverage
        metadata and the interface surfaces it.
      </p>
    </Section>
  );
}

function Panel({
  verdict,
  tone,
  caption,
  children,
}: {
  verdict: string;
  tone: "wrong" | "right";
  caption: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <p className="eyebrow">{verdict}</p>
      <div className="mt-3.5 flex items-center gap-4 rounded-md border border-border bg-surface-sunken p-4">
        {children}
      </div>
      <p className="mt-3 text-2xs leading-relaxed text-faint-foreground">
        {tone === "wrong" ? "The failure mode: " : "The fix: "}
        {caption}
      </p>
    </div>
  );
}

function Ring({
  className,
  dashed,
  value,
  valueClassName,
}: {
  className: string;
  dashed: boolean;
  value: string;
  valueClassName: string;
}) {
  return (
    <svg viewBox="0 0 48 48" className="size-12 shrink-0" role="img" aria-label={`Health ${value}`}>
      <circle
        cx="24"
        cy="24"
        r="20"
        fill="none"
        strokeWidth="3"
        className={className}
        strokeDasharray={dashed ? "3 4" : undefined}
        opacity={dashed ? 0.85 : 1}
      />
      <text
        x="24"
        y="24"
        textAnchor="middle"
        dominantBaseline="central"
        className={`${valueClassName} text-[0.875rem] font-semibold`}
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        {value}
      </text>
    </svg>
  );
}
