import { describe, expect, it } from "vitest";

import { MemoryOAuthNonceStore } from "./memory-oauth-nonce.store";

describe("MemoryOAuthNonceStore", () => {
  it("consumes a reserved nonce once", async () => {
    const now = 1_000;
    const store = new MemoryOAuthNonceStore({ now: () => now });

    expect(await store.reserve("n1", 10_000)).toBe(true);
    expect(await store.reserve("n1", 10_000)).toBe(false);
    expect(await store.consume("n1")).toBe(true);
    expect(await store.consume("n1")).toBe(false);
  });

  it("treats an expired nonce as missing", async () => {
    let now = 1_000;
    const store = new MemoryOAuthNonceStore({ now: () => now });

    expect(await store.reserve("n1", 10)).toBe(true);
    now = 1_020;
    expect(await store.consume("n1")).toBe(false);
  });
});
