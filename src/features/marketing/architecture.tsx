import { Section } from "@/features/marketing/section";
import { Badge } from "@/components/ui/badge";

/** The ingestion path, as it is actually implemented and tested end to end. */
const PIPELINE = [
  "webhook / API",
  "validate",
  "normalise",
  "idempotency",
  "store",
  "queue",
  "detect",
  "score",
  "signal",
];

const DECISIONS = [
  {
    title: "Idempotency belongs to the database",
    body: "A SELECT then an INSERT is a race, and concurrent webhook redeliveries lose it. A unique index on (organization, idempotency key) is the actual guarantee — tenfold redelivery of the same event yields exactly one row.",
  },
  {
    title: "Detect before updating baselines",
    body: "And damp the update while the window is anomalous. Otherwise a sustained incident walks the baseline up to meet it, and the signal quietly resolves itself while the problem is still happening.",
  },
  {
    title: "Two gates on every detector",
    body: "A minimum sample size, and a minimum effect size independent of statistical significance. The second is the one usually left out, and it is why high-volume services drown in alerts nobody reads.",
  },
  {
    title: "Signals have continuity",
    body: "A fingerprint identifies the condition, not the occurrence — so an hour-long problem stays one row an operator can watch, and their acknowledgement survives the next evaluation.",
  },
];

const SHIPPED = [
  "Every console surface",
  "Ingestion → detection → signals, tested end to end",
  "Webhook signatures, tenant isolation, idempotency",
];

const BUILDING = [
  "User authentication, RBAC, audit log",
  "The full correlation engine",
  "Recommendations and simulations, server-side",
];

export function Architecture() {
  return (
    <Section
      id="architecture"
      eyebrow="Architecture"
      title="Built so that each claim can be traced back to a measurement"
      lead="Events provide evidence. Algorithms detect signals. Analysis estimates risk. Humans make the important decisions — and the code is arranged so that ordering cannot quietly invert."
    >
      <div className="rounded-lg border border-border bg-surface-sunken p-4">
        <p className="eyebrow">The ingestion path</p>
        <ol className="mt-3 flex flex-wrap items-center gap-x-1.5 gap-y-2">
          {PIPELINE.map((stage, index) => (
            <li key={stage} className="flex items-center gap-1.5">
              <span className="rounded border border-border bg-surface px-2 py-1 font-mono text-2xs">
                {stage}
              </span>
              {index < PIPELINE.length - 1 && (
                <span aria-hidden className="text-faint-foreground">
                  →
                </span>
              )}
            </li>
          ))}
        </ol>
        <p className="mt-3 text-2xs leading-relaxed text-faint-foreground">
          At-least-once delivery with explicit acknowledgement, redelivery counts
          and dead-lettering — reproduced faithfully by the in-memory driver, so a
          queue double cannot let an at-least-once bug pass the suite untouched.
        </p>
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {DECISIONS.map((decision) => (
          <div key={decision.title} className="rounded-lg border border-border bg-card p-4">
            <p className="text-[0.8125rem] font-semibold tracking-[-0.01em]">{decision.title}</p>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{decision.body}</p>
          </div>
        ))}
      </div>

      <div className="mt-3 rounded-lg border border-border bg-card p-4">
        <p className="eyebrow">Where the build stands</p>
        <div className="mt-3 grid gap-x-8 gap-y-5 sm:grid-cols-2">
          <StatusColumn badge={<Badge variant="ok">Shipped</Badge>} items={SHIPPED} />
          <StatusColumn badge={<Badge variant="unknown">In progress</Badge>} items={BUILDING} />
        </div>
        <p className="mt-3 text-2xs leading-relaxed text-faint-foreground">
          Stated plainly rather than left to be discovered. The tables for what is
          still being built are deliberately absent from the schema — an unused
          table with a guessed shape is a migration to undo later, not a head
          start.
        </p>
      </div>
    </Section>
  );
}

function StatusColumn({ badge, items }: { badge: React.ReactNode; items: string[] }) {
  return (
    <div>
      {badge}
      <ul className="mt-2 space-y-1.5">
        {items.map((item) => (
          <li key={item} className="text-xs leading-relaxed text-muted-foreground">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}
