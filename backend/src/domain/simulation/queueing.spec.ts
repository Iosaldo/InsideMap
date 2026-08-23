import { describe, expect, it } from "vitest";

import {
  assumptionsFor,
  canProject,
  confidenceFor,
  HIGH_UTILISATION,
  MIN_SAMPLE_SIZE,
  project,
  verdictFor,
  type Baseline,
  type Scenario,
} from "./queueing";

/**
 * The model is only worth having if it is honest about its own limits, so most
 * of these tests are about refusal and uncertainty rather than about arithmetic.
 * A projection engine that always produces a confident-looking number is worse
 * than none: it is wrong in exactly the situations an operator most needs it to
 * say so.
 */

function baseline(overrides: Partial<Baseline> = {}): Baseline {
  return {
    arrivalRatePerSecond: 2,
    serviceTimeMs: 200,
    sampleSize: 500,
    serviceTimeStdDevMs: 40,
    ...overrides,
  };
}

function scenario(overrides: Partial<Scenario> = {}): Scenario {
  return { trafficMultiplier: 1, capacityMultiplier: 1, latencyReductionMs: 0, ...overrides };
}

describe("refusing to project", () => {
  it("refuses when nothing has been observed", () => {
    const refusal = canProject(null);

    expect(refusal.canProject).toBe(false);
    if (!refusal.canProject) expect(refusal.reason).toBe("no_observed_baseline");
  });

  it("refuses an empty sample", () => {
    const refusal = canProject(baseline({ sampleSize: 0 }));

    expect(refusal.canProject).toBe(false);
    if (!refusal.canProject) expect(refusal.reason).toBe("no_observed_baseline");
  });

  it("refuses a sample too thin to mean anything", () => {
    const refusal = canProject(baseline({ sampleSize: MIN_SAMPLE_SIZE - 1 }));

    expect(refusal.canProject).toBe(false);
    // Distinct from "nothing observed": the operator can act on this by waiting.
    if (!refusal.canProject) expect(refusal.reason).toBe("sample_too_small");
  });

  it("accepts a sample at the threshold", () => {
    expect(canProject(baseline({ sampleSize: MIN_SAMPLE_SIZE })).canProject).toBe(true);
  });
});

describe("projecting", () => {
  it("reproduces the queueing formula at the observed point", () => {
    // rho = 2 req/s x 0.2s = 0.4; W = 1/(5 - 2) = 333ms.
    const projection = project(baseline(), scenario());

    expect(projection.utilisation).toBeCloseTo(0.4, 5);
    expect(projection.responseTimeMs).toBeCloseTo(1000 / 3, 3);
    expect(projection.unstable).toBe(false);
  });

  it("shows the non-linearity that makes simulating worthwhile", () => {
    const atOne = project(baseline(), scenario({ trafficMultiplier: 1 }));
    const atTwo = project(baseline(), scenario({ trafficMultiplier: 2 }));

    // Doubling traffic does not double response time — it more than doubles it,
    // and that is the whole reason a linear extrapolation is not good enough.
    const ratio = atTwo.responseTimeMs! / atOne.responseTimeMs!;
    expect(ratio).toBeGreaterThan(2);
  });

  it("reports instability instead of a large number when the queue saturates", () => {
    const projection = project(baseline(), scenario({ trafficMultiplier: 3 }));

    expect(projection.unstable).toBe(true);
    expect(projection.utilisation).toBeGreaterThanOrEqual(1);
    // A finite figure here would render as a bad-but-survivable latency for a
    // system that never reaches steady state at all.
    expect(projection.responseTimeMs).toBeNull();
    expect(projection.uncertaintyMs).toBeNull();
  });

  it("does not clamp utilisation, because the overshoot is the finding", () => {
    const projection = project(baseline(), scenario({ trafficMultiplier: 4 }));
    expect(projection.utilisation).toBeGreaterThan(1);
  });

  it("models added capacity as reduced utilisation", () => {
    const projection = project(baseline(), scenario({ capacityMultiplier: 2 }));

    expect(projection.utilisation).toBeCloseTo(0.2, 5);
    expect(projection.responseTimeMs!).toBeLessThan(project(baseline(), scenario()).responseTimeMs!);
  });
});

