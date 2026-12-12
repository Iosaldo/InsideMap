import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CheckoutResult } from "./checkout-result";

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

describe("CheckoutResult", () => {
  it("sends a successful return back to billing", () => {
    render(
      <CheckoutResult
        title="Payment submitted"
        body="The workspace plan updates after the billing webhook lands."
        actionLabel="Back to billing"
        href="/settings/billing"
      />,
    );

    expect(screen.getByRole("heading", { name: "Payment submitted" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to billing" })).toHaveAttribute("href", "/settings/billing");
  });

  it("states that a cancelled session charged nothing", () => {
    render(
      <CheckoutResult
        title="Nothing was charged"
        body="Checkout was cancelled before a payment method was confirmed."
        actionLabel="Return to billing"
        href="/settings/billing"
      />,
    );

    expect(screen.getByText(/Nothing was charged/i)).toBeInTheDocument();
    expect(screen.getByText(/cancelled before a payment method/i)).toBeInTheDocument();
  });
});
