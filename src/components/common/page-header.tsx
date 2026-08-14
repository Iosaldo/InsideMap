import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  subtitle,
  actions,
  meta,
  className,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  meta?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-3", className)}>
      <div className="min-w-0 space-y-1">
        <h1 className="text-lg font-semibold tracking-[-0.015em]">{title}</h1>
        {subtitle && <p className="text-[0.8125rem] text-muted-foreground">{subtitle}</p>}
        {meta && <div className="flex flex-wrap items-center gap-2 pt-0.5">{meta}</div>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function SectionHeader({
  title,
  description,
  actions,
  className,
  as: Tag = "h2",
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  className?: string;
  as?: "h2" | "h3";
}) {
  return (
    <div className={cn("flex items-end justify-between gap-4", className)}>
      <div className="min-w-0">
        <Tag className="text-[0.8125rem] font-semibold tracking-[-0.01em]">{title}</Tag>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}

/**
 * Label/value pair used across every detail panel in the product. Keeping one
 * implementation is what makes twelve different drawers feel like one system.
 */
export function DefinitionRow({
  label,
  children,
  className,
  align = "row",
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
  align?: "row" | "stack";
}) {
  if (align === "stack") {
    return (
      <div className={cn("space-y-0.5", className)}>
        <dt className="eyebrow">{label}</dt>
        <dd className="text-[0.8125rem]">{children}</dd>
      </div>
    );
  }

  return (
    <div className={cn("flex items-baseline justify-between gap-4 py-1", className)}>
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right text-xs font-medium">{children}</dd>
    </div>
  );
}
