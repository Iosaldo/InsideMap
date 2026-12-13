import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { BillingOverview } from "@/lib/api/billing.api";
import { queryKeys } from "@/lib/api/query-keys";
import type { SessionProfile } from "@/types/organization";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const getBilling = vi.fn();

vi.mock("@/lib/api/billing.api", () => ({
  getBilling: (...args: unknown[]) => getBilling(...args),
  openBillingPortal: vi.fn(),
  startCheckout: vi.fn(),
  cancelSubscription: vi.fn(),
  reactivateSubscription: vi.fn(),
}));

const { BillingStatusBanner } = await import("./billing-status-banner");

function profile(permissions: SessionProfile["permissions"]): SessionProfile {
  return {
    id: "usr_1",
    name: "Owner",
    email: "owner@example.test",
    initials: "OW",
    role: "owner",
    avatarTone: 1,
    organizationId: "org_1",
    organization: null,
    team: null,
    mfaEnabled: false,
    emailVerified: true,
    permissions,
  };
}

function overview(status: BillingOverview["subscription"]["status"], writeAccess: boolean): BillingOverview {
  return {
    subscription: {
      plan: "growth",
      effectivePlan: "growth",
      status,
      billingProvider: "stripe",
      interval: "month",
      writeAccess,
      cancelAtPeriodEnd: false,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      trialEndsAt: null,
      trialDaysRemaining: null,
      trialLabel: status === "trialing" ? "14 days left" : null,
    },
    entitlements: {
      plan: "growth",
      effectivePlan: "growth",
      status,
      writeAccess,
      members: 20,
      processes: 100,
      eventsPerMonth: 250000,
      eventsPerMinute: 600,
      integrations: 15,
      simulationsPerMonth: null,
      eventRetentionDays: 365,
      signalRetentionDays: 365,
      auditRetentionDays: 365,
      apiAccess: true,
      webhookAccess: true,
      advancedRbac: true,
      advancedDetection: true,
      advancedAnalytics: true,
      sso: false,
      scim: false,
      customRoles: false,
      customIntegrations: false,
      dedicatedSupport: false,
      customSla: false,
    },
    usage: {
      members: { used: 1, limit: 20 },
      processes: { used: 1, limit: 100 },
      integrations: { used: 1, limit: 15 },
      eventsThisMonth: { used: 1, limit: 250000 },
      simulationsThisMonth: { used: 0, limit: null },
      periodStart: Date.UTC(2026, 11, 1),
      periodEnd: Date.UTC(2027, 0, 1),
    },
    invoices: [],
    stripeConfigured: true,
  };
}

function renderBanner(data: BillingOverview, permissions: SessionProfile["permissions"] = ["billing.manage"]) {
  getBilling.mockResolvedValue(data);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.organization.currentUser(), profile(permissions));
  client.setQueryData(queryKeys.organization.billing(), data);
  return render(
    <QueryClientProvider client={client}>
      <BillingStatusBanner />
    </QueryClientProvider>,
  );
}

describe("BillingStatusBanner", () => {
  it("warns the owner when payment is past due, even with write access", () => {
    renderBanner(overview("past_due", true));
    expect(screen.getByText(/Payment past due/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Update payment/i })).toBeInTheDocument();
  });

  it("says writes are blocked when the subscription is unpaid", () => {
    renderBanner(overview("unpaid", false));
    expect(screen.getByText(/Subscription unpaid/i)).toBeInTheDocument();
    expect(screen.getByText(/writes are blocked/i)).toBeInTheDocument();
  });

  it("does not advertise a trial when Stripe reports trialing", () => {
    renderBanner(overview("trialing", true));
    expect(screen.queryByText(/14 days/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Payment past due/i)).not.toBeInTheDocument();
  });

  it("renders nothing for someone without billing.manage", () => {
    renderBanner(overview("past_due", true), ["processes.view"]);
    expect(screen.queryByText(/Payment past due/i)).not.toBeInTheDocument();
  });
});
