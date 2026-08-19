import { describe, expect, it } from "vitest";

import { SLUG_MAX_LENGTH, rejectSlug, slugify } from "./account";

describe("slugify", () => {
  it("lower-cases and hyphenates a display name", () => {
    expect(slugify("Acme Corporation")).toBe("acme-corporation");
  });

  it("folds diacritics to their Latin base rather than dropping the letter", () => {
    // "bhm-logstics" would be the result of stripping non-ASCII outright, and
    // is unrecognisable to the customer whose name it is.
    expect(slugify("Böhm Logística")).toBe("bohm-logistica");
  });

  it("collapses runs of punctuation into a single hyphen", () => {
    expect(slugify("Foo & Bar, Inc.")).toBe("foo-bar-inc");
  });

  it("leaves no leading or trailing hyphen", () => {
    expect(slugify("  ...Northwind...  ")).toBe("northwind");
  });

  it("truncates without leaving a trailing hyphen at the cut", () => {
    const slug = slugify(`${"a".repeat(SLUG_MAX_LENGTH)} tail`);
    expect(slug).toHaveLength(SLUG_MAX_LENGTH);
    expect(slug.endsWith("-")).toBe(false);
  });

  it("returns empty for a name with no Latin form, rather than inventing one", () => {
    expect(slugify("株式会社")).toBe("");
  });
});

describe("rejectSlug", () => {
  it("accepts a well-formed slug", () => {
    expect(rejectSlug("acme-corp")).toBeNull();
  });

  it("rejects one that is too short", () => {
    expect(rejectSlug("ab")).toBe("too_short");
  });

  it("rejects one that is too long", () => {
    expect(rejectSlug("a".repeat(SLUG_MAX_LENGTH + 1))).toBe("too_long");
  });

  it.each(["Acme", "acme_corp", "-acme", "acme-", "acme--corp", "acme corp"])(
    "rejects %j as malformed",
    (slug) => {
      expect(rejectSlug(slug)).toBe("malformed");
    },
  );

  it("rejects a platform-reserved slug", () => {
    expect(rejectSlug("api")).toBe("reserved");
  });
});
