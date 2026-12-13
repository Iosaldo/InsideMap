import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { GitHubRefBadge } from "./github-ref-badge";

describe("GitHubRefBadge", () => {
  it("labels an ordinary branch", () => {
    render(<GitHubRefBadge refName="main" refType="branch" />);
    expect(screen.getByTitle("GitHub branch: main")).toHaveTextContent("main");
  });

  it("labels a branch create distinctly", () => {
    render(<GitHubRefBadge refName="feature-x" refType="branch" eventType="create.branch" />);
    expect(screen.getByTitle("GitHub branch created: feature-x")).toHaveTextContent("feature-x created");
  });

  it("labels a branch delete distinctly", () => {
    render(<GitHubRefBadge refName="old" refType="branch" eventType="delete.branch" />);
    expect(screen.getByTitle("GitHub branch deleted: old")).toHaveTextContent("old deleted");
  });
});
