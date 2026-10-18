"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Check, ChevronsUpDown, Loader2, LogOut, Moon, Sun, UserCog } from "lucide-react";
import { useTheme } from "next-themes";
import { useQueryClient } from "@tanstack/react-query";

import { NAV_SECTIONS, type NavItem } from "@/components/layout/navigation";
import { StatusDot } from "@/components/common/status-indicator";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  InfoTooltip,
} from "@/components/ui/overlays";
import { Avatar } from "@/components/ui/primitives";
import { useAppState } from "@/hooks/use-app-state";
import { signOut as apiSignOut } from "@/lib/api/auth.api";
import { DATA_REGIONS } from "@/lib/constants";
import {
  useCurrentUser,
  useRecommendations,
  useSignals,
} from "@/hooks/use-insight-queries";
import { useMounted } from "@/hooks/use-mounted";
import { cn } from "@/lib/utils";

export function Sidebar({ className, onNavigate }: { className?: string; onNavigate?: () => void }) {
  const pathname = usePathname();

  const { data: signals } = useSignals({ states: ["active"] });
  const { data: recommendations } = useRecommendations({ statuses: ["proposed", "under-review"] });

  const badgeCounts = {
    signals: signals?.filter((s) => s.severity === "critical" || s.severity === "high").length ?? 0,
    recommendations: recommendations?.filter((r) => r.impact === "high").length ?? 0,
    risks: signals ? new Set(signals.map((s) => s.processId)).size : 0,
  };

  return (
    <aside
      className={cn("flex h-full w-56 shrink-0 flex-col border-r border-border bg-sidebar", className)}
    >
      <BrandMark />

      <nav aria-label="Primary" className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
        {NAV_SECTIONS.map((section) => (
          <div key={section.label} className="mb-4">
            <p className="eyebrow px-2 pb-1.5">{section.label}</p>
            <ul className="space-y-px">
              {section.items.map((item) => (
                <li key={item.href}>
                  <NavLink
                    item={item}
                    active={isActive(pathname, item.href)}
                    count={item.badge ? badgeCounts[item.badge] : undefined}
                    onNavigate={onNavigate}
                  />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="shrink-0 border-t border-border p-2.5">
        <OrganizationSwitcher />
        <UserCard />
      </div>
    </aside>
  );
}

/**
 * Prefix matching so a detail page keeps its section highlighted, with
 * `/dashboard` pinned to an exact match because it has no children.
 */
function isActive(pathname: string, href: string) {
  if (href === "/dashboard") return pathname === "/dashboard";
  if (href === "/settings") return pathname === "/settings";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function BrandMark() {
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 px-4">
      <Link
        href="/dashboard"
        className="group flex items-center gap-2 rounded outline-none focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="relative flex size-5 items-center justify-center">
          <svg viewBox="0 0 20 20" className="size-5" aria-hidden>
            <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="4.5" className="fill-primary/12 stroke-primary/35" strokeWidth="1.5" />
            <circle cx="10" cy="10" r="2" className="fill-primary" />
            <circle cx="10" cy="10" r="5.25" className="stroke-primary/55" strokeWidth="1.25" fill="none" />
            <path d="M10 2.5 L10 4.75" className="stroke-primary" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </span>
        <span className="text-[0.8125rem] font-semibold tracking-[0.14em]">INSIDEMAP</span>
      </Link>
    </div>
  );
}

function NavLink({
  item,
  active,
  count,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  count?: number;
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex h-7 items-center gap-2 rounded-md px-2 text-[0.8125rem] transition-colors",
        active
          ? "bg-accent font-medium text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {active && (
        <span aria-hidden className="absolute -left-2.5 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-r bg-primary" />
      )}
      <Icon className={cn("size-3.5 shrink-0", active ? "text-primary" : "text-faint-foreground group-hover:text-muted-foreground")} />
      <span className="truncate">{item.label}</span>
      {count != null && count > 0 && (
        <span
          data-numeric
          className={cn(
            "ml-auto shrink-0 rounded px-1 text-2xs font-medium tabular-nums",
            active ? "bg-primary/15 text-primary" : "bg-muted text-faint-foreground",
          )}
        >
          {count}
        </span>
      )}
    </Link>
  );
}

function OrganizationSwitcher() {
  const { environment } = useAppState();
  const { data: user } = useCurrentUser();
  /**
   * The workspace comes from the session, not from a list.
   *
   * A session belongs to exactly one organization, and reading the name from
   * the mock catalogue meant someone who had just created their own workspace
   * was shown a different company's name in their own sidebar.
   */
  const current = user?.organization ?? null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="mb-1.5 flex w-full items-center gap-2 rounded-md border border-border bg-surface px-2 py-1.5 text-left transition-colors hover:border-border-strong"
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded bg-primary-muted text-2xs font-bold text-primary">
            {current?.name.slice(0, 2).toUpperCase() ?? "—"}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium">{current?.name ?? "Loading…"}</span>
            <span className="flex items-center gap-1 text-2xs capitalize text-faint-foreground">
              <StatusDot status={environment === "production" ? "normal" : "unknown"} size="sm" />
              {environment}
            </span>
          </span>
          <ChevronsUpDown className="size-3 shrink-0 text-faint-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-[13.5rem]">
        <DropdownMenuLabel>Workspace</DropdownMenuLabel>
        {/*
          One entry, disabled, rather than a list.

          A session is issued for one organization and carries its own
          membership and role, so changing tenant means signing in again —
          something this menu cannot do. Showing other tenants here would be
          worse than showing none: they are not reachable from this session.
        */}
        {current && (
          <DropdownMenuItem disabled>
            <span className="flex size-5 items-center justify-center rounded bg-muted text-[0.5625rem] font-bold">
              {current.name.slice(0, 2).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{current.name}</span>
              <span className="block text-2xs text-faint-foreground">
                {current.plan} · {DATA_REGIONS.find((option) => option.value === current.region)?.label ?? current.region}
              </span>
            </span>
            <Check className="size-3.5 text-primary" />
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <p className="px-2 py-1.5 text-2xs text-faint-foreground">
          Your session belongs to one organization. Switching requires signing in again.
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserCard() {
  const { data: user } = useCurrentUser();
  const { resolvedTheme, setTheme } = useTheme();
  const mounted = useMounted();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [signingOut, setSigningOut] = useState(false);
  const isDark = mounted ? resolvedTheme === "dark" : true;

  /**
   * Signing out is a server round-trip, not a client-side forget: the route
   * handler revokes the session at the API and clears the httpOnly cookies,
   * neither of which this component can do on its own. `replace` rather than
   * `push` so the back button cannot return to a console view that is no longer
   * authorized.
   *
   * The query cache is cleared too, and that matters: it holds this tenant's
   * processes, signals and members. Leaving it in place would let the next
   * person to sign in on this browser see the previous one's data flash on
   * screen before their own request resolves.
   */
  async function signOut() {
    setSigningOut(true);
    try {
      await apiSignOut();
    } catch {
      // The cookies are cleared and the caches dropped regardless. A logout
      // that fails to reach the API must still end the session locally, or a
      // person on a shared machine is left signed in by an error they cannot
      // see.
    } finally {
      queryClient.clear();
      router.replace("/");
      router.refresh();
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-accent"
        >
          <Avatar initials={user?.initials ?? "··"} tone={user?.avatarTone} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium">{user?.name ?? "Loading…"}</span>
            <span className="block truncate text-2xs capitalize text-faint-foreground">{user?.role}</span>
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-[13.5rem]">
        <DropdownMenuLabel>{user?.email}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <UserCog />
            Account settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            setTheme(isDark ? "light" : "dark");
          }}
        >
          {isDark ? <Sun /> : <Moon />}
          {isDark ? "Light appearance" : "Dark appearance"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          destructive
          disabled={signingOut}
          onSelect={(event) => {
            event.preventDefault();
            void signOut();
          }}
        >
          {signingOut ? <Loader2 className="animate-spin" /> : <LogOut />}
          {signingOut ? "Signing out…" : "Sign out"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Collapsed rail used at tablet widths, where 224px of chrome is too much. */
export function SidebarRail({ className }: { className?: string }) {
  const pathname = usePathname();

  return (
    <aside className={cn("flex h-full w-12 shrink-0 flex-col items-center border-r border-border bg-sidebar", className)}>
      <Link
        href="/dashboard"
        aria-label="InsideMap overview"
        className="flex h-12 shrink-0 items-center justify-center"
      >
        <svg viewBox="0 0 20 20" className="size-5" aria-hidden>
          <rect x="0.75" y="0.75" width="18.5" height="18.5" rx="4.5" className="fill-primary/12 stroke-primary/35" strokeWidth="1.5" />
          <circle cx="10" cy="10" r="2" className="fill-primary" />
          <circle cx="10" cy="10" r="5.25" className="stroke-primary/55" strokeWidth="1.25" fill="none" />
        </svg>
      </Link>

      <nav aria-label="Primary" className="flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto py-1">
        {NAV_SECTIONS.flatMap((section) => section.items).map((item) => {
          const Icon = item.icon;
          const active = isActive(pathname, item.href);
          return (
            <InfoTooltip key={item.href} content={item.label} side="right">
              <Link
                href={item.href}
                aria-label={item.label}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex size-8 items-center justify-center rounded-md transition-colors",
                  active ? "bg-accent text-primary" : "text-faint-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <Icon className="size-4" />
              </Link>
            </InfoTooltip>
          );
        })}
      </nav>

      <div className="shrink-0 py-2">
        <ThemeToggleCompact />
      </div>
    </aside>
  );
}

/**
 * The resolved theme is unknowable on the server, so the icon stays fixed until
 * after mount. Branching before then is a guaranteed hydration mismatch.
 */
function ThemeToggleCompact() {
  const { resolvedTheme, setTheme } = useTheme();
  const mounted = useMounted();
  const isDark = mounted ? resolvedTheme === "dark" : true;

  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={`Switch to ${isDark ? "light" : "dark"} appearance`}
      onClick={() => setTheme(isDark ? "light" : "dark")}
    >
      {isDark ? <Sun /> : <Moon />}
    </Button>
  );
}

export { Badge as SidebarBadge };
