import { describe, expect, it } from "vitest";

import { ConnectorError } from "./connector";
import { assertPostgresHost } from "./postgres.host";

describe("assertPostgresHost", () => {
  const denyPrivate = { allowPrivate: false, allowLoopback: false };
  const allowPrivate = { allowPrivate: true, allowLoopback: false };

  it("refuses the cloud metadata address", async () => {
    await expect(assertPostgresHost("169.254.169.254", allowPrivate)).rejects.toBeInstanceOf(
      ConnectorError,
    );
  });

  it("refuses RFC1918 when private destinations are not allowed", async () => {
    await expect(assertPostgresHost("10.0.0.8", denyPrivate)).rejects.toBeInstanceOf(ConnectorError);
  });

  it("allows RFC1918 when the self-host flag is on", async () => {
    await expect(assertPostgresHost("10.0.0.8", allowPrivate)).resolves.toBeUndefined();
  });

  it("allows a public address", async () => {
    await expect(assertPostgresHost("8.8.8.8", denyPrivate)).resolves.toBeUndefined();
  });
});
