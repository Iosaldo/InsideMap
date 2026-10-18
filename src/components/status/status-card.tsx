import { STATUS_LABEL, type StatusService } from "@/lib/status";
import { cn } from "@/lib/utils";

const TONE: Record<StatusService["status"], string> = {
  operational: "bg-primary",
  degraded: "bg-amber-400",
  partial_outage: "bg-orange-400",
  major_outage: "bg-destructive",
  maintenance: "bg-muted-foreground",
  unmonitored: "bg-muted-foreground",
};

export function StatusCard({ service }: { service: StatusService }) {
  return (
    <article className="flex items-start justify-between gap-4 rounded-lg border border-border bg-card p-4">
      <div>
        <h3 className="text-sm font-semibold">{service.name}</h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{service.description}</p>
      </div>
      <p className="flex shrink-0 items-center gap-2 text-xs text-foreground">
        <span className={cn("size-2 rounded-full", TONE[service.status])} aria-hidden />
        <span>{STATUS_LABEL[service.status]}</span>
      </p>
    </article>
  );
}
