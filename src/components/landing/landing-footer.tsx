import Link from "next/link";

import { BrandMark } from "@/components/landing/brand-mark";

const LINKS = [
  { label: "Platform", href: "#platform" },
  { label: "How it works", href: "#how-it-works" },
  { label: "Enterprise", href: "#enterprise" },
  { label: "Trust", href: "#trust" },
];

export function LandingFooter() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-6 py-10 sm:flex-row sm:items-center sm:justify-between">
        <BrandMark />

        <nav aria-label="Footer" className="flex flex-wrap items-center gap-x-6 gap-y-2">
          {LINKS.map((link) => (
            <a key={link.href} href={link.href} className="text-xs text-muted-foreground hover:text-foreground">
              {link.label}
            </a>
          ))}
          <Link href="/login" className="text-xs text-muted-foreground hover:text-foreground">
            Sign in
          </Link>
        </nav>

        <p className="text-2xs text-faint-foreground">© {new Date().getFullYear()} InsideMap</p>
      </div>
    </footer>
  );
}
