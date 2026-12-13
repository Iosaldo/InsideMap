import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ActorBadge } from "./actor-badge";

describe("ActorBadge", () => {
  it("labels each actor type without treating missing as human", () => {
    const { rerender } = render(<ActorBadge actorType="ai_agent" />);
    expect(screen.getByText("AI agent")).toBeInTheDocument();

    rerender(<ActorBadge actorType="human" />);
    expect(screen.getByText("Human")).toBeInTheDocument();

    rerender(<ActorBadge actorType="automation" />);
    expect(screen.getByText("Automation")).toBeInTheDocument();

    rerender(<ActorBadge actorType={undefined} />);
    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });
});
