import { Reveal } from "@/components/landing/reveal";
import { Section } from "@/components/landing/section";
import { cn } from "@/lib/utils";

/**
 * The argument the rest of the page rests on: enterprises are not short of
 * events, they are short of a connected reading of them. The visual makes the
 * point structurally — eight isolated tiles on the left, one converged graph on
 * the right — so the reader gets it before finishing the headline.
 */

const SYSTEMS = [
  "ERP",
  "CRM",
  "HRIS",
  "Ticketing",
  "Payments",
  "Cloud infra",
  "Data platform",
  "Comms",
];

export function ProblemSection() {
  return (
    <Section id="platform" tone="sunken">
      <div className="grid gap-14 lg:grid-cols-2 lg:items-center lg:gap-20">
        <Reveal>
          <p className="eyebrow text-primary">The gap</p>
          <h2 className="mt-4 text-[2rem] font-semibold leading-[1.1] tracking-[-0.022em] text-foreground sm:text-[2.5rem] lg:text-[2.75rem]">
            Your systems report events. They don&rsquo;t explain what is about to happen.
          </h2>
          <p className="mt-6 max-w-xl text-base leading-relaxed text-muted-foreground lg:text-lg lg:leading-8">
            Enterprises already run the systems that generate the data — ERP, CRM, HRIS, ticketing,
            payments, cloud infrastructure, data platforms, communication tools. Each exposes its
            own isolated events. None of them, on its own, explains how work moves across the
            organisation, or where it is starting to break.
          </p>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-muted-foreground lg:text-lg lg:leading-8">
            InsideMap connects the signals those systems already produce into one operational
            reality, so risk is visible while it is still cheap to act on.
          </p>
        </Reveal>

        <Reveal delay={140}>
          <FragmentToMapVisual />
        </Reveal>
      </div>
    </Section>
  );
}

function FragmentToMapVisual() {
  return (
    <div className="rounded-xl border border-border bg-surface p-5 shadow-panel sm:p-7">
      <div className="grid gap-6 sm:grid-cols-[1fr_auto_1fr] sm:items-center sm:gap-5">
        <div>
          <p className="eyebrow mb-3">Isolated events</p>
          <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-2">
            {SYSTEMS.map((system, i) => (
              <span
                key={system}
                className={cn(
                  "flex h-12 items-center justify-center rounded-md border border-dashed border-border-strong bg-surface-inset px-1.5 text-center text-[0.625rem] font-medium leading-tight text-faint-foreground",
                  // Uneven opacity: these are not a tidy set, which is the point.
                  i % 3 === 0 && "opacity-60",
                  i % 4 === 1 && "opacity-80",
                )}
              >
                {system}
              </span>
            ))}
          </div>
        </div>

        <div className="flex justify-center py-2 sm:py-0">
          <svg width="30" height="30" viewBox="0 0 30 30" className="text-primary/70" aria-hidden>
            <path
              d="M3 15 H27 M19 7 L27 15 L19 23"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <div>
          <p className="eyebrow mb-3 text-primary">One operational map</p>
          <div className="bg-grid relative flex h-[13.5rem] items-center justify-center rounded-lg border border-border">
            <svg viewBox="0 0 200 200" className="size-full" aria-hidden>
              <g stroke="var(--border-strong)" strokeWidth="1">
                <line x1="100" y1="100" x2="42" y2="46" />
                <line x1="100" y1="100" x2="158" y2="46" />
                <line x1="100" y1="100" x2="42" y2="154" />
                <line x1="100" y1="100" x2="158" y2="154" />
                <line x1="100" y1="100" x2="100" y2="30" />
                <line x1="100" y1="100" x2="30" y2="100" />
                <line x1="100" y1="100" x2="170" y2="100" />
                <line x1="100" y1="100" x2="100" y2="170" />
              </g>
              {[
                [42, 46],
                [158, 46],
                [42, 154],
                [158, 154],
                [100, 30],
                [30, 100],
                [170, 100],
                [100, 170],
              ].map(([cx, cy], i) => (
                <circle key={i} cx={cx} cy={cy} r="3.5" className="fill-muted-foreground" />
              ))}
              <circle cx="100" cy="100" r="7" className="fill-primary" />
              <circle
                cx="100"
                cy="100"
                r="13"
                className="fill-none stroke-primary/40"
                strokeWidth="1.5"
              />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
}
