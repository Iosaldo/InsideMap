import { afterAll, describe, expect, it } from "vitest";

import { PasswordService } from "./password.service";

describe("PasswordService", () => {
  const passwords = new PasswordService();

  afterAll(async () => {
    await passwords.onModuleDestroy();
  });

  it("verifies a password against its own hash", async () => {
    const hash = await passwords.hash("correct-horse-battery-staple");
    await expect(passwords.verify("correct-horse-battery-staple", hash)).resolves.toBe(true);
  });

  it("rejects a wrong password", async () => {
    const hash = await passwords.hash("correct-horse-battery-staple");
    await expect(passwords.verify("correct-horse-battery-stapl", hash)).resolves.toBe(false);
  });

  it("salts, so the same password hashes differently every time", async () => {
    const first = await passwords.hash("same-password-twice");
    const second = await passwords.hash("same-password-twice");
    expect(first).not.toEqual(second);
    await expect(passwords.verify("same-password-twice", second)).resolves.toBe(true);
  });

  it("encodes its parameters, so the cost can be raised later", async () => {
    const hash = await passwords.hash("parameterised");
    const [algorithm, cost, blockSize, parallelism] = hash.split("$");

    expect(algorithm).toBe("scrypt");
    expect(Number(cost)).toBeGreaterThanOrEqual(2 ** 15);
    expect(Number(blockSize)).toBe(8);
    expect(Number(parallelism)).toBe(1);
    expect(passwords.needsRehash(hash)).toBe(false);
  });

  it("flags a hash produced with weaker parameters for rehashing", () => {
    expect(passwords.needsRehash("scrypt$1024$8$1$c2FsdA$ZGlnZXN0")).toBe(true);
  });

  it("treats a corrupt stored hash as a failed verification rather than an error", async () => {
    // Fail closed: a broken row must look like a wrong password, not like a 500
    // that confirms the account exists.
    for (const corrupt of ["", "nonsense", "scrypt$8$1$c2FsdA", "argon2$1$1$1$c2FsdA$ZA"]) {
      await expect(passwords.verify("anything", corrupt)).resolves.toBe(false);
    }
  });

  it("refuses absurd stored parameters instead of allocating for them", async () => {
    // A corrupted cost must not become a memory-exhaustion primitive.
    const hostile = `scrypt$${2 ** 24}$8$1$c2FsdA$ZGlnZXN0`;
    await expect(passwords.verify("anything", hostile)).resolves.toBe(false);
  });

  it("normalises unicode, so the same password typed on two devices verifies", async () => {
    // U+00E9 and U+0065 U+0301 render identically and are typed identically.
    const hash = await passwords.hash("café-password-1");
    await expect(passwords.verify("café-password-1", hash)).resolves.toBe(true);
  });
});
