import Link from "next/link";

import { FOOTER_COLUMNS } from "@/lib/site";

export function FooterLegalLinks() {
  return (
    <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
      {FOOTER_COLUMNS.map((column) => (
        <nav key={column.title} aria-label={column.title}>
          <p className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">{column.title}</p>
          <ul className="mt-3 space-y-2">
            {column.links.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className="text-sm text-foreground/80 hover:text-foreground">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ))}
    </div>
  );
}
