import { cn } from "@/lib/utils";

/**
 * One rhythm for every section on the page: the same container width, the same
 * vertical measure, the same eyebrow → heading → lead ladder.
 *
 * `scroll-mt` keeps an anchored heading clear of the sticky header when the nav
 * jumps to it.
 */
export function Section({
  id,
  eyebrow,
  title,
  lead,
  children,
  className,
  headerClassName,
}: {
  id?: string;
  eyebrow: string;
  title: React.ReactNode;
  lead?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  headerClassName?: string;
}) {
  return (
    <section id={id} className={cn("scroll-mt-16 border-b border-border", className)}>
      <div className="mx-auto w-full max-w-6xl px-5 py-16 sm:px-6 sm:py-20">
        <header className={cn("max-w-2xl", headerClassName)}>
          <p className="eyebrow">{eyebrow}</p>
          <h2 className="mt-2 text-2xl font-semibold tracking-[-0.022em] sm:text-[1.75rem] sm:leading-9">
            {title}
          </h2>
          {lead ? (
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{lead}</p>
          ) : null}
        </header>

        <div className="mt-9">{children}</div>
      </div>
    </section>
  );
}
