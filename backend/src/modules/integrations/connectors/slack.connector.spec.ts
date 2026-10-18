import { afterEach, describe, expect, it, vi } from "vitest";

import { SlackConnector } from "./slack.connector";
import { ConnectorError } from "./connector";

describe("SlackConnector", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("authorizes without PKCE so Slack treats the client as a web bot install", () => {
    const url = new SlackConnector().authorizeUrl({
      clientId: "id",
      redirectUri: "http://localhost:4000/api/v1/integrations/oauth/slack/callback",
      state: "state",
      scopes: "channels:read,channels:history",
      codeChallenge: "challenge",
    });

    expect(url).not.toContain("code_challenge");
    expect(url).toContain(encodeURIComponent("http://localhost:4000/api/v1/integrations/oauth/slack/callback"));
  });

  it("refuses a redirect Slack would treat as a native URI", () => {
    expect(() =>
      new SlackConnector().authorizeUrl({
        clientId: "id",
        redirectUri: "localhost:4000/api/v1/integrations/oauth/slack/callback",
        state: "state",
        scopes: "channels:read",
        codeChallenge: "challenge",
      }),
    ).toThrow(/http\(s\) redirect URI/);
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

    const connector = new SlackConnector();
    const error = await connector
      .listResources({
        organizationId: "org",
        integrationId: "int",
        accessToken: "xoxb-test",
        secret: "xoxb-test",
        resources: [],
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConnectorError);
    expect(error).toMatchObject({ status: 429, retryAfterMs: 12_000 });
  });

  it("lists public and private channels, skipping archived ones", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            channels: [
              { id: "C1", name: "ops", is_private: false, is_archived: false, purpose: { value: "On-call" } },
              { id: "C2", name: "old", is_private: false, is_archived: true },
              { id: "G1", name: "secret", is_private: true, is_archived: false },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );

    const connector = new SlackConnector();
    const resources = await connector.listResources({
      organizationId: "org",
      integrationId: "int",
      accessToken: "xoxb-test",
      secret: "xoxb-test",
      resources: [],
    });

    expect(resources).toEqual([
      { id: "C1", label: "#ops", description: "On-call", private: false, type: "channel" },
      { id: "G1", label: "#secret", description: "", private: true, type: "channel" },
    ]);
  });
});
