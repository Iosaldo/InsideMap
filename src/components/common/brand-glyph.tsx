import { cn } from "@/lib/utils";

/**
 * The InsightOS mark: a measured point, the ring of what surrounds it, and a
 * probe reaching in from outside.
 *
 * Lives here because three surfaces name the product — the sidebar, the
 * collapsed rail and the marketing header — and a logo drawn three times drifts
 * three ways.
 *
 * `probe` is off in the collapsed rail, where 20px of glyph cannot carry the
 * extra stroke legibly.
 */
export function BrandGlyph({ className, probe = true }: { className?: string; probe?: boolean }) {
  return (
    <svg viewBox="0 0 20 20" className={cn("size-5", className)} aria-hidden>
      <rect
        x="0.75"
        y="0.75"
        width="18.5"
        height="18.5"
        rx="4.5"
        className="fill-primary/12 stroke-primary/35"
        strokeWidth="1.5"
      />
      <circle cx="10" cy="10" r="2" className="fill-primary" />
      <circle cx="10" cy="10" r="5.25" className="stroke-primary/55" strokeWidth="1.25" fill="none" />
      {probe && (
        <path d="M10 2.5 L10 4.75" className="stroke-primary" strokeWidth="1.5" strokeLinecap="round" />
      )}
    </svg>
  );
}
