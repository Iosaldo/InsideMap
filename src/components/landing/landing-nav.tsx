"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Menu, X } from "lucide-react";

import { BrandMark } from "@/components/landing/brand-mark";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Five destinations, two actions, nothing else.
 *
 * The last item is "Trust" rather than the more conventional "Resources":
 * there is no documentation hub, blog or whitepaper library to point a
 * Resources link at, and a nav item that lands somewhere unrelated is exactly
 * the kind of detail an enterprise evaluator notices first. When a resources
 * surface exists, this is a one-word change.
 */
const NAV_LINKS = [
  { label: "Platform", href: "/#platform" },
  { label: "How it works", href: "/#how-it-works" },
  { label: "Pricing", href: "/pricing" },
  { label: "Enterprise", href: "/#enterprise" },
  { label: "Trust", href: "/#trust" },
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

  const raised = scrolled || open;

  return (
    <header className="sticky top-0 z-50">
      <div className="mx-auto max-w-7xl px-4 pt-3 lg:px-6">
        <div
          className={cn(
            "rounded-2xl border transition-[background-color,border-color,box-shadow] duration-300 motion-reduce:transition-none",
            raised
              ? "border-border/80 bg-background/78 shadow-[0_12px_40px_-24px_oklch(0_0_0)] backdrop-blur-xl"
              : "border-white/[0.08] bg-background/35 shadow-[inset_0_1px_0_0_oklch(1_0_0_/_0.06)] backdrop-blur-md",
          )}
        >
          <div className="grid h-14 grid-cols-[1fr_auto] items-center gap-3 px-3 sm:px-4 lg:grid-cols-[1fr_auto_1fr]">
            <Link
              href="/"
              aria-label="InsideMap home"
              className="justify-self-start rounded-md outline-none focus-visible:outline-2 focus-visible:outline-ring"
            >
              <BrandMark />
            </Link>

            <nav
              aria-label="Primary"
              className="hidden items-center rounded-full border border-white/[0.06] bg-white/[0.03] p-0.5 lg:flex"
            >
              {NAV_LINKS.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  className="rounded-full px-3 py-1.5 text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:bg-white/[0.06] hover:text-foreground"
                >
                  {link.label}
                </a>
              ))}
            </nav>

            <div className="hidden items-center justify-self-end gap-1.5 lg:flex">
              <Button variant="ghost" className="h-9 px-3.5 text-[0.8125rem] text-muted-foreground" asChild>
                <Link href="/login">Sign in</Link>
              </Button>
              <Button
                className="h-9 px-4 text-[0.8125rem] shadow-[0_8px_24px_-10px_color-mix(in_oklab,var(--primary)_70%,transparent)]"
                asChild
              >
                <Link href="/signup">Request access</Link>
              </Button>
            </div>

            <button
              type="button"
              aria-label={open ? "Close menu" : "Open menu"}
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              className="justify-self-end flex size-9 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-foreground lg:hidden"
            >
              {open ? <X className="size-4" /> : <Menu className="size-4" />}
            </button>
          </div>

          {open && (
            <div className="border-t border-white/[0.06] px-3 pb-3 pt-2 sm:px-4 lg:hidden">
              <nav aria-label="Primary" className="flex flex-col gap-0.5">
                {NAV_LINKS.map((link) => (
                  <a
                    key={link.href}
                    href={link.href}
                    onClick={() => setOpen(false)}
                    className="rounded-lg px-3 py-2.5 text-sm font-medium text-muted-foreground hover:bg-white/[0.06] hover:text-foreground"
                  >
                    {link.label}
                  </a>
                ))}
              </nav>
              <div className="mt-2 flex flex-col gap-2 border-t border-white/[0.06] pt-3">
                <Button variant="secondary" size="lg" className="h-10" asChild>
                  <Link href="/login">Sign in</Link>
                </Button>
                <Button size="lg" className="h-10" asChild>
                  <Link href="/signup">Request access</Link>
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
