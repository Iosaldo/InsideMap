import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AiImpactPanel } from "./ai-impact-panel";
import type { AiImpactSnapshot } from "@/types/ai-change";

const snapshot: AiImpactSnapshot = {
  window: { from: 0, to: 1, reworkWindowDays: 14 },
  coverage: { classified: 2, unknown: 3, total: 5, classifiedPct: 0.4 },
  steps: [
    {
      step: "commit",
      counts: { human: 1, ai_agent: 1, automation: 0, unknown: 3, classified: 2, total: 5 },
      aiPct: 0.5,
      humanPct: 0.5,
      automationPct: 0,
    },
  ],
  rework: {
    ai_agent: null,
    human: null,
    unknown: { actorType: "unknown", merged: 0, reverted: 0, followUpFixes: 0, rate: null },
    comparisonHidden: true,
    minSample: 10,
  },
};

describe("AiImpactPanel", () => {
  it("keeps unknown separate and hides the comparison below the sample floor", () => {
    render(<AiImpactPanel snapshot={snapshot} />);
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    expect(screen.getByText("kept separate, never zeroed")).toBeInTheDocument();
    expect(screen.getByText(/hidden until each side has at least 10/)).toBeInTheDocument();
  });
});
