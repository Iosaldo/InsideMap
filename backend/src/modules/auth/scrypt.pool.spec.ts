import { describe, expect, it } from "vitest";

import { scryptWorkerCount } from "./scrypt.pool";

describe("scryptWorkerCount", () => {
  it("caps an explicit size at 16", () => {
    expect(() => scryptWorkerCount({ PASSWORD_SCRYPT_WORKERS: "32" })).toThrow(/1 to 16/);
  });

  it("accepts a value in range", () => {
    expect(scryptWorkerCount({ PASSWORD_SCRYPT_WORKERS: "2" })).toBe(2);
  });

  it("defaults to at most 4 when unset", () => {
    expect(scryptWorkerCount({})).toBeLessThanOrEqual(4);
    expect(scryptWorkerCount({})).toBeGreaterThanOrEqual(1);
  });
});
