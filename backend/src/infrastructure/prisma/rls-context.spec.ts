import { describe, expect, it } from "vitest";

import { currentRls, runWithOrganizationRls, runWithRls } from "./rls-context";

describe("runWithRls", () => {
  it("matches nothing when no scope was entered", () => {
    expect(currentRls()).toEqual({
      organizationId: "",
      userId: "",
      bypass: false,
      auditUnscoped: false,
      depth: 0,
    });
  });

  it("keeps the scope only for the callback", () => {
    const seen = runWithRls({ organizationId: "org_1", userId: "usr_1" }, () => currentRls());

    expect(seen).toMatchObject({
      organizationId: "org_1",
      userId: "usr_1",
      bypass: false,
      auditUnscoped: false,
    });
    expect(currentRls().organizationId).toBe("");
  });

  it("does not inherit bypass from the caller", () => {
    const seen = runWithRls({ bypass: true, organizationId: "org_1" }, () =>
      runWithRls({ organizationId: "org_2" }, () => currentRls()),
    );

    expect(seen.organizationId).toBe("org_2");
    expect(seen.bypass).toBe(false);
  });
});

describe("runWithOrganizationRls", () => {
  it("sets the organization and never rls_bypass, even inside a bypass scope", () => {
    const seen = runWithRls({ bypass: true, organizationId: "org_other", userId: "usr_1" }, () =>
      runWithOrganizationRls("org_event", () => currentRls()),
    );

    expect(seen).toMatchObject({
      organizationId: "org_event",
      userId: "",
      bypass: false,
      auditUnscoped: false,
    });
  });

  it("refuses an empty organization id rather than querying with a closed scope", () => {
    expect(() => runWithOrganizationRls("", () => currentRls())).toThrow(/organization id/);
  });
});
