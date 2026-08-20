import Link from "next/link";

import { BrandMark } from "@/components/landing/brand-mark";

/**
 * The shell both auth pages sit in.
 *
 * Sign-in is the seam between the marketing page and the console, and it used
 * to read like neither: a 352px card with 32px inputs on the console's graphite,
 * branded for a different product than the page the visitor just came from. So
 * it inherits the landing page's deep-field surface — same substrate, same
 * brand mark, same type scale — and only hands over to the console's own chrome
 * once the visitor is actually inside.
 *
 * The left panel is deliberately static. A sign-in page is a doorway: it should
 * establish who you are dealing with and then get out of the way, so nothing
 * here animates, fetches or blocks the form from painting.
 */

/** The chain, in the product's own words — the same six stages the landing page runs. */
const CHAIN = [
  "Connected systems",
  "Live process map",
  "Emerging risk",
  "Evidence",
  "Simulation",
  "Recommended action",
];

export function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <main className="dark landing min-h-dvh bg-background lg:grid lg:grid-cols-[1.05fr_minmax(0,1fr)]">
      <AsidePanel />

      <div className="flex min-h-dvh flex-col px-6 py-10 sm:px-10 lg:min-h-0 lg:justify-center lg:px-14">
        {/* The brand only appears on this side when the aside is hidden, so a
            phone still knows whose sign-in page it is. */}
        <Link href="/" aria-label="InsideMap home" className="mb-10 self-start lg:hidden">
          <BrandMark />
        </Link>

        <div className="mx-auto w-full max-w-[26rem] lg:mx-0">
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground sm:text-[1.75rem]">
            {title}
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">{subtitle}</p>

          <div className="mt-8">{children}</div>

          {footer && <div className="mt-8 border-t border-border pt-6">{footer}</div>}
        </div>
      </div>
    </main>
  );
}

function AsidePanel() {
  return (
    <aside className="relative hidden overflow-hidden border-r border-border bg-surface-sunken lg:flex lg:flex-col lg:justify-between lg:p-14">
      <div aria-hidden className="beacon-glow pointer-events-none absolute inset-0" />

      <Link href="/" aria-label="InsideMap home" className="relative self-start">
        <BrandMark />
      </Link>

      <div className="relative max-w-md">
        <p className="eyebrow text-primary">Preventive Process Intelligence</p>
        <p className="mt-4 text-[2rem] font-semibold leading-[1.12] tracking-[-0.025em] text-foreground">
          Know where your operation is at risk{" "}
          <span className="text-muted-foreground">before it becomes a problem.</span>
        </p>

        <ol className="mt-10 space-y-0">
          {CHAIN.map((stage, i) => (
            <li key={stage} className="flex items-stretch gap-3.5">
              <div className="flex flex-col items-center">
                <span
                  aria-hidden
                  className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary/70"
                />
                {i < CHAIN.length - 1 && <span aria-hidden className="w-px flex-1 bg-border" />}
              </div>
              <span className="pb-4 text-[0.8125rem] leading-tight text-muted-foreground">
                {stage}
              </span>
            </li>
          ))}
        </ol>
      </div>

      <p className="relative text-2xs text-faint-foreground">
        © {new Date().getFullYear()} InsideMap
      </p>
    </aside>
  );
}

/**
 * Auth controls run larger than the console's. The console packs dense toolbars
 * where 32px is right; a sign-in field is the only thing on the screen and
 * reads as unfinished at that size.
 */
export const authFieldClass = "h-10 px-3 text-sm";
export const authLabelClass = "block text-[0.8125rem] font-medium text-foreground";
export const authButtonClass = "h-11 w-full text-sm";
