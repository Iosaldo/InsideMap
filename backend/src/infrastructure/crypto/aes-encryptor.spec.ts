import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { AesEncryptor, plaintextEquals } from "./aes-encryptor";
import { AppConfigService } from "../../config/config.service";

/**
 * The properties that matter here are security properties, so the tests are
 * written as attacks rather than as round-trips: reuse a nonce, flip a bit,
 * swap a key, truncate a field. A round-trip test passes against an
 * implementation that does none of the work.
 */

const KEY = randomBytes(32).toString("base64");

function encryptorWith(key: string | undefined): AesEncryptor {
  return new AesEncryptor(
    new AppConfigService({
      NODE_ENV: "test",
      PERSISTENCE_DRIVER: "memory",
      STREAM_DRIVER: "memory",
      ENCRYPTION_KEY: key,
    }),
  );
}

describe("AesEncryptor", () => {
  const encryptor = encryptorWith(KEY);

  it("returns the original value", () => {
    const secret = "postgresql://user:hunter2@db.internal:5432/orders";
    expect(encryptor.decrypt(encryptor.encrypt(secret))).toBe(secret);
  });

  it("never reuses a nonce, so the same secret encrypts differently every time", () => {
    const first = encryptor.encrypt("same-credential");
    const second = encryptor.encrypt("same-credential");

    expect(first).not.toEqual(second);
    // The nonce is the second field; if these matched, the keystream would be
    // reused and GCM's security would collapse entirely.
    expect(first.split(".")[1]).not.toEqual(second.split(".")[1]);
    expect(encryptor.decrypt(second)).toBe("same-credential");
  });

  it("refuses a ciphertext whose payload was tampered with", () => {
    const original = encryptor.encrypt("do-not-modify");
    const [version, nonce, tag, payload] = original.split(".");

    const flipped = Buffer.from(payload!, "base64");
    flipped[0] = flipped[0]! ^ 0x01;

    expect(() =>
      encryptor.decrypt([version, nonce, tag, flipped.toString("base64")].join(".")),
    ).toThrow();
  });

  it("refuses a ciphertext whose authentication tag was replaced", () => {
    const original = encryptor.encrypt("do-not-modify");
    const [version, nonce, , payload] = original.split(".");

    const forged = randomBytes(16).toString("base64");

    expect(() => encryptor.decrypt([version, nonce, forged, payload].join("."))).toThrow();
  });

  it("refuses a value encrypted under a different key", () => {
    const other = encryptorWith(randomBytes(32).toString("base64"));
    const foreign = other.encrypt("belongs-to-another-deployment");

    expect(() => encryptor.decrypt(foreign)).toThrow();
  });

  it("refuses a malformed value rather than reading past the end of it", () => {
    expect(() => encryptor.decrypt("not-encrypted-at-all")).toThrow(/not in a recognised format/);
    expect(() => encryptor.decrypt("v1.short.short.short")).toThrow(/malformed nonce or tag/);
    // An unknown version must fail rather than be parsed as v1.
    expect(() => encryptor.decrypt(encryptor.encrypt("x").replace(/^v1/, "v2"))).toThrow(
      /not in a recognised format/,
    );
  });

  it("rejects a key that does not decode to 32 bytes, at boot rather than at first use", () => {
    // Environment validation catches this before the encryptor is ever
    // constructed, which is the earliest and cheapest place to catch it: the
    // process refuses to start instead of failing on the first credential
    // somebody tries to store.
    expect(() => encryptorWith(randomBytes(16).toString("base64"))).toThrow(
      /ENCRYPTION_KEY: must be 32 bytes/,
    );
  });

  it("guards the key length itself, independently of environment validation", () => {
    // Defence in depth: the encryptor does not assume its caller validated the
    // key, so a future code path that constructs it directly cannot slip a
    // short key past.
    const config = new AppConfigService({
      NODE_ENV: "test",
      PERSISTENCE_DRIVER: "memory",
      STREAM_DRIVER: "memory",
    });
    const shortKey = randomBytes(16).toString("base64");
    // Bypasses the validated config the same way a direct construction would.
    Object.defineProperty(config, "get", { value: () => shortKey });

    expect(() => new AesEncryptor(config)).toThrow(/exactly 32 bytes/);
  });

  it("still works with no key configured outside production, on an ephemeral one", () => {
    const ephemeral = encryptorWith(undefined);
    expect(ephemeral.decrypt(ephemeral.encrypt("survives-within-the-process"))).toBe(
      "survives-within-the-process",
    );

    // But it is genuinely a different key, so nothing written before a restart
    // can be read after one.
    const afterRestart = encryptorWith(undefined);
    expect(() => afterRestart.decrypt(ephemeral.encrypt("gone"))).toThrow();
  });

  describe("plaintextEquals", () => {
    it("matches the underlying value despite differing ciphertexts", () => {
      expect(plaintextEquals(encryptor, encryptor.encrypt("token-abc"), "token-abc")).toBe(true);
    });

    it("rejects a different value, and a ciphertext it cannot open", () => {
      expect(plaintextEquals(encryptor, encryptor.encrypt("token-abc"), "token-abd")).toBe(false);
      expect(plaintextEquals(encryptor, "v1.garbage.garbage.garbage", "token-abc")).toBe(false);
    });

    it("rejects a value of a different length without throwing", () => {
      // `timingSafeEqual` throws on mismatched lengths; the guard turns that
      // into a plain false rather than an exception the caller has to handle.
      expect(plaintextEquals(encryptor, encryptor.encrypt("short"), "much-longer-value")).toBe(false);
    });
  });
});
