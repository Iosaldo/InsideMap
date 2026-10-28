import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

const requestPasswordReset = vi.fn();

vi.mock("@/lib/api/auth.api", () => ({
  requestPasswordReset: (...args: unknown[]) => requestPasswordReset(...args),
}));

vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const { ForgotPasswordForm } = await import("./forgot-password-form");

describe("ForgotPasswordForm", () => {
  beforeEach(() => {
    requestPasswordReset.mockReset();
    requestPasswordReset.mockResolvedValue({ delivered: false });
  });

  it("asks the API to send a reset link before showing confirmation", async () => {
    const user = userEvent.setup();
    render(<ForgotPasswordForm />);

    await user.type(screen.getByLabelText("Work email"), "ops@acme.test");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));

    await waitFor(() => {
      expect(requestPasswordReset).toHaveBeenCalledWith("ops@acme.test");
    });
    expect(
      await screen.findByText(/If that address has an account, a reset link is on its way/i),
    ).toBeInTheDocument();
  });

  it("does not claim a link was sent when the API is unreachable", async () => {
    requestPasswordReset.mockRejectedValue(
      new ApiError("The InsideMap API is not reachable.", 503, "api_unreachable"),
    );

    const user = userEvent.setup();
    render(<ForgotPasswordForm />);

    await user.type(screen.getByLabelText("Work email"), "ops@acme.test");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The InsideMap API is not reachable.");
    expect(screen.queryByText(/reset link is on its way/i)).not.toBeInTheDocument();
  });

  it("surfaces a rate limit instead of a generic failure", async () => {
    requestPasswordReset.mockRejectedValue(
      new ApiError("Too many requests", 429, "rate_limited", "Wait a minute before trying again."),
    );

    const user = userEvent.setup();
    render(<ForgotPasswordForm />);

    await user.type(screen.getByLabelText("Work email"), "ops@acme.test");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Too many requests from this address.");
  });
});
