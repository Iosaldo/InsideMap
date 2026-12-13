import { describe, expect, it } from "vitest";

import { formatMetric, isUnknownValue } from "./format";
import { renderHealth, renderRisco } from "./templates";

describe("desconhecido não é zero", () => {
  it("treats null, undefined, NaN and the token unknown as unknown", () => {
    expect(isUnknownValue(null)).toBe(true);
    expect(isUnknownValue(undefined)).toBe(true);
    expect(isUnknownValue(Number.NaN)).toBe(true);
    expect(isUnknownValue("unknown")).toBe(true);
    expect(isUnknownValue("desconhecido")).toBe(true);
    expect(isUnknownValue(0)).toBe(false);
  });

  it("never renders an unknown metric as 0", () => {
    expect(formatMetric(null)).toBe("desconhecido");
    expect(formatMetric(undefined)).toBe("desconhecido");
    expect(formatMetric("unknown")).toBe("desconhecido");
    expect(formatMetric(null)).not.toBe("0");
    expect(formatMetric(0)).toBe("0");
  });

  it("health template does not turn a missing score into 0", () => {
    const text = renderHealth({
      score: null,
      status: "unknown",
      statusLabel: "not enough data",
      unknownReason: "no_events_observed",
    });
    expect(text).toMatch(/desconhecida/i);
    expect(text).toMatch(/pontuação desconhecida/i);
    expect(text).not.toMatch(/pontuação 0/i);
    expect(text).toMatch(/não interpreto valores desconhecidos/i);
  });

  it("risco template cites ids and does not coerce null SLA to 0%", () => {
    const text = renderRisco({
      processes: {
        count: 1,
        processes: [
          {
            id: "prc_checkout",
            name: "Checkout",
            status: "unknown",
            unknownReason: "no_events_observed",
            healthScore: null,
            slaCompliancePct: null,
            errorRatePct: null,
          },
        ],
      },
      signals: { count: 0, signals: [] },
      risks: [
        {
          processId: "prc_checkout",
          parsed: {
            aggregateRisk: null,
            citationHint: 'Cite as "sla-risk v1 (lightgbm)"; always quote the computedAt timestamp.',
          },
        },
      ],
    });
    expect(text).toContain("[prc_checkout]");
    expect(text).toContain("sla-risk v1");
    expect(text).toContain("cumprimento de SLA desconhecido");
    expect(text).toContain("saúde desconhecido");
    expect(text).not.toMatch(/cumprimento de SLA 0%/);
    expect(text).toContain("risco agregado desconhecido");
  });
});
