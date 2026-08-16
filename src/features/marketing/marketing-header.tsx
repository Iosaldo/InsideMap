import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { BrandGlyph } from "@/components/common/brand-glyph";
import { ThemeToggle } from "@/components/common/theme-toggle";
import { Button } from "@/components/ui/button";

const SECTIONS = [
  { href: "#claims", label: "How it reasons" },
  { href: "#flow", label: "The flow" },
  { href: "#surfaces", label: "Surfaces" },
  { href: "#architecture", label: "Architecture" },
];

/**
 * Deliberately not the application topbar. This one carries no workspace state,
 * so it stays a Server Component apart from the theme toggle.
 */
export function MarketingHeader() {
  return (
    <header className="sticky top-0 z-50 border-b border-border bg-topbar backdrop-blur-md">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-6 px-5 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2 rounded outline-none focus-visible:outline-2 focus-visible:outline-ring"
        >
          <BrandGlyph />
          <span className="text-[0.8125rem] font-semibold tracking-[0.14em]">INSIGHTOS</span>
        </Link>

        <nav aria-label="Page sections" className="hidden flex-1 items-center gap-1 lg:flex">
          {SECTIONS.map((section) => (
            <a
              key={section.href}
              href={section.href}
              className="rounded-md px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {section.label}
            </a>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-1.5 lg:ml-0">
          <ThemeToggle />
          <Button asChild size="sm">
            <Link href="/dashboard">
              Open the console
              <ArrowRight />
            </Link>
          </Button>
        </div>
      </div>
    </header>
  );
}
