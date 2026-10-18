import { afterEach, describe, expect, it, vi } from "vitest";

import { GitHubConnector } from "./github.connector";
import { ConnectorError } from "./connector";

describe("GitHubConnector", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("throws ConnectorError with Retry-After on 429", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response("rate limited", {
          status: 429,
          headers: { "Retry-After": "12" },
        }),
    );

    const connector = new GitHubConnector();
    const error = await connector
      .listResources({
        organizationId: "org",
        integrationId: "int",
        accessToken: "gho_test",
        secret: "gho_test",
        resources: [],
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConnectorError);
    expect(error).toMatchObject({ status: 429, retryAfterMs: 12_000 });
  });
});
