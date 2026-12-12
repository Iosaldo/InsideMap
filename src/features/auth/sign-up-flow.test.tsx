import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const replace = vi.fn();
const refresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn(), refresh }),
}));

vi.mock("@/lib/api/auth.api", () => ({
  signUp: vi.fn(),
}));

const { SignUpFlow } = await import("./sign-up-flow");
const { CreatedCredentialsPanel } = await import("./created-credentials");

const created = {
  organizationName: "Northwind",
  apiKey: { prefix: "imk_live", plaintext: "imk_live_secret" },
  webhookSecret: "whsec_test",
  emailVerification: { delivered: false, expiresAt: Date.now() + 3_600_000 },
};

describe("SignUpFlow plan intent", () => {
  it("shows the carried paid plan and does not mention a trial", () => {
    render(<SignUpFlow selectedPlan="growth" />);

    expect(screen.getByTestId("selected-plan-notice")).toHaveTextContent(/Growth/i);
    expect(screen.getByTestId("selected-plan-notice")).toHaveTextContent(/€49\/month/);
    expect(screen.getByTestId("selected-plan-notice")).toHaveTextContent(/Prices exclude applicable taxes/);
    expect(screen.getByTestId("selected-plan-notice")).not.toHaveTextContent(/IVA is calculated/);
    expect(screen.queryByText(/trial/i)).not.toBeInTheDocument();
  });

  it("does not invent a plan when the CTA was Free", () => {
    render(<SignUpFlow selectedPlan={null} />);
    expect(screen.queryByTestId("selected-plan-notice")).not.toBeInTheDocument();
  });
});

describe("CreatedCredentialsPanel", () => {
  it("carries ?plan= onto the sign-in next path", async () => {
    const user = userEvent.setup();
    render(<CreatedCredentialsPanel created={created} selectedPlan="starter" />);

    await user.click(screen.getByRole("button", { name: /Continue to sign in/i }));

    expect(replace).toHaveBeenCalledWith("/login?next=%2Fonboarding%2Forganization%3Fplan%3Dstarter");
    expect(refresh).toHaveBeenCalled();
  });
});
