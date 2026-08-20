import { Reveal } from "@/components/landing/reveal";
import { cn } from "@/lib/utils";

/**
 * The landing page's structural primitives.
 *
 * Every marketing section runs through these three components, which is what
 * keeps the type scale, the vertical rhythm and the container width identical
 * from the hero to the footer. Sections differ in *content*, never in measure —
 * on a page whose whole argument is "this company is precise", a heading that
 * lands two pixels off the one above it is the tell.
 *
 * Scale, fixed here and nowhere else:
 *   section heading   32 -> 40 -> 48px
 *   section lede      16 -> 18px
 *   body copy         14 -> 16px
 */

export function Section({
  id,
  children,
  className,
  tone = "base",
}: {
  id?: string;
  children: React.ReactNode;
  className?: string;
  /** `sunken` alternates the substrate so consecutive sections stay legible. */
  tone?: "base" | "sunken";
}) {
  return (
    <section
      id={id}
      className={cn(
        "relative border-t border-border",
        tone === "sunken" && "section-veil",
        className,
      )}
    >
      <div className="mx-auto max-w-7xl px-6 py-24 lg:px-8 lg:py-32">{children}</div>
    </section>
  );
}

export function SectionIntro({
  eyebrow,
  title,
  lede,
  align = "center",
  className,
}: {
  eyebrow: string;
  title: React.ReactNode;
  lede?: React.ReactNode;
  align?: "center" | "left";
  className?: string;
}) {
  return (
    <Reveal
      className={cn(
        "max-w-3xl",
        align === "center" && "mx-auto text-center",
        className,
      )}
    >
      <p className="eyebrow text-primary">{eyebrow}</p>
      <h2 className="mt-4 text-[2rem] font-semibold leading-[1.1] tracking-[-0.022em] text-foreground sm:text-[2.5rem] lg:text-[3rem]">
        {title}
      </h2>
      {lede && (
        <p
          className={cn(
            "mt-6 text-base leading-relaxed text-muted-foreground lg:text-lg lg:leading-8",
            align === "center" && "mx-auto max-w-2xl",
          )}
        >
          {lede}
        </p>
      )}
    </Reveal>
  );
}

/**
 * Enterprise CTA sizing. The console's `lg` button is 36px tall because it sits
 * in a dense toolbar; a landing page's primary action carries far more weight
 * and needs the height and horizontal padding to match it.
 */
export const ctaClass =
  "h-11 w-full gap-2 px-6 text-[0.9375rem] sm:w-auto [&_svg]:size-4";
