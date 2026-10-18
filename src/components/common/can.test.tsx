import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Can, useCan } from "./can";
import { queryKeys } from "@/lib/api/query-keys";
import type { SessionProfile } from "@/types/organization";

/**
 * Permission-driven rendering.
 *
 * These tests describe a *courtesy*, not a security boundary — the API enforces
 * the same permissions and a person who edits their own JavaScript gains a
 * button that still gets a 403. What they do lock in is that the console never
 * shows a control whose use it knows will be refused, and never hides one the
 * person is entitled to.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));

function profile(permissions: SessionProfile["permissions"]): SessionProfile {
  return {
    id: "usr_1",
    name: "Test Person",
    email: "test@example.test",
    initials: "TP",
    role: "operator",
    avatarTone: 1,
    organizationId: "org_1",
    organization: null,
    team: null,
    mfaEnabled: false,
    emailVerified: true,
    permissions,
  };
}

/**
 * Seeds the profile into the cache rather than mocking the hook.
 *
 * Mocking `useCurrentUser` would test the mock; seeding the query client
 * exercises the same read path the component uses in the browser, including the
 * query key — so a key that drifts breaks this test rather than silently
 * returning undefined in production.
 */
function renderWithProfile(ui: React.ReactElement, permissions: SessionProfile["permissions"]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.organization.currentUser(), profile(permissions));

  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("Can", () => {
  it("renders its children for somebody who holds the permission", () => {
    renderWithProfile(
      <Can permission="recommendations.approve">
        <button>Approve</button>
      </Can>,
      ["recommendations.approve", "recommendations.view"],
    );

    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument();
  });

  it("renders nothing for somebody who does not", () => {
    renderWithProfile(
      <Can permission="recommendations.approve">
        <button>Approve</button>
      </Can>,
      ["recommendations.view"],
    );

    // Absent rather than disabled: a disabled control suggests the permission
    // is one click away.
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
  });

  it("shows a fallback where one is given", () => {
    renderWithProfile(
      <Can permission="members.manage" fallback={<p>Ask an administrator.</p>}>
        <button>Invite</button>
      </Can>,
      ["processes.view"],
    );

    expect(screen.getByText("Ask an administrator.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Invite" })).not.toBeInTheDocument();
  });

  it("renders nothing while the profile is still loading", () => {
    // Neither the control nor a flash of it: showing it optimistically would
    // make it vanish a moment later for a viewer.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={client}>
        <Can permission="members.manage">
          <button>Invite</button>
        </Can>
      </QueryClientProvider>,
    );

    expect(screen.queryByRole("button", { name: "Invite" })).not.toBeInTheDocument();
  });
});

describe("useCan", () => {
  function Probe({ permission }: { permission: Parameters<typeof useCan>[0] }) {
    return <span>{useCan(permission) ? "allowed" : "refused"}</span>;
  }

  it("answers the same question as the component", () => {
    renderWithProfile(<Probe permission="audit.view" />, ["audit.view"]);
    expect(screen.getByText("allowed")).toBeInTheDocument();
  });

  it("refuses a permission the profile does not carry", () => {
    renderWithProfile(<Probe permission="audit.view" />, ["processes.view"]);
    expect(screen.getByText("refused")).toBeInTheDocument();
  });
});
