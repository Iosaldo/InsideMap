import { Section } from "@/features/marketing/section";
import { cn } from "@/lib/utils";

/**
 * The idea the whole product is built around, stated once and demonstrated
 * three times. Each card renders its kind using the same tokens the console
 * uses, so the distinction is visible rather than described.
 */
export function ClaimKinds() {
  return (
    <Section
      id="claims"
      eyebrow="How it reasons"
      title="Three kinds of claim, never blurred together"
      lead="An operations tool earns trust by being precise about what kind of claim it is making. InsightOS keeps observation, detection and projection visually and structurally distinct — and that single decision drives most of this system's design."
    >
      <div className="grid gap-3 lg:grid-cols-3">
        <ClaimCard
          kind="Observed"
          meaning="Something happened and was recorded."
          rule="Neutral foreground, solid lines, measurements quoted verbatim."
          accent="border-border"
        >
          <div className="flex items-baseline justify-between gap-3 text-xs">
            <span className="text-muted-foreground">Orders settled · 14:00–15:00</span>
            <span className="numeric font-medium">1,204</span>
          </div>
          <div className="mt-2 flex h-8 items-end gap-1">
            {[38, 52, 47, 61, 55, 72, 66, 80].map((height, index) => (
              <span
                key={index}
                className="flex-1 rounded-sm bg-foreground/20"
                style={{ height: `${height}%` }}
              />
            ))}
          </div>
        </ClaimCard>

        <ClaimCard
          kind="Detected"
          meaning="A detector flagged a deviation from observed data."
          rule="Status colour — ok, warning, critical or unknown — and the evidence that triggered it."
          accent="border-critical-border"
        >
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-critical" />
              Latency deviation
            </span>
            <span className="numeric text-2xs text-critical">+118%</span>
          </div>
          <p className="mt-2 text-2xs leading-relaxed text-faint-foreground">
            Fired on a sustained shift across four windows, gated on both sample
            size and effect size — significance alone is how alert fatigue starts.
          </p>
        </ClaimCard>

        <ClaimCard
          kind="Projected"
          meaning="A model expects something to happen."
          rule="Violet, dashed, and never shown without its uncertainty band."
          accent="border-forecast-border"
        >
          <div className="flex items-baseline justify-between gap-3 text-xs">
            <span className="text-muted-foreground">SLA breach in</span>
            <span className="numeric font-medium text-forecast">42 min ± 11</span>
          </div>
          <div className="mt-3 h-8">
            <svg viewBox="0 0 120 32" className="size-full" aria-hidden preserveAspectRatio="none">
              <path
                d="M0 26 L34 22 L58 18"
                fill="none"
                className="stroke-foreground/35"
                strokeWidth="1.5"
              />
              <path
                d="M58 18 L86 11 L120 4"
                fill="none"
                className="stroke-forecast"
                strokeWidth="1.5"
                strokeDasharray="3 3"
              />
              <path
                d="M58 18 L86 5 L120 -4 L120 12 L86 17 Z"
                className="fill-forecast/15"
              />
            </svg>
          </div>
        </ClaimCard>
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <Consequence title="A signal never states a cause">
          It presents the ledger of what was measured, then a ranked list of
          hypotheses with likelihoods — and, for each one, the specific check that
          would confirm or kill it. The platform holds correlational evidence, so
          the interface never pretends otherwise.
        </Consequence>
        <Consequence title="A confidence is never 1.0">
          Every score is bounded below certainty, and no monetary impact is
          reported at all unless someone configured a cost basis for that process.
          An invented number is worse than a missing one.
        </Consequence>
      </div>
    </Section>
  );
}

function ClaimCard({
  kind,
  meaning,
  rule,
  accent,
  children,
}: {
  kind: string;
  meaning: string;
  rule: string;
  accent: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("rounded-lg border bg-card p-4", accent)}>
      <p className="eyebrow">{kind}</p>
      <p className="mt-1.5 text-[0.8125rem] font-medium">{meaning}</p>

      <div className="mt-4 rounded-md border border-border bg-surface-sunken p-3">{children}</div>

      <p className="mt-3 text-2xs leading-relaxed text-faint-foreground">{rule}</p>
    </div>
  );
}

function Consequence({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-surface-sunken p-4">
      <p className="text-[0.8125rem] font-semibold tracking-[-0.01em]">{title}</p>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{children}</p>
    </div>
  );
}
