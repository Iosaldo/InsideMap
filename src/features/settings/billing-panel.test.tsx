import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BillingOverview } from "@/lib/api/billing.api";
import { queryKeys } from "@/lib/api/query-keys";
import type { SessionProfile } from "@/types/organization";

const replace = vi.fn();
const startCheckout = vi.fn();
const openBillingPortal = vi.fn();
const getBilling = vi.fn();
let search = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => search,
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/lib/api/billing.api", () => ({
  getBilling: (...args: unknown[]) => getBilling(...args),
  startCheckout: (...args: unknown[]) => startCheckout(...args),
  openBillingPortal: (...args: unknown[]) => openBillingPortal(...args),
  cancelSubscription: vi.fn(),
  reactivateSubscription: vi.fn(),
}));

const { BillingSettings } = await import("./billing-panel");

function quota(used = 1, limit: number | null = 10) {
  return { used, limit };
}

function overview(overrides: Partial<BillingOverview["subscription"]> & { stripeConfigured?: boolean } = {}): BillingOverview {
  const { stripeConfigured = true, ...subscription } = overrides;
  return {
    subscription: {
      plan: "free",
      effectivePlan: "free",
      status: "active",
      billingProvider: "none",
      interval: "month",
      writeAccess: true,
      cancelAtPeriodEnd: false,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      trialEndsAt: Date.now() + 86400000,
      trialDaysRemaining: 14,
      trialLabel: "14 days left on your trial",
      ...subscription,
    },
    entitlements: {
      plan: "free",
      effectivePlan: "free",
      status: "active",
      writeAccess: true,
      members: 2,
      processes: 3,
      eventsPerMonth: 1000,
      eventsPerMinute: 30,
      integrations: 2,
      simulationsPerMonth: 3,
      eventRetentionDays: 7,
      signalRetentionDays: 7,
      auditRetentionDays: 7,
      apiAccess: false,
      webhookAccess: false,
      advancedRbac: false,
      advancedDetection: false,
      advancedAnalytics: false,
      sso: false,
      scim: false,
      customRoles: false,
      customIntegrations: false,
      dedicatedSupport: false,
      customSla: false,
    },
    usage: {
      members: quota(),
      processes: quota(),
      integrations: quota(),
      eventsThisMonth: quota(),
      simulationsThisMonth: quota(),
      periodStart: Date.UTC(2026, 11, 1),
      periodEnd: Date.UTC(2027, 0, 1),
    },
    invoices: [],
    stripeConfigured,
  };
}

function owner(): SessionProfile {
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
    permissions: ["billing.manage"],
  };
}

function renderBilling(data: BillingOverview, query = "") {
  search = new URLSearchParams(query);
  getBilling.mockResolvedValue(data);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.organization.currentUser(), owner());
  client.setQueryData(queryKeys.organization.billing(), data);
  return render(
    <QueryClientProvider client={client}>
      <BillingSettings />
    </QueryClientProvider>,
  );
}

describe("BillingSettings", () => {
  beforeEach(() => {
    replace.mockReset();
    startCheckout.mockReset();
    openBillingPortal.mockReset();
    getBilling.mockReset();
    sessionStorage.clear();
    startCheckout.mockResolvedValue({ url: "https://checkout.stripe.com/c/pay/cs_test_1" });
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it("does not offer annual billing or a trial, and does not promise automatic VAT", () => {
    renderBilling(overview());

    expect(screen.queryByRole("button", { name: /annual/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/14 days left on your trial/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Prices exclude applicable taxes/i)).toBeInTheDocument();
    expect(screen.queryByText(/IVA is calculated/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Stripe Tax/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/23%/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/\/ month/).length).toBeGreaterThan(0);
  });

  it("starts monthly checkout with success and cancel URLs from a Change click", async () => {
    const user = userEvent.setup();
    const assign = vi.fn();
    vi.stubGlobal("location", { origin: "https://console.test", assign });

    renderBilling(overview({ stripeConfigured: true }));

    await user.click(screen.getAllByRole("button", { name: "Change" })[0]!);

    await waitFor(() => {
      expect(startCheckout).toHaveBeenCalled();
    });

    expect(startCheckout).toHaveBeenCalledWith({
      plan: "starter",
      interval: "month",
      successUrl: "https://console.test/settings/billing/success",
      cancelUrl: "https://console.test/settings/billing/canceled",
    });
  });

  it("opens checkout from ?plan= carried through onboarding", async () => {
    vi.stubGlobal("location", { origin: "https://console.test", assign: vi.fn() });

    renderBilling(overview(), "plan=growth");

    await waitFor(() => {
      expect(startCheckout).toHaveBeenCalledWith({
        plan: "growth",
        interval: "month",
        successUrl: "https://console.test/settings/billing/success",
        cancelUrl: "https://console.test/settings/billing/canceled",
      });
    });
  });

  it("sends a past_due subscription to the billing portal", async () => {
    const user = userEvent.setup();
    openBillingPortal.mockResolvedValue({ url: "https://billing.stripe.com/p/session/test" });
    vi.stubGlobal("location", { origin: "https://console.test", assign: vi.fn() });

    renderBilling(
      overview({
        plan: "growth",
        effectivePlan: "growth",
        status: "past_due",
        billingProvider: "stripe",
        writeAccess: true,
      }),
    );

    expect(screen.getByText(/Payment past due/i)).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Update payment" })[0]!);

    await waitFor(() => {
      expect(openBillingPortal).toHaveBeenCalled();
    });
  });

  it("maps backend checkout=canceled onto the cancelled screen", async () => {
    renderBilling(overview(), "checkout=canceled");

    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith("/settings/billing/canceled");
    });
    expect(startCheckout).not.toHaveBeenCalled();
  });
});
