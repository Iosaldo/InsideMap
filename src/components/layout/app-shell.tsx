"use client";

import { BillingStatusBanner } from "@/components/billing/billing-status-banner";
import { MobileTabBar, Topbar } from "@/components/layout/topbar";
import { Sidebar, SidebarRail } from "@/components/layout/sidebar";
import { OfflineBanner } from "@/components/common/states";
import { useOnlineStatus } from "@/hooks/use-online-status";

export function AppShell({ children }: { children: React.ReactNode }) {
  const online = useOnlineStatus();

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      {/* Full sidebar on desktop, icon rail on tablet, sheet on mobile. */}
      <Sidebar className="hidden lg:flex" />
      <SidebarRail className="hidden md:flex lg:hidden" />

      <div className="flex min-w-0 flex-1 flex-col">
        {!online && <OfflineBanner />}
        <BillingStatusBanner />
        <Topbar />
        <main
          id="main"
          className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-none"
          tabIndex={-1}
        >
          {children}
        </main>
        <MobileTabBar />
      </div>
    </div>
  );
}

/**
 * Standard page padding. Centralised so every route has the same rhythm — the
 * quickest way for a multi-page product to feel assembled by different people is
 * for each page to invent its own gutters.
 */
export function PageContainer({
  children,
  className,
  size = "default",
}: {
  children: React.ReactNode;
  className?: string;
  size?: "default" | "wide" | "full";
}) {
  return (
    <div
      className={[
        "mx-auto w-full px-4 py-5 md:px-6 md:py-6",
        size === "default" && "max-w-[112rem]",
        size === "wide" && "max-w-none",
        size === "full" && "max-w-none p-0 md:p-0",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </div>
  );
}
