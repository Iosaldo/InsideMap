import { describe, expect, it } from "vitest";

import { canonicalizeCidrs, ipAllowed, normalizeClientIp, parseCidr } from "./cidrs";

describe("parseCidr", () => {
  it("treats a bare IPv4 address as /32", () => {
    expect(parseCidr("203.0.113.4")).toEqual({ address: "203.0.113.4", prefix: 32, family: 4 });
  });

  it("rejects a prefix that does not fit the family", () => {
    expect(parseCidr("10.0.0.0/33")).toBeNull();
    expect(parseCidr("not-an-ip")).toBeNull();
  });
});

describe("ipAllowed", () => {
  it("allows every address when the list is empty", () => {
    expect(ipAllowed("8.8.8.8", [])).toBe(true);
    expect(ipAllowed(null, [])).toBe(true);
  });

  it("matches an office range and refuses the rest", () => {
    const office = ["10.0.0.0/8", "192.0.2.1"];
    expect(ipAllowed("10.4.5.6", office)).toBe(true);
    expect(ipAllowed("192.0.2.1", office)).toBe(true);
    expect(ipAllowed("198.51.100.1", office)).toBe(false);
    expect(ipAllowed(null, office)).toBe(false);
  });

  it("treats IPv4-mapped IPv6 as the v4 address", () => {
    expect(normalizeClientIp("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(ipAllowed("::ffff:10.1.2.3", ["10.0.0.0/8"])).toBe(true);
  });
});

describe("canonicalizeCidrs", () => {
  it("returns null when any entry is malformed", () => {
    expect(canonicalizeCidrs(["10.0.0.0/8", "nope"])).toBeNull();
  });

  it("normalises bare addresses", () => {
    expect(canonicalizeCidrs(["127.0.0.1"])).toEqual(["127.0.0.1/32"]);
  });
});
