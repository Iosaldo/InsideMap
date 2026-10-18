import { describe, expect, it } from "vitest";

import { AppError } from "../../common/errors/app-error";
import { assertPublicHttpsUrl, isBlockedAddress, type DnsLookup } from "./ssrf";

/**
 * Deny cases only. These prove the resolver will not let the process fetch an
 * address it must not; they are not a recipe for reaching one.
 */

function lookupOf(address: string, family = 4): DnsLookup {
  return async () => [{ address, family }];
}

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.5",
    "192.168.1.10",
    "172.16.0.1",
    "172.31.255.1",
    "169.254.169.254",
    "0.0.0.0",
    "100.64.1.1",
    "::1",
    "fc00::1",
    "fd12:3456:789a::1",
    "fe80::1",
    "fd00:ec2::254",
    "::ffff:127.0.0.1",
    "::ffff:10.1.2.3",
  ])("blocks %s", (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"])("allows %s", (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe("assertPublicHttpsUrl", () => {
  it("refuses plaintext http", async () => {
    await expect(assertPublicHttpsUrl("http://hooks.example.com/x")).rejects.toMatchObject({
      code: "validation_failed",
    } satisfies Partial<AppError>);
  });

  it("refuses loopback hostnames without asking DNS", async () => {
    await expect(assertPublicHttpsUrl("https://localhost/x")).rejects.toBeInstanceOf(AppError);
    await expect(assertPublicHttpsUrl("https://127.0.0.1/x")).rejects.toBeInstanceOf(AppError);
    await expect(assertPublicHttpsUrl("https://[::1]/x")).rejects.toBeInstanceOf(AppError);
  });

  it("refuses RFC1918 and link-local literals", async () => {
    await expect(assertPublicHttpsUrl("https://10.0.0.5/x")).rejects.toBeInstanceOf(AppError);
    await expect(assertPublicHttpsUrl("https://192.168.1.10/x")).rejects.toBeInstanceOf(AppError);
    await expect(assertPublicHttpsUrl("https://169.254.169.254/latest/meta-data")).rejects.toBeInstanceOf(
      AppError,
    );
  });

  it("refuses metadata.google.internal even when DNS answers with a public-looking name's private address", async () => {
    await expect(
      assertPublicHttpsUrl("https://metadata.google.internal/", lookupOf("169.254.169.254")),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("refuses a public hostname that resolves to a private address", async () => {
    await expect(
      assertPublicHttpsUrl("https://hooks.example.com/insidemap", lookupOf("10.0.0.8")),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("allows a hostname that resolves only to a public address", async () => {
    await expect(
      assertPublicHttpsUrl("https://hooks.example.com/insidemap", lookupOf("8.8.8.8")),
    ).resolves.toBeUndefined();
  });
});
