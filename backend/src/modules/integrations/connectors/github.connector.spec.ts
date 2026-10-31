import { afterEach, describe, expect, it, vi } from "vitest";

import { GITHUB_SUBSCRIBED_EVENTS, GitHubConnector } from "./github.connector";
import { ConnectorError } from "./connector";

describe("GITHUB_SUBSCRIBED_EVENTS", () => {
  it("includes pull_request_review so human approvals can be observed", () => {
    expect(GITHUB_SUBSCRIBED_EVENTS).toContain("pull_request_review");
    expect(GITHUB_SUBSCRIBED_EVENTS).toEqual(
      expect.arrayContaining(["push", "pull_request", "workflow_run", "check_run", "deployment_status"]),
    );
  });

  it("includes create and delete so branch lifecycle can be observed", () => {
    expect(GITHUB_SUBSCRIBED_EVENTS).toContain("create");
    expect(GITHUB_SUBSCRIBED_EVENTS).toContain("delete");
  });
});

describe("GitHubConnector", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("patches an existing hook's events when GitHub reports 422", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method === "POST") return new Response("already exists", { status: 422 });
      if (method === "GET") {
        return new Response(
          JSON.stringify([{ id: 99, config: { url: "https://example.test/hook" } }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { events?: string[] };
        expect(body.events).toContain("pull_request_review");
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("no", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const connector = new GitHubConnector();
    const result = await connector.subscribe({
      accessToken: "gho_test",
      resourceId: "acme/api",
      deliveryUrl: "https://example.test/hook",
      secret: "s",
    });
    expect(result.subscriptionId).toBe("99");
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

  it("subscribes to create and delete as well as the CI events", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ id: 17 }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    });

    const subscription = await new GitHubConnector().subscribe({
      accessToken: "gho_test",
      resourceId: "acme/api",
      deliveryUrl: "https://example.test/webhooks/github/abc",
      secret: "s3cret",
    });

    expect(subscription).toEqual({ subscriptionId: "17" });
    expect(bodies[0]).toMatchObject({
      events: [
        "push",
        "pull_request",
        "pull_request_review",
        "workflow_run",
        "check_run",
        "deployment_status",
        "create",
        "delete",
      ],
    });
    expect(GITHUB_SUBSCRIBED_EVENTS).toContain("create");
    expect(GITHUB_SUBSCRIBED_EVENTS).toContain("delete");
  });

  it("PATCHes the event list on an existing webhook", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    });

    await new GitHubConnector().syncSubscription({
      accessToken: "gho_test",
      resourceId: "acme/api",
      subscriptionId: "42",
    });

    expect(calls).toEqual([
      {
        url: "https://api.github.com/repos/acme/api/hooks/42",
        method: "PATCH",
        body: { events: [...GITHUB_SUBSCRIBED_EVENTS], active: true },
      },
    ]);
  });

  it("updates an existing hook when GitHub reports it already exists", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const href = String(url);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${href}`);

      if (method === "POST") {
        return new Response(JSON.stringify({ message: "Validation Failed" }), {
          status: 422,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "GET") {
        return new Response(
          JSON.stringify([
            { id: 9, config: { url: "https://example.test/webhooks/github/abc" } },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const subscription = await new GitHubConnector().subscribe({
      accessToken: "gho_test",
      resourceId: "acme/api",
      deliveryUrl: "https://example.test/webhooks/github/abc",
      secret: "s3cret",
    });

    expect(subscription).toEqual({ subscriptionId: "9" });
    expect(calls.some((call) => call.startsWith("PATCH "))).toBe(true);
  });
});
