import Link from "next/link";
import { Check } from "lucide-react";

import { BrandMark } from "@/components/landing/brand-mark";
import { cn } from "@/lib/utils";

/**
 * The five steps between "account created" and "meaningful dashboard".
 *
 * Only Organisation ships today — the rest are named here so the shell can
 * show the whole journey (progressively revealed complexity, not a mystery
 * meter) even though their pages don't exist yet.
 */
export const ONBOARDING_STEPS = [
  "Organisation",
  "Workspace",
  "Connect data",
  "Data mapping",
  "First analysis",
] as const;

/**
 * Shared frame for every onboarding screen.
 *
 * Inherits the auth shell's deep-field surface so account creation, setup and
 * the console read as one continuous hand-off rather than three products. The
 * aside swaps the auth page's static feature chain for setup progress, since
 * by this point the visitor already knows what InsideMap does — what they need
 * now is to know how much is left.
 */
export function OnboardingShell({
  step,
  title,
  subtitle,
  children,
}: {
  step: number;
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <main className="dark landing min-h-dvh bg-background lg:grid lg:grid-cols-[1.05fr_minmax(0,1fr)]">
      <aside className="relative hidden overflow-hidden border-r border-border bg-surface-sunken lg:flex lg:flex-col lg:justify-between lg:p-14">
        <div aria-hidden className="beacon-glow pointer-events-none absolute inset-0" />

        <Link href="/" aria-label="InsideMap home" className="relative self-start">
          <BrandMark />
        </Link>

        <div className="relative max-w-md">
          <p className="eyebrow text-primary">Setting up your workspace</p>

          <ol className="mt-6 space-y-0">
            {ONBOARDING_STEPS.map((label, i) => {
              const index = i + 1;
              const done = index < step;
              const active = index === step;
              return (
                <li key={label} className="flex items-stretch gap-3.5">
                  <div className="flex flex-col items-center">
                    <span
                      aria-hidden
                      className={cn(
                        "flex size-5 shrink-0 items-center justify-center rounded-full border text-2xs font-medium",
                        done && "border-primary bg-primary text-primary-foreground",
                        active && !done && "border-primary text-primary",
                        !active && !done && "border-border text-faint-foreground",
                      )}
                    >
                      {done ? <Check className="size-3" /> : index}
                    </span>
                    {index < ONBOARDING_STEPS.length && (
                      <span aria-hidden className="w-px flex-1 bg-border" />
                    )}
                  </div>
                  <span
                    className={cn(
                      "pb-6 text-[0.8125rem] leading-tight",
                      active ? "font-medium text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {label}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>

        <p className="relative text-2xs text-faint-foreground">
          © {new Date().getFullYear()} InsideMap
        </p>
      </aside>

      <div className="flex min-h-dvh flex-col px-6 py-10 sm:px-10 lg:min-h-0 lg:justify-center lg:px-14">
        <Link href="/" aria-label="InsideMap home" className="mb-10 self-start lg:hidden">
          <BrandMark />
        </Link>

        <div className="mx-auto w-full max-w-[30rem] lg:mx-0">
          <p className="eyebrow text-primary lg:hidden">
            Step {step} of {ONBOARDING_STEPS.length}
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-[-0.02em] text-foreground sm:text-[1.75rem] lg:mt-0">
            {title}
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">{subtitle}</p>

          <div className="mt-8">{children}</div>
        </div>
      </div>
    </main>
  );
}

export const onboardingLabelClass = "block text-[0.8125rem] font-medium text-foreground";
export const onboardingFieldClass = "h-10 px-3 text-sm";

/** Native `<select>`, styled to match `Input` exactly so the two never look like different systems. */
export const onboardingSelectClass = cn(
  "flex h-10 w-full appearance-none rounded-md border border-input bg-surface-inset px-3 text-sm text-foreground outline-none transition-[border-color,box-shadow]",
  "focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1",
  "disabled:cursor-not-allowed disabled:opacity-50",
);
