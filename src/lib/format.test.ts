import { describe, expect, it } from "vitest";

import {
  UNKNOWN_DISPLAY,
  formatBytes,
  formatCurrency,
  formatDuration,
  formatLisbonDateTime,
  formatMetric,
  formatMinutes,
  formatNumber,
  formatPercent,
} from "@/lib/format";

/**
 * `UNKNOWN_DISPLAY` (—) must appear whenever a measurement is null or
 * undefined, and only then. Silently coercing a missing measurement to 0 is
 * exactly the failure InsideMap's product principle (spec #16, "unknown ≠
 * zero") exists to catch — so these tests assert both directions: null/
 * undefined never render as 0, and a real 0 renders as 0, not as unknown.
 */
describe("lib/format — unknown vs. zero", () => {
  it("renders null and undefined as the unknown glyph, never as 0", () => {
    expect(formatNumber(null)).toBe(UNKNOWN_DISPLAY);
    expect(formatNumber(undefined)).toBe(UNKNOWN_DISPLAY);
    expect(formatPercent(null)).toBe(UNKNOWN_DISPLAY);
    expect(formatPercent(undefined)).toBe(UNKNOWN_DISPLAY);
    expect(formatDuration(null)).toBe(UNKNOWN_DISPLAY);
    expect(formatMinutes(null)).toBe(UNKNOWN_DISPLAY);
    expect(formatBytes(null)).toBe(UNKNOWN_DISPLAY);
  });

  it("renders a genuine zero as zero, not as unknown", () => {
    expect(formatNumber(0)).not.toBe(UNKNOWN_DISPLAY);
    expect(formatNumber(0)).toBe("0");
    expect(formatPercent(0)).not.toBe(UNKNOWN_DISPLAY);
    expect(formatPercent(0)).toContain("0");
  });

  it("treats non-finite numbers (NaN, Infinity) as unknown rather than crashing", () => {
    expect(formatNumber(Number.NaN)).toBe(UNKNOWN_DISPLAY);
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe(UNKNOWN_DISPLAY);
    expect(formatPercent(Number.NaN)).toBe(UNKNOWN_DISPLAY);
  });

  it("formatMetric defers to the unknown glyph before touching a unit-specific formatter", () => {
    expect(formatMetric(null, "ms")).toBe(UNKNOWN_DISPLAY);
    expect(formatMetric(null, "currency")).toBe(UNKNOWN_DISPLAY);
    expect(formatMetric(null, "percent")).toBe(UNKNOWN_DISPLAY);
    expect(formatMetric(null, "score")).toBe(UNKNOWN_DISPLAY);
  });
});

describe("lib/format — formatDuration", () => {
  it("scales the unit with magnitude", () => {
    expect(formatDuration(500)).toBe("500ms");
    expect(formatDuration(1500)).toBe("1.50s");
    expect(formatDuration(65_000)).toBe("1m 5s");
    expect(formatDuration(3_660_000)).toBe("1h 1m");
  });
});

describe("lib/format — formatCurrency", () => {
  it("formats a small amount without compacting", () => {
    const result = formatCurrency({ amount: 42, currency: "EUR" });
    expect(result).toContain("42");
  });

  it("compacts a large amount only when requested", () => {
    const full = formatCurrency({ amount: 125_000, currency: "EUR" });
    const compact = formatCurrency({ amount: 125_000, currency: "EUR" }, { compact: true });
    expect(compact).not.toBe(full);
  });
});

describe("lib/format — formatLisbonDateTime", () => {
  it("renders missing instants as unknown, never as a zero epoch", () => {
    expect(formatLisbonDateTime(null)).toBe(UNKNOWN_DISPLAY);
    expect(formatLisbonDateTime(undefined)).toBe(UNKNOWN_DISPLAY);
  });

  it("formats in Europe/Lisbon (WEST in July)", () => {
    const noonUtc = Date.UTC(2026, 6, 15, 12, 0, 0);
    expect(formatLisbonDateTime(noonUtc)).toContain("13:00");
  });
});
