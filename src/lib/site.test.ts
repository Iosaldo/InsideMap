import { describe, expect, it } from "vitest";

import { isPlaceholder, SITE } from "./site";

describe("SITE legal placeholders", () => {
  it("keeps legal name, NIF and refund policy as unpublished TODO placeholders", () => {
    expect(SITE.company.legalName.startsWith("TODO:")).toBe(true);
    expect(SITE.company.vatId.startsWith("TODO:")).toBe(true);
    expect(SITE.legal.refundPolicy.startsWith("TODO:")).toBe(true);
    expect(isPlaceholder(SITE.company.legalName)).toBe(true);
    expect(isPlaceholder(SITE.company.vatId)).toBe(true);
    expect(isPlaceholder(SITE.legal.refundPolicy)).toBe(true);
  });

  it("does not invent a paid public trial", () => {
    expect(SITE.legal.trialLength.startsWith("TODO:")).toBe(true);
    expect(SITE.legal.trialLength.toLowerCase()).toContain("none is offered");
  });
});
