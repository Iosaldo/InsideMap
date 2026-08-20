"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Menu, X } from "lucide-react";

import { BrandMark } from "@/components/landing/brand-mark";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Four destinations, two actions, nothing else.
 *
 * The last item is "Trust" rather than the more conventional "Resources":
 * there is no documentation hub, blog or whitepaper library to point a
 * Resources link at, and a nav item that lands somewhere unrelated is exactly
 * the kind of detail an enterprise evaluator notices first. When a resources
 * surface exists, this is a one-word change.
 */
const NAV_LINKS = [
  { label: "Platform", href: "#platform" },
  { label: "How it works", href: "#how-it-works" },
  { label: "Enterprise", href: "#enterprise" },
  { label: "Trust", href: "#trust" },
];

export function LandingNav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  return (
    <header
      className={cn(
        "sticky top-0 z-50 border-b transition-colors duration-300",
        scrolled || open
          ? "border-border bg-background/80 backdrop-blur-xl"
          : "border-transparent bg-transparent",
      )}
    >
      <div className="mx-auto flex h-[4.5rem] max-w-7xl items-center gap-8 px-6 lg:px-8">
        <Link
          href="/"
          aria-label="InsideMap home"
          className="rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-ring"
        >
          <BrandMark />
        </Link>

        <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
          {NAV_LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="rounded-md px-3 py-2 text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
            >
              {link.label}
            </a>
          ))}
        </nav>

        <div className="ml-auto hidden items-center gap-2 lg:flex">
          <Button variant="ghost" className="h-9 px-3.5 text-[0.8125rem]" asChild>
            <Link href="/login">Sign in</Link>
          </Button>
          <Button className="h-9 px-4 text-[0.8125rem]" asChild>
            <Link href="/signup">Request access</Link>
          </Button>
        </div>

        <button
          type="button"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="ml-auto flex size-9 items-center justify-center rounded-md border border-border text-foreground lg:hidden"
        >
          {open ? <X className="size-4" /> : <Menu className="size-4" />}
        </button>
      </div>

      {open && (
        <div className="border-t border-border bg-background px-6 py-4 lg:hidden">
          <nav aria-label="Primary" className="flex flex-col gap-1">
            {NAV_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                onClick={() => setOpen(false)}
                className="rounded-md px-3 py-2.5 text-sm font-medium text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              >
                {link.label}
              </a>
            ))}
          </nav>
          <div className="mt-3 flex flex-col gap-2 border-t border-border pt-3">
            <Button variant="secondary" size="lg" className="h-10" asChild>
              <Link href="/login">Sign in</Link>
            </Button>
            <Button size="lg" className="h-10" asChild>
              <Link href="/signup">Request access</Link>
            </Button>
          </div>
        </div>
      )}
    </header>
  );
}
