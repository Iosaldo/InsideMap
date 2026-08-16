import Link from "next/link";

import { NAV_SECTIONS } from "@/components/layout/navigation";
import { Section } from "@/features/marketing/section";

/**
 * Built from the console's own navigation rather than a hand-kept copy of it —
 * a surface added to the product appears here without anyone remembering to.
 */
export function Surfaces() {
  return (
    <Section
      id="surfaces"
      eyebrow="Surfaces"
      title="Eleven surfaces, all of them live"
      lead="Every route below is implemented and populated. Follow any of them straight into the console."
    >
      <div className="grid gap-x-8 gap-y-9 md:grid-cols-2 xl:grid-cols-3">
        {NAV_SECTIONS.map((section) => (
          <div key={section.label}>
            <p className="eyebrow border-b border-border pb-2">{section.label}</p>
            <ul className="mt-1">
              {section.items.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className="group flex gap-3 rounded-md p-2 transition-colors hover:bg-accent/50"
                    >
                      <Icon className="mt-0.5 size-4 shrink-0 text-faint-foreground transition-colors group-hover:text-primary" />
                      <span className="min-w-0">
                        <span className="block text-xs font-medium">{item.label}</span>
                        <span className="mt-0.5 block text-2xs leading-relaxed text-muted-foreground">
                          {item.description}
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>

      <div className="mt-8 rounded-lg border border-border bg-surface-sunken px-4 py-3">
        <p className="text-xs text-muted-foreground">
          <kbd className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-2xs">
            ⌘K
          </kbd>{" "}
          opens federated search across every entity type — processes, signals,
          events, recommendations and simulations at once.
        </p>
      </div>
    </Section>
  );
}