describe("uncertainty", () => {
  it("is always present on a stable projection", () => {
    const projection = project(baseline(), scenario());
    expect(projection.uncertaintyMs).not.toBeNull();
    expect(projection.uncertaintyMs!).toBeGreaterThan(0);
  });

  it("widens as the sample thins", () => {
    const thin = project(baseline({ sampleSize: 40 }), scenario());
    const thick = project(baseline({ sampleSize: 5_000 }), scenario());

    expect(fraction(thin)).toBeGreaterThan(fraction(thick));
  });

  it("widens as the scenario extrapolates further from what was observed", () => {
    const near = project(baseline(), scenario({ trafficMultiplier: 1.1 }));
    const far = project(baseline(), scenario({ trafficMultiplier: 2.4 }));

    expect(fraction(far)).toBeGreaterThan(fraction(near));
  });

  it("widens sharply as the queue approaches saturation", () => {
    const calm = project(baseline({ arrivalRatePerSecond: 1 }), scenario());
    const strained = project(baseline({ arrivalRatePerSecond: 4.6 }), scenario());

    expect(strained.utilisation).toBeGreaterThan(HIGH_UTILISATION);
    expect(fraction(strained)).toBeGreaterThan(fraction(calm));
  });
});

describe("confidence", () => {
  it("falls with a thin sample", () => {
    const thin = withConfidence(baseline({ sampleSize: 40 }), scenario());
    const thick = withConfidence(baseline({ sampleSize: 5_000 }), scenario());

    expect(thick).toBeGreaterThan(thin);
  });

  it("falls as the scenario extrapolates", () => {
    expect(withConfidence(baseline(), scenario({ trafficMultiplier: 1 }))).toBeGreaterThan(
      withConfidence(baseline(), scenario({ trafficMultiplier: 3.5 })),
    );
  });

  it("never reaches certainty", () => {
    const best = withConfidence(baseline({ sampleSize: 1_000_000, serviceTimeStdDevMs: 1 }), scenario());
    expect(best).toBeLessThan(1);
  });
});

describe("assumptions", () => {
  it("always names the model and the sample it rests on", () => {
    const stated = assumptionsFor(baseline(), scenario());

    expect(stated.join(" ")).toContain("M/M/1");
    expect(stated.join(" ")).toContain("500 observed events");
    // Silence about what is not modelled is how a projection gets read as a
    // measurement.
    expect(stated.join(" ")).toContain("dependencies");
  });

  it("names the scenario's own assumptions when levers are moved", () => {
    const stated = assumptionsFor(baseline(), scenario({ trafficMultiplier: 2, capacityMultiplier: 2 }));

    expect(stated.join(" ")).toContain("Traffic is assumed to scale uniformly by 2×");
    expect(stated.join(" ")).toContain("coordination overhead");
  });
});

describe("verdict", () => {
  it("refuses to claim a change smaller than its own uncertainty", () => {
    const projection = project(baseline(), scenario({ trafficMultiplier: 1.02 }));
    const { level, verdict } = verdictFor(projection, projection.responseTimeMs! * 1.0);

    expect(level).toBe("mixed");
    expect(verdict).toContain("cannot be distinguished");
  });

  it("reports saturation as a capacity limit, not as a latency", () => {
    const projection = project(baseline(), scenario({ trafficMultiplier: 3 }));
    const { level, verdict } = verdictFor(projection, 333);

    expect(level).toBe("unfavourable");
    expect(verdict).toContain("not as a predicted latency");
  });

  it("hedges a favourable result with its band", () => {
    const projection = project(baseline(), scenario({ capacityMultiplier: 2 }));
    const { level, verdict } = verdictFor(projection, 333);

    expect(level).toBe("favourable");
    expect(verdict).toContain("±");
    expect(verdict).toContain("projects");
  });

  it("flags a rise near saturation as unfavourable rather than merely mixed", () => {
    const strained = project(baseline({ arrivalRatePerSecond: 4.3 }), scenario({ trafficMultiplier: 1.05 }));
    const { level } = verdictFor(strained, 400);

    expect(strained.utilisation).toBeGreaterThan(HIGH_UTILISATION);
    expect(level).toBe("unfavourable");
  });
});

/** Uncertainty as a fraction of the projected value, for comparing bands. */
function fraction(projection: ReturnType<typeof project>): number {
  return projection.uncertaintyMs! / projection.responseTimeMs!;
}

function withConfidence(base: Baseline, scen: Scenario): number {
  return confidenceFor(base, scen, project(base, scen));
}
