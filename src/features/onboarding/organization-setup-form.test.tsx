import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { queryKeys } from "@/lib/api/query-keys";
import type { SessionProfile } from "@/types/organization";

const push = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
}));

const { OrganizationSetupForm } = await import("./organization-setup-form");

function owner(): SessionProfile {
  return {
    id: "usr_1",
    name: "Owner",
    email: "owner@example.test",
    initials: "OW",
    role: "owner",
    avatarTone: 1,
    organizationId: "org_1",
    organization: {
      id: "org_1",
      name: "Northwind",
      slug: "northwind",
      plan: "free",
      memberCount: 1,
      region: "eu-west",
    },
    team: null,
    mfaEnabled: false,
    emailVerified: true,
    permissions: ["billing.manage"],
  };
}

function renderForm(selectedPlan: "growth" | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.organization.currentUser(), owner());
  return render(
    <QueryClientProvider client={client}>
      <OrganizationSetupForm selectedPlan={selectedPlan} />
    </QueryClientProvider>,
  );
}

describe("OrganizationSetupForm plan intent", () => {
  it("continues to billing checkout when a paid plan was carried", async () => {
    const user = userEvent.setup();
    renderForm("growth");

    expect(screen.getByText(/monthly Growth checkout/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Continue to Growth/i }));
    expect(push).toHaveBeenCalledWith("/settings/billing?plan=growth");
  });

  it("opens the dashboard when no plan was selected", async () => {
    const user = userEvent.setup();
    renderForm(null);

    await user.click(screen.getByRole("button", { name: /Continue to the console/i }));
    expect(push).toHaveBeenCalledWith("/dashboard");
  });
});
