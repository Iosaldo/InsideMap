import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createHarness, type Harness } from "./harness";

vi.mock("node:dns/promises", () => ({
  lookup: async (hostname: string) => {
    const host = hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost")) {
      return [{ address: "127.0.0.1", family: 4 }];
    }
    return [{ address: "8.8.8.8", family: 4 }];
  },
}));

/**
 * Signals leaving InsideMap.
 *
 * Detection has always written signals and told nobody: the bell icon read a
 * table nothing wrote, and `webhook_endpoints` carried delivery counters nothing
 * could increment. These cover the two paths out — an in-app notification and an
 * outbound POST — and, as much as either, the things that must NOT happen: no
 * secret in a body, no delivery to an internal address, no retrying an endpoint
 * that has made up its mind.
 */

const BASE = "/api/v1";

let harness: Harness;

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["events:write", "events:read", "integrations:read", "integrations:write"],
    plan: "starter",
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await harness.close();
});

async function tokenFor(role: string): Promise<string> {
  const person = await harness.createUser({ role });
  const session = await harness.signIn(person.email, person.password);
  return session.accessToken;
}

/** Captures what would have gone over the network. */
function captureFetch(responder: () => Response) {
  const calls: Array<{
    url: string;
    body: unknown;
    headers: Record<string, string>;
    redirect?: RequestInit["redirect"];
  }> = [];

  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(url),
      body: JSON.parse(String(init?.body ?? "{}")),
      headers: (init?.headers ?? {}) as Record<string, string>,
      redirect: init?.redirect,
    });
    return responder();
  });

  return calls;
}

function register(token: string, body: Record<string, unknown>) {
  return request(harness.app.getHttpServer())
    .post(`${BASE}/webhooks`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);
}

