import { describe, expect, it } from "vitest";

import { gitHubRefEvent, refFromMetadata } from "./events.api";

describe("refFromMetadata", () => {
  it("reads GitHub ref fields from event metadata", () => {
    expect(
      refFromMetadata({
        ref: "feature-x",
        refType: "branch",
        baseRef: "main",
        defaultBranch: "main",
      }),
    ).toEqual({
      ref: "feature-x",
      refType: "branch",
      baseRef: "main",
      defaultBranch: "main",
    });
  });

  it("ignores missing or malformed values", () => {
    expect(refFromMetadata(undefined)).toEqual({});
    expect(refFromMetadata({ ref: 12, refType: "commit" })).toEqual({
      ref: undefined,
      refType: undefined,
      baseRef: undefined,
      defaultBranch: undefined,
    });
  });
});

describe("gitHubRefEvent", () => {
  it("identifies create and delete lifecycle types", () => {
    expect(gitHubRefEvent("create.branch")).toBe("create");
    expect(gitHubRefEvent("delete.tag")).toBe("delete");
    expect(gitHubRefEvent("workflow_run.completed")).toBeNull();
  });
});
