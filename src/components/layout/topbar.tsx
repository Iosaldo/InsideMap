"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  AlertTriangle,
  Bell,
  Boxes,
  Check,
  ChevronRight,
  CircleDot,
  Clock,
  FlaskConical,
  GitCompareArrows,
  Lightbulb,
  Menu,
  Radar,
  Search,
  ShieldAlert,
  Slash,
} from "lucide-react";

import { CommandPalette, useCommandPalette } from "@/components/layout/command-palette";
import { MOBILE_PRIORITY_HREFS, NAV_SECTIONS, SEGMENT_LABELS } from "@/components/layout/navigation";
import { Sidebar } from "@/components/layout/sidebar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  InfoTooltip,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetContent,
  SheetTitle,
} from "@/components/ui/overlays";
import { useAppState } from "@/hooks/use-app-state";
import { useMarkAllNotificationsRead, useMarkNotificationRead, useNotifications } from "@/hooks/use-insight-queries";
import { safeNotificationHref } from "@/lib/auth/session";
import { formatRelative } from "@/lib/format";
import { TIME_RANGES, TIME_RANGE_ORDER } from "@/lib/constants";
import { cn } from "@/lib/utils";
import type { Environment, TimeRangeKey } from "@/types/common";
import type { AppNotification, NotificationKind } from "@/types/organization";

export function Topbar() {
  const { open, setOpen } = useCommandPalette();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  return (
    <>
      <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-2 border-b border-border bg-[var(--topbar)] px-3 backdrop-blur-md md:px-4">
        <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <Button
            variant="ghost"
            size="icon-sm"
            className="lg:hidden"
            aria-label="Open navigation"
            onClick={() => setMobileNavOpen(true)}
          >
            <Menu />
          </Button>
          <SheetContent side="left" widthClassName="max-w-56" className="p-0">
            <SheetTitle className="sr-only">Navigation</SheetTitle>
            <Sidebar className="w-full border-r-0" onNavigate={() => setMobileNavOpen(false)} />
          </SheetContent>
        </Sheet>

        <Breadcrumbs className="hidden min-w-0 md:flex" />

        <SearchTrigger onClick={() => setOpen(true)} />

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <TimeRangePicker />
          <CompareToggle />
          <EnvironmentSelector />
          <span aria-hidden className="mx-0.5 hidden h-4 w-px bg-border sm:block" />
          <NotificationsButton />
        </div>
      </header>

      <CommandPalette open={open} onOpenChange={setOpen} />
    </>
  );
}

/* ----------------------------------------------------------- breadcrumbs -- */

function Breadcrumbs({ className }: { className?: string }) {
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);

  const crumbs = segments.map((segment, index) => {
    const href = `/${segments.slice(0, index + 1).join("/")}`;
    // Ids are opaque; show a truncated technical label rather than a fake name.
    const isId = segment.includes("_");
    const label = SEGMENT_LABELS[segment] ?? (isId ? formatIdLabel(segment) : segment);
    return { href, label, isId };
  });

  return (
    <nav aria-label="Breadcrumb" className={cn("items-center gap-1 text-xs", className)}>
      <Link
        href="/dashboard"
        className="flex items-center gap-1 text-faint-foreground transition-colors hover:text-foreground"
      >
        <Boxes className="size-3.5" />
        <span className="sr-only">InsideMap</span>
      </Link>
      {crumbs.map((crumb, index) => (
        <Fragment key={crumb.href}>
          <Slash className="size-2.5 shrink-0 -rotate-12 text-border-strong" aria-hidden />
          {index === crumbs.length - 1 ? (
            <span aria-current="page" className="truncate font-medium">
              {crumb.label}
            </span>
          ) : (
            <Link
              href={crumb.href}
              className="truncate text-muted-foreground transition-colors hover:text-foreground"
            >
              {crumb.label}
            </Link>
          )}
        </Fragment>
      ))}
    </nav>
  );
}