describe("registering a destination", () => {
  it("returns a signing secret for a generic receiver, and never again", async () => {
    const token = await tokenFor("admin");

    const created = await register(token, {
      url: "https://hooks.example.com/insidemap",
      format: "generic",
    }).expect(201);

    expect(created.body.data.signingSecret).toBeTruthy();
    expect(created.body.data.url).toBe("https://hooks.example.com/insidemap");
    expect(created.body.data.webhook.url).toBeUndefined();
    expect(created.body.data.webhook.urlHost).toBe("hooks.example.com");

    const listed = await request(harness.app.getHttpServer())
      .get(`${BASE}/webhooks`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const body = JSON.stringify(listed.body);
    expect(body).not.toContain(created.body.data.signingSecret);
    expect(body).not.toContain("secret");
    expect(body).not.toContain("hooks.example.com/insidemap");
    expect(listed.body.data[0].urlHost).toBe("hooks.example.com");
    expect(listed.body.data[0].url).toBeUndefined();
  });

  it("mints no secret for Slack, whose URL is itself the credential", async () => {
    const token = await tokenFor("admin");

    const created = await register(token, {
      url: "https://hooks.slack.com/services/T000/B000/xxxx",
      format: "slack",
    }).expect(201);

    expect(created.body.data.signingSecret).toBeNull();
    expect(created.body.data.url).toContain("hooks.slack.com/services");
    expect(created.body.data.webhook.url).toBeUndefined();

    const listed = await request(harness.app.getHttpServer())
      .get(`${BASE}/webhooks`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(JSON.stringify(listed.body)).not.toContain("hooks.slack.com/services/");
    expect(listed.body.data[0].urlHost).toBe("hooks.slack.com");
  });

  it("refuses a destination the platform must not be pointed at", async () => {
    const token = await tokenFor("admin");

    // Plaintext would put a signal summary on the wire.
    await register(token, { url: "http://hooks.example.com/x", format: "generic" }).expect(400);

    // Server-side request forgery: the platform would be delivering to itself.
    for (const url of [
      "https://localhost/x",
      "https://127.0.0.1/x",
      "https://10.0.0.5/x",
      "https://192.168.1.10/x",
      "https://169.254.169.254/latest/meta-data",
    ]) {
      await register(token, { url, format: "generic" }).expect(400);
    }
  });

  it("refuses a caller without permission", async () => {
    const token = await tokenFor("viewer");
    await register(token, { url: "https://hooks.example.com/x", format: "generic" }).expect(403);
  });

  it("pauses and resumes, and refuses to let a caller claim `failing`", async () => {
    const token = await tokenFor("admin");
    const created = await register(token, {
      url: "https://hooks.example.com/x",
      format: "generic",
    }).expect(201);

    const id = created.body.data.webhook.id;

    const paused = await request(harness.app.getHttpServer())
      .patch(`${BASE}/webhooks/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ state: "paused" })
      .expect(200);

    expect(paused.body.data.state).toBe("paused");

    // `failing` records what happened; letting a client assert it would make it
    // a claim instead of an observation.
    await request(harness.app.getHttpServer())
      .patch(`${BASE}/webhooks/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ state: "failing" })
      .expect(400);

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/webhooks/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(204);
  });
});

describe("delivering a raised signal", () => {
  /**
   * Drives detection to raise one CI signal.
   *
   * Twelve passing runs warm the error-rate baseline, then ten failing ones move
   * it far enough for the CI detector to speak — the shape a repository actually
   * produces, inside a window wide enough to hold it.
   */
  const CI_PROCESS = "github-acme-checkout-ci";

  async function raiseSignal(): Promise<void> {
    harness.configureProcess({
      scopeKey: `process:${CI_PROCESS}`,
      displayName: "acme/checkout CI",
      detectionWindowMs: 6 * 60 * 60_000,
    });

    const seed = { source: "github", processId: CI_PROCESS, spacingMs: 60_000 } as const;

    await harness.seedEvents({ ...seed, count: 12, outcome: "success" });
    await harness.drain();

    await harness.seedEvents({ ...seed, count: 10, outcome: "failure" });
    await harness.drain();
  }

  /** Fails loudly if detection produced nothing — a vacuous pass is worse than a red one. */
  async function expectSignalRaised(token: string): Promise<void> {
    const signals = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(signals.body.data.length).toBeGreaterThan(0);
  }

  it("posts Slack a body Slack can render, and counts the delivery", async () => {
    const token = await tokenFor("admin");
    const created = await register(token, {
      url: "https://hooks.slack.com/services/T000/B000/xxxx",
      format: "slack",
    }).expect(201);

    const calls = captureFetch(() => new Response("ok", { status: 200 }));
    await raiseSignal();

    await expectSignalRaised(token);

    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]!.url).toContain("hooks.slack.com");
    expect(calls[0]!.body).toHaveProperty("text");
    expect(String((calls[0]!.body as { text: string }).text)).toContain("InsideMap");
    // Slack rejects unexpected auth headers; its URL is the credential.
    expect(calls[0]!.redirect).toBe("manual");
    expect(Object.keys(calls[0]!.headers)).not.toContain("X-InsideMap-Signature");

    const listed = await request(harness.app.getHttpServer())
      .get(`${BASE}/webhooks`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const record = (listed.body.data as Array<{ id: string; deliverySuccess: number }>).find(
      (entry) => entry.id === created.body.data.webhook.id,
    );
    expect(record?.deliverySuccess).toBeGreaterThan(0);
  });

  it("does not follow a redirect to another host", async () => {
    const token = await tokenFor("admin");
    await register(token, { url: "https://hooks.example.com/bounce", format: "generic" }).expect(201);

    const calls = captureFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://127.0.0.1/steal" },
        }),
    );
    await raiseSignal();

    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]!.redirect).toBe("manual");
    expect(calls.every((call) => !call.url.includes("127.0.0.1"))).toBe(true);
  });

  it("signs a generic delivery and shapes Teams as a MessageCard", async () => {
    const token = await tokenFor("admin");
    await register(token, { url: "https://hooks.example.com/generic", format: "generic" }).expect(201);
    await register(token, { url: "https://outlook.office.com/webhook/x", format: "teams" }).expect(201);

    const calls = captureFetch(() => new Response("ok", { status: 200 }));
    await raiseSignal();

    const generic = calls.find((call) => call.url.includes("hooks.example.com"));
    const teams = calls.find((call) => call.url.includes("outlook.office.com"));

    expect(generic).toBeDefined();
    expect(generic!.headers["X-InsideMap-Signature"]).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(generic!.body).toHaveProperty("event", "signal.raised");
    // The signed body carries the signal, never the secret it was signed with.
    expect(JSON.stringify(generic!.body)).not.toContain("v1=");

    expect(teams).toBeDefined();
    expect(teams!.body).toHaveProperty("@type", "MessageCard");
    expect(Object.keys(teams!.headers)).not.toContain("X-InsideMap-Signature");
  });

  it("does not fail detection when a destination is unreachable", async () => {
    const token = await tokenFor("admin");
    await register(token, { url: "https://hooks.example.com/dead", format: "generic" }).expect(201);

    vi.stubGlobal("fetch", async () => {
      throw new Error("ECONNREFUSED");
    });

    // The signal is already stored by the time delivery is attempted. Losing
    // detection work because somebody else was down would trade the durable
    // thing for the ephemeral one.
    await expect(raiseSignal()).resolves.not.toThrow();

    const events = await request(harness.app.getHttpServer())
      .get(`${BASE}/events`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(events.body.data.length).toBeGreaterThan(0);
  });

  it("delivers nothing to a paused destination", async () => {
    const token = await tokenFor("admin");
    const created = await register(token, {
      url: "https://hooks.example.com/paused",
      format: "generic",
    }).expect(201);

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/webhooks/${created.body.data.webhook.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ state: "paused" })
      .expect(200);

    const calls = captureFetch(() => new Response("ok", { status: 200 }));
    await raiseSignal();

    expect(calls).toHaveLength(0);
  });
});
