import { describe, expect, it } from "vitest";

import { sameSettings, toRows, toSettings } from "./integration-config-dialog";

/**
 * The settings editor edits everything as text, which is the one place this can
 * quietly corrupt data: a form nobody touched must come back out holding exactly
 * what went in, or opening and saving would rewrite every number as a string.
 */
describe("settings round trip", () => {
  it("returns non-string values as the types they went in as", () => {
    const settings = { environment: "production", retries: 3, verbose: true };

    expect(toSettings(toRows(settings))).toEqual(settings);
    expect(sameSettings(toSettings(toRows(settings)), settings)).toBe(true);
  });

  it("drops half-typed rows and trims keys", () => {
    expect(
      toSettings([
        { key: "  region  ", value: "eu-west-1" },
        { key: "", value: "orphaned" },
      ]),
    ).toEqual({ region: "eu-west-1" });
  });

  it("sees an added, removed or changed setting as a change", () => {
    const stored = { region: "eu-west-1" };

    expect(sameSettings({ region: "us-east-1" }, stored)).toBe(false);
    expect(sameSettings({ region: "eu-west-1", team: "platform" }, stored)).toBe(false);
    expect(sameSettings({}, stored)).toBe(false);
    // A value that only looks the same is not the same: "3" and 3 both round
    // trip, so the comparison has to be typed too.
    expect(sameSettings({ count: 3 }, { count: "3" })).toBe(false);
  });
});
