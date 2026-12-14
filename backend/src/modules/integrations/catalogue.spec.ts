import { describe, expect, it } from "vitest";

import { CATALOGUE } from "./catalogue";

describe("catalogue operator docs", () => {
  it("covers every vendor with setup, events and stores", () => {
    expect(CATALOGUE.length).toBe(10);

    for (const entry of CATALOGUE) {
      expect(entry.docs.setup.length).toBeGreaterThanOrEqual(1);
      expect(entry.docs.events.trim().length).toBeGreaterThan(0);
      expect(entry.docs.stores.trim().length).toBeGreaterThan(0);
      for (const step of entry.docs.setup) {
        expect(step.trim().length).toBeGreaterThan(0);
      }
    }
  });
});
