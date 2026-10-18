import { describe, expect, it } from "vitest";

import { utcMonthBounds } from "./entitlements.service";

describe("utcMonthBounds", () => {
  it("returns the UTC month containing the instant, exclusive of the next month", () => {
    const { start, end } = utcMonthBounds(Date.UTC(2026, 8, 14, 21, 0, 0));
    expect(start).toBe(Date.UTC(2026, 8, 1));
    expect(end).toBe(Date.UTC(2026, 9, 1));
  });
});
