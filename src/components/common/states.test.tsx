import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ErrorState } from "./states";
import { ApiError } from "@/lib/api/client";

/**
 * What a failure looks like.
 *
 * The point of these tests is that the console gives different advice for
 * different failures. A single "something went wrong, retry" is worse than
 * useless for a 429 (retrying is the problem) and for a 409 (retrying loses
 * again) — and for a 403 it hides the fact that the person simply is not
 * allowed, which is not a fault at all.
 */

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

describe("ErrorState", () => {
  it("explains a permission refusal rather than offering a retry", () => {
    render(
      <ErrorState
        error={new ApiError("You do not have permission", 403, "permission_denied", "Ask an owner.")}
      />,
    );

    // Retrying an authorization failure just fails again.
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
  });

  it("offers a reload, not a retry, for a conflict", () => {
    render(
      <ErrorState
        error={new ApiError("Already decided", 409, "invalid_state", "Somebody else approved it.")}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText(/changed while you were looking/i)).toBeInTheDocument();
    // Reloading is the only thing that resolves it; retrying the same request
    // would lose the race again.
    expect(screen.getByRole("button", { name: /reload/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^retry$/i })).not.toBeInTheDocument();
  });

  it("tells somebody rate limited to wait, and offers no button to hammer", () => {
    render(
      <ErrorState
        error={new ApiError("Too many", 429, "rate_limited", "Retry after 30 seconds.")}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText(/too many requests/i)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says a capability is unavailable rather than blaming the request", () => {
    render(
      <ErrorState
        error={
          new ApiError(
            "This capability is unavailable",
            503,
            "dependency_unavailable",
            "Google sign-in is not configured on this deployment.",
          )
        }
      />,
    );

    expect(screen.getByText(/capability is unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/not configured/i)).toBeInTheDocument();
  });

  it("shows the request id so the report and the log describe the same request", () => {
    render(
      <ErrorState
        error={new ApiError("Boom", 500, "internal_error", undefined, "req_abc123")}
      />,
    );

    expect(screen.getByText("req_abc123")).toBeInTheDocument();
  });

  it("omits the reference when the API gave none", () => {
    render(<ErrorState error={new ApiError("Boom", 500, "internal_error")} />);
    expect(screen.queryByText(/reference/i)).not.toBeInTheDocument();
  });

  it("handles a plain Error without pretending it came from the API", () => {
    render(<ErrorState error={new Error("Network down")} />);
    expect(screen.getByText("Network down")).toBeInTheDocument();
  });
});
