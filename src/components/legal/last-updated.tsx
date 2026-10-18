import { policyUpdatedLabel } from "@/lib/site";
import { cn } from "@/lib/utils";

export function LastUpdated({ iso, className }: { iso: string; className?: string }) {
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      Last updated <time dateTime={iso}>{policyUpdatedLabel(iso)}</time>
    </p>
  );
}
