import { describe, expect, it } from "vitest";

import robots from "./robots";

describe("robots.txt", () => {
  it("keeps account and console surfaces out of the index", () => {
    const document = robots();
    const rules = Array.isArray(document.rules) ? document.rules[0] : document.rules;

    expect(rules?.allow).toBe("/");
    expect(rules?.disallow).toEqual(
      expect.arrayContaining(["/login", "/dashboard", "/api/", "/reset-password", "/onboarding"]),
    );
    expect(rules?.disallow).not.toContain("/onboarding/");
  });
});
