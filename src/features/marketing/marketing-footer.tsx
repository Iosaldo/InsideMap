import Link from "next/link";

import { BrandGlyph } from "@/components/common/brand-glyph";
import { NAV_SECTIONS } from "@/components/layout/navigation";

const PAGE_LINKS = [
  { href: "#claims", label: "How it reasons" },
  { href: "#flow", label: "The core flow" },
  { href: "#surfaces", label: "Surfaces" },
  { href: "#architecture", label: "Architecture" },
];

export function MarketingFooter() {
  return (
    <footer className="bg-surface-sunken">
      <div className="mx-auto w-full max-w-6xl px-5 py-12 sm:px-6">
        <div className="grid gap-9 md:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))]">
          <div className="max-w-xs">
            <div className="flex items-center gap-2">
              <BrandGlyph />
              <span className="text-[0.8125rem] font-semibold tracking-[0.14em]">INSIGHTOS</span>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              Preventive process intelligence. Observe what happened, detect what
              is deviating, project what follows — and keep the three apart.
            </p>
          </div>

          {NAV_SECTIONS.map((section) => (
            <FooterColumn key={section.label} label={section.label}>
              {section.items.map((item) => (
                <FooterLink key={item.href} href={item.href}>
                  {item.label}
                </FooterLink>
              ))}
            </FooterColumn>
          ))}
        </div>

        <div className="mt-10 flex flex-col gap-3 border-t border-border pt-5 sm:flex-row sm:items-center sm:justify-between">
          <nav aria-label="Page sections" className="flex flex-wrap gap-x-4 gap-y-1">
            {PAGE_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                className="text-2xs text-muted-foreground transition-colors hover:text-foreground"
              >
                {link.label}
              </a>
            ))}
          </nav>

          <p className="text-2xs text-faint-foreground">
            Deterministic demo dataset · formatting pinned to en-GB / UTC
          </p>
        </div>
      </div>
    </footer>
  );
}

function FooterColumn({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="eyebrow">{label}</p>
      <ul className="mt-2.5 space-y-1.5">{children}</ul>
    </div>
  );
}

function FooterLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <li>
      <Link
        href={href}
        className="text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        {children}
      </Link>
    </li>
  );
}
