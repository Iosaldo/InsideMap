import { describe, expect, it } from "vitest";

import { ApiKeyService } from "./api-key.service";

const service = new ApiKeyService();

describe("ApiKeyService", () => {
  it("issues a key that it can itself parse and verify", () => {
    const issued = service.issue();

    expect(service.parsePrefix(issued.plaintext)).toBe(issued.prefix);
    expect(service.verify(issued.plaintext, issued.hash)).toBe(true);
  });

  it("parses keys whose secret contains the separator character", () => {
    // Regression: secrets are base64url, an alphabet that includes `_`. Parsing
    // by splitting on every `_` rejected roughly a third of issued keys, which
    // presented as intermittent 401s depending on the random bytes drawn.
    const withUnderscore = "iok_aabbccddeeff_abc_def_ghi";

    expect(service.parsePrefix(withUnderscore)).toBe("aabbccddeeff");
  });

  it("parses every key it issues, across many draws", () => {
    // The original bug appeared in ~1 of 3 keys, so a single sample would pass
    // by luck. This asserts the property over enough draws to catch it.
    for (let i = 0; i < 300; i += 1) {
      const issued = service.issue();
      expect(service.parsePrefix(issued.plaintext)).toBe(issued.prefix);
    }
  });

  it("rejects malformed keys without throwing", () => {
    for (const candidate of [
      "",
      "nonsense",
      "iok_short_secret",
      "wrong_aabbccddeeff_secret",
      "iok_aabbccddeeff_",
    ]) {
      expect(service.parsePrefix(candidate)).toBeNull();
    }
  });

  it("rejects a key whose secret is wrong even when the prefix is right", () => {
    const issued = service.issue();
    const tampered = `${issued.plaintext}x`;

    expect(service.parsePrefix(tampered)).toBe(issued.prefix);
    expect(service.verify(tampered, issued.hash)).toBe(false);
  });

  it("never returns the plaintext from a hash", () => {
    const issued = service.issue();
    expect(issued.hash).not.toContain(issued.plaintext);
    expect(issued.hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
