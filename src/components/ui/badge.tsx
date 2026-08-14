import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded border px-1.5 py-px text-2xs font-medium leading-4 whitespace-nowrap",
  {
    variants: {
      variant: {
        default: "border-border bg-muted text-muted-foreground",
        outline: "border-border bg-transparent text-muted-foreground",
        solid: "border-transparent bg-foreground text-background",
        primary: "border-transparent bg-primary-muted text-primary",
        ok: "border-ok-border bg-ok-bg text-ok",
        warn: "border-warn-border bg-warn-bg text-warn",
        critical: "border-critical-border bg-critical-bg text-critical",
        unknown: "border-unknown-border bg-unknown-bg text-unknown",
        info: "border-info-border bg-info-bg text-info",
        /** Reserved for values produced by a model rather than measured. */
        forecast: "border-forecast-border bg-forecast-bg text-forecast",
      },
      size: {
        default: "",
        sm: "px-1 text-[0.625rem] leading-[0.875rem]",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, size, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant, size }), className)} {...props} />;
}

export { Badge, badgeVariants };
