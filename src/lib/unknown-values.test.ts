import { describe, expect, it } from "vitest";

import { healthToStatus } from "@/lib/constants";
import {
  UNKNOWN_DISPLAY,
  formatDuration,
  formatMetric,
  formatNumber,
  formatPercent,
} from "@/lib/format";

/**
 * Unknown is never zero.
 *
 * This is the product's own premise turned on its own interface. InsideMap
 * exists to tell an operator when a system has stopped reporting; a console that
 * renders "no data" as `0`, `0%` or `healthy` commits exactly the failure it is
 * sold to detect — and does so on every screen at once.
 *
 * The formatters are the single choke point through which every measured value
 * reaches the DOM, so this is where the invariant is worth pinning down.
 */

describe("an absent measurement renders as absent", () => {
  it.each([null, undefined])("formatNumber(%s)", (value) => {
    expect(formatNumber(value)).toBe(UNKNOWN_DISPLAY);
  });

  it.each([null, undefined])("formatPercent(%s)", (value) => {
    expect(formatPercent(value)).toBe(UNKNOWN_DISPLAY);
    // Emphatically not "0%", which reads as a measured zero — a process with a
    // 0% error rate and one nobody is watching are opposite situations.
    expect(formatPercent(value)).not.toBe("0.0%");
  });

  it.each([null, undefined])("formatDuration(%s)", (value) => {
    expect(formatDuration(value)).toBe(UNKNOWN_DISPLAY);
  });

  it.each([null, undefined])("formatMetric(%s)", (value) => {
    expect(formatMetric(value, "ms")).toBe(UNKNOWN_DISPLAY);
    expect(formatMetric(value, "percent")).toBe(UNKNOWN_DISPLAY);
    expect(formatMetric(value, "count")).toBe(UNKNOWN_DISPLAY);
  });
});

describe("a real zero still renders as zero", () => {
  it("does not swallow a measured zero", () => {
    // The other half of the invariant. A process that genuinely handled no
    // failures must show 0, not an em dash — hiding a real measurement is the
    // mirror-image mistake.
    expect(formatNumber(0)).toBe("0");
    expect(formatPercent(0)).toBe("0.0%");
    // Sub-millisecond durations render in microseconds, so a measured zero is
    // "0µs" — a real reading either way, and not the em dash.
    expect(formatDuration(0)).toBe("0µs");
    expect(formatDuration(0)).not.toBe(UNKNOWN_DISPLAY);
  });
});

describe("health status", () => {
  it.each([null, undefined])("treats %s as unknown, never as critical", (score) => {
    // Falling through to a numeric band would put every unmeasured process in
    // the red, which reads as "these are failing" rather than "these are not
    // being watched" — and sends an operator to fix the wrong thing.
    expect(healthToStatus(score)).toBe("unknown");
  });

  it("still bands a real score", () => {
    expect(healthToStatus(95)).toBe("normal");
    expect(healthToStatus(0)).toBe("critical");
  });

  it("treats a non-finite score as unknown rather than banding it", () => {
    expect(healthToStatus(Number.NaN)).toBe("unknown");
    expect(healthToStatus(Number.POSITIVE_INFINITY)).toBe("unknown");
  });
});