function formatIdLabel(id: string) {
  const [prefix, ...rest] = id.split("_");
  const tail = rest.join("_");
  return `${prefix}·${tail.length > 14 ? `${tail.slice(0, 14)}…` : tail}`;
}

/* ---------------------------------------------------------------- search -- */

function SearchTrigger({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group ml-auto flex h-7 w-full max-w-64 items-center gap-2 rounded-md border border-border bg-surface-inset px-2 text-xs text-faint-foreground transition-colors hover:border-border-strong hover:text-muted-foreground md:ml-4 lg:max-w-72"
    >
      <Search className="size-3.5 shrink-0" />
      <span className="truncate">Search everything…</span>
      <kbd className="ml-auto hidden shrink-0 rounded border border-border bg-surface px-1 font-mono text-[0.625rem] text-faint-foreground sm:block">
        ⌘K
      </kbd>
    </button>
  );
}

/* ------------------------------------------------------------ time range -- */

function TimeRangePicker() {
  const { timeRange, setTimeRange } = useAppState();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5">
          <Clock className="size-3.5 text-muted-foreground" />
          <span className="hidden sm:inline">{TIME_RANGES[timeRange].label}</span>
          <span className="sm:hidden">{timeRange}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-48">
        <DropdownMenuLabel>Analysis window</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={timeRange}
          onValueChange={(value) => setTimeRange(value as TimeRangeKey)}
        >
          {TIME_RANGE_ORDER.map((key) => (
            <DropdownMenuRadioItem key={key} value={key}>
              {TIME_RANGES[key].label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled>Custom range…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CompareToggle() {
  const { compareEnabled, toggleCompare, timeRange } = useAppState();

  return (
    <InfoTooltip
      content={`Overlay the equivalent ${TIME_RANGES[timeRange].label.toLowerCase()} window from the previous period on every chart.`}
    >
      <Button
        variant={compareEnabled ? "secondary" : "ghost"}
        size="icon-sm"
        onClick={toggleCompare}
        aria-pressed={compareEnabled}
        aria-label="Compare with previous period"
        className={cn("hidden sm:inline-flex", compareEnabled && "text-primary")}
      >
        <GitCompareArrows />
      </Button>
    </InfoTooltip>
  );
}

/* ----------------------------------------------------------- environment -- */

const ENVIRONMENTS: Array<{ value: Environment; label: string; tone: string }> = [
  { value: "production", label: "Production", tone: "bg-ok" },
  { value: "staging", label: "Staging", tone: "bg-warn" },
  { value: "development", label: "Development", tone: "bg-info" },
];

function EnvironmentSelector() {
  const { environment, setEnvironment } = useAppState();
  const current = ENVIRONMENTS.find((env) => env.value === environment)!;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5">
          <span aria-hidden className={cn("size-1.5 rounded-full", current.tone)} />
          <span className="hidden md:inline">{current.label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-44">
        <DropdownMenuLabel>Environment</DropdownMenuLabel>
        {ENVIRONMENTS.map((env) => (
          <DropdownMenuCheckboxItem
            key={env.value}
            checked={env.value === environment}
            onCheckedChange={() => setEnvironment(env.value)}
          >
            <span aria-hidden className={cn("size-1.5 rounded-full", env.tone)} />
            {env.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* --------------------------------------------------------- notifications -- */

const NOTIFICATION_ICON: Record<NotificationKind, typeof Bell> = {
  "critical-signal": ShieldAlert,
  recommendation: Lightbulb,
  "simulation-complete": FlaskConical,
  "integration-failure": AlertTriangle,
  "sla-risk": Radar,
  "system-alert": CircleDot,
};

const NOTIFICATION_TONE: Record<NotificationKind, string> = {
  "critical-signal": "text-critical",
  recommendation: "text-primary",
  "simulation-complete": "text-forecast",
  "integration-failure": "text-critical",
  "sla-risk": "text-warn",
  "system-alert": "text-muted-foreground",
};

function NotificationItem({
  notification,
  now,
  onOpen,
}: {
  notification: AppNotification;
  now: number;
  onOpen: () => void;
}) {
  const Icon = NOTIFICATION_ICON[notification.kind];
  const href = safeNotificationHref(notification.href);
  const className = cn(
    "flex gap-2.5 px-3 py-2.5 transition-colors hover:bg-accent/60",
    notification.readAt === null && "bg-primary-muted/25",
  );

  const body = (
    <>
      <Icon className={cn("mt-0.5 size-3.5 shrink-0", NOTIFICATION_TONE[notification.kind])} />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium leading-snug">{notification.title}</p>
        <p className="mt-0.5 line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
          {notification.body}
        </p>
        <p className="mt-1 text-2xs text-faint-foreground">{formatRelative(notification.createdAt, now)}</p>
      </div>
      {notification.readAt === null && (
        <span aria-label="Unread" className="mt-1 size-1.5 shrink-0 rounded-full bg-primary" />
      )}
    </>
  );

  return (
    <li>
      {href ? (
        <Link href={href} className={className} onClick={onOpen}>
          {body}
        </Link>
      ) : (
        <div className={className} onClick={onOpen}>
          {body}
        </div>
      )}
    </li>
  );
}

function NotificationsButton() {
  const { data: notifications } = useNotifications();
  const { now } = useAppState();
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();
  const unread = notifications?.filter((n) => n.readAt === null).length ?? 0;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="relative" aria-label={`Notifications, ${unread} unread`}>
          <Bell />
          {unread > 0 && (
            <span className="absolute right-1 top-1 flex size-1.5">
              <span className="absolute inline-flex size-full rounded-full bg-critical opacity-70 motion-safe:animate-pulse-ring" />
              <span className="relative inline-flex size-1.5 rounded-full bg-critical" />
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold">Notifications</span>
            {unread > 0 && (
              <Badge variant="critical" size="sm">
                {unread} new
              </Badge>
            )}
          </div>
          {unread > 0 && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => markAllRead.mutate()}
              disabled={markAllRead.isPending}
            >
              <Check />
              Mark all read
            </Button>
          )}
        </div>

        <div className="max-h-96 overflow-y-auto">
          {notifications?.length ? (
            <ul className="divide-y divide-border">
              {notifications.map((notification) => (
                <NotificationItem
                  key={notification.id}
                  notification={notification}
                  now={now}
                  onOpen={() => {
                    if (notification.readAt === null) markRead.mutate(notification.id);
                  }}
                />
              ))}
            </ul>
          ) : (
            <p className="px-3 py-10 text-center text-xs text-muted-foreground">
              Nothing needs your attention.
            </p>
          )}
        </div>

        <div className="border-t border-border p-1.5">
          <Button variant="ghost" size="sm" className="w-full justify-between text-xs" asChild>
            <Link href="/signals">
              View signals
              <ChevronRight />
            </Link>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/* -------------------------------------------------------------- mobile -- */

/**
 * Bottom bar for phones. It carries only the four surfaces that matter during an
 * incident; reproducing the full desktop navigation here would be worse than
 * omitting it.
 */
export function MobileTabBar() {
  const pathname = usePathname();
  const items = NAV_SECTIONS.flatMap((section) => section.items).filter((item) =>
    MOBILE_PRIORITY_HREFS.includes(item.href),
  );

  return (
    <nav
      aria-label="Primary mobile"
      className="sticky bottom-0 z-30 flex shrink-0 items-stretch border-t border-border bg-[var(--topbar)] backdrop-blur-md sm:hidden"
    >
      {items.map((item) => {
        const Icon = item.icon;
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex flex-1 flex-col items-center gap-0.5 py-2 text-[0.625rem] transition-colors",
              active ? "text-primary" : "text-faint-foreground",
            )}
          >
            <Icon className="size-4" />
            {item.label.split(" ")[0]}
          </Link>
        );
      })}
    </nav>
  );
}
