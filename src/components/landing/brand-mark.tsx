import { cn } from "@/lib/utils";

/** Shared wordmark for the marketing page — same glyph as the console sidebar's brand mark, relabelled. */
export function BrandMark({ className, wordmarkClassName }: { className?: string; wordmarkClassName?: string }) {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      <span className="relative flex size-7 shrink-0 items-center justify-center">
        <svg viewBox="0 0 20 20" className="size-7" aria-hidden>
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
          <path d="M10 2.5 L10 4.75" className="stroke-primary" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </span>
      <span className={cn("text-[0.9375rem] font-semibold tracking-[-0.01em] text-foreground", wordmarkClassName)}>
        InsideMap
      </span>
    </span>
  );
}
