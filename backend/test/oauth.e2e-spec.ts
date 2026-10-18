import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";
import type { OAuthProfile, OAuthProvider } from "../src/modules/auth/oauth/providers";
import type { FederatedProvider } from "../src/ports";

/**
 * OAuth, end to end, against a stand-in provider.
 *
 * A fake rather than Google: the decision worth testing is entirely ours — when
 * an external identity claims an address that already has an account, does it
 * get to be that account? — and driving a real provider would test Google's
 * consent screen instead. The stand-in lets the answer be exercised for a
 * verified address, an unverified one, and an address nobody has.
 *
 * What this therefore does *not* prove is that the Google and GitHub adapters
 * parse real responses correctly. That needs live credentials.
 */

const BASE = "/api/v1";

let harness: Harness;

/** A provider whose profile the test dictates. */
class StubProvider implements OAuthProvider {
  readonly label = "Stub";

  constructor(
    private profile: OAuthProfile,
    readonly name: FederatedProvider = "google",
  ) {}

  set(profile: OAuthProfile): void {
    this.profile = profile;
  }

  authorizeUrl(input: { state: string; redirectUri: string }): string {
    return (
      `https://stub.invalid/authorize?state=${encodeURIComponent(input.state)}` +
      `&redirect_uri=${encodeURIComponent(input.redirectUri)}`
    );
  }

  async exchange(): Promise<OAuthProfile> {
    return this.profile;
  }
}

let stub: StubProvider;

/** Supertest types `location` as optional; every redirect under test carries one. */
function locationOf(response: { headers: Record<string, string | undefined> }): string {
  const location = response.headers["location"];
  if (location === undefined) throw new Error("expected a redirect with a Location header");
  return location;
}

function stateFrom(response: { headers: Record<string, string | undefined> }): string {
  const state = new URL(locationOf(response)).searchParams.get("state");
  if (state === null) throw new Error("no state on the authorize URL");
  return state;
}

/** Runs the round trip and returns where the browser is sent. */
async function roundTrip(
  provider: FederatedProvider = "google",
  host: Harness = harness,
): Promise<{ location: string }> {
  const start = await request(host.app.getHttpServer())
    .get(`${BASE}/auth/oauth/${provider}`)
    .expect(302);

  const state = stateFrom(start);

  const callback = await request(host.app.getHttpServer())
    .get(`${BASE}/auth/oauth/${provider}/callback`)
    .query({ code: "stub-code", state })
    .expect(302);

  return { location: locationOf(callback) };
}

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["events:write", "signals:read"],
    env: {
      GOOGLE_CLIENT_ID: "stub-client-id",
      GOOGLE_CLIENT_SECRET: "stub-client-secret",
    },
  });

  stub = new StubProvider({
    providerAccountId: "provider-account-1",
    email: "oauth@example.test",
    emailVerified: true,
    name: "OAuth Person",
  });

  harness.registerOAuthProvider(stub);
});

afterEach(async () => {
  await harness.close();
});

describe("the linking decision", () => {
  it("signs in an existing account when the provider vouches for the address", async () => {
    await harness.createUser({ email: "oauth@example.test", role: "operator" });

    const { location } = await roundTrip();

    expect(location).toContain("/login/callback#");
    expect(location).toContain("access_token=");
  });

  it("refuses to link when the provider will not vouch for the address", async () => {
    await harness.createUser({ email: "victim@example.test", role: "owner" });

    // The takeover case: anyone can put an address on a provider account.
    stub.set({
      providerAccountId: "attacker-account",
      email: "victim@example.test",
      emailVerified: false,
      name: "Not The Owner",
    });

    const { location } = await roundTrip();

    expect(location).toContain("oauth_error=email_not_verified");
    expect(location).not.toContain("access_token");
  });

  it("does not create an account for an address nobody has", async () => {
    stub.set({
      providerAccountId: "stranger",
      email: "stranger@example.test",
      emailVerified: true,
      name: "Stranger",
    });

    // An organization decides who joins it. Letting anyone with a Google
    // account provision themselves into a tenant would make membership
    // meaningless.
    const { location } = await roundTrip();

    expect(location).toContain("oauth_error=no_account");
  });

  it("matches an already-linked identity by provider id, not by email", async () => {
    // Linked on the first pass, at the address the stub currently presents.
    const person = await harness.createUser({ email: "oauth@example.test", role: "operator" });
    await roundTrip();

    // The person changes their address at the provider. They are the same
    // account; matching on email would treat them as a stranger.
    stub.set({
      providerAccountId: "provider-account-1",
      email: "new-address@example.test",
      emailVerified: true,
      name: "OAuth Person",
    });

    const { location } = await roundTrip();
    expect(location).toContain("access_token=");

    // And it really is the original account, still signed in with its password.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: person.email, password: person.password })
      .expect(200);
  });

  it("refuses when the provider returns no address at all", async () => {
    stub.set({
      providerAccountId: "no-email",
      email: "",
      emailVerified: false,
      name: "Hidden",
    });

    const { location } = await roundTrip();
    expect(location).toContain("oauth_error=no_account");
  });
});

describe("the state parameter", () => {
  it("refuses a state that was tampered with", async () => {
    const start = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/google`)
      .expect(302);

    const state = stateFrom(start);
    // Authenticated encryption: a flipped character fails to decrypt rather
    // than decrypting into something the attacker chose.
    const tampered = state.slice(0, -4) + "AAAA";

    await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/google/callback`)
      .query({ code: "stub-code", state: tampered })
      .expect(401);
  });

  it("refuses a callback with no state", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/google/callback`)
      .query({ code: "stub-code" })
      .expect(302);

    expect(locationOf(response)).toContain("oauth_error=invalid_request");
  });

  it("refuses a fabricated state", async () => {
    await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/google/callback`)
      .query({ code: "stub-code", state: "v1.aaaa.bbbb.cccc" })
      .expect(401);
  });

  it("refuses a second use of the same state", async () => {
    await harness.createUser({ email: "oauth@example.test", role: "operator" });

    const start = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/google`)
      .expect(302);
    const state = stateFrom(start);

    await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/google/callback`)
      .query({ code: "stub-code", state })
      .expect(302);

    await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/google/callback`)
      .query({ code: "stub-code", state })
      .expect(401);
  });

  it("carries a same-origin redirect through, and drops anything else", async () => {
    await harness.createUser({ email: "oauth@example.test", role: "operator" });

    const start = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/google`)
      .query({ redirectTo: "https://evil.example/steal" })
      .expect(302);

    const state = stateFrom(start);
    const callback = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/google/callback`)
      .query({ code: "stub-code", state })
      .expect(302);

    // An open redirect on a sign-in flow is a phishing primitive.
    expect(locationOf(callback)).not.toContain("evil.example");
    expect(locationOf(callback)).toContain("next=%2Fdashboard");
  });
});

describe("tokens never reach a log", () => {
  it("returns the session in a fragment rather than a query string", async () => {
    await harness.createUser({ email: "oauth@example.test", role: "operator" });

    const { location } = await roundTrip();
    const [beforeHash, afterHash] = location.split("#");

    // A query parameter ends up in access logs, in the Referer of the next
    // request, and in browser history. A fragment never leaves the browser.
    expect(beforeHash).not.toContain("access_token");
    expect(afterHash).toContain("access_token=");
  });
});

describe("GitHub signs in any existing InsideMap account", () => {
  let githubHarness: Harness;
  let github: StubProvider;

  beforeEach(async () => {
    githubHarness = await createHarness({
      scopes: ["signals:read"],
      env: {
        GITHUB_CLIENT_ID: "stub-github-id",
        GITHUB_CLIENT_SECRET: "stub-github-secret",
      },
    });

    github = new StubProvider(
      {
        providerAccountId: "github-account-1",
        email: "member@example.test",
        emailVerified: true,
        name: "GitHub Member",
      },
      "github",
    );
    githubHarness.registerOAuthProvider(github);
  });

  afterEach(async () => {
    await githubHarness.close();
  });

  it("points the callback at the API, not the console proxy", async () => {
    const start = await request(githubHarness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/github`)
      .expect(302);

    const authorize = locationOf(start);
    expect(authorize).toContain(encodeURIComponent("/auth/oauth/github/callback"));
    expect(authorize).not.toContain("api/proxy");
  });

  it("signs in an owner", async () => {
    await githubHarness.createUser({ email: "member@example.test", role: "owner" });

    const { location } = await roundTrip("github", githubHarness);

    expect(location).toContain("/login/callback#");
    expect(location).toContain("access_token=");
  });

  it("signs in an operator", async () => {
    await githubHarness.createUser({ email: "member@example.test", role: "operator" });

    const { location } = await roundTrip("github", githubHarness);

    expect(location).toContain("access_token=");
  });

  it("signs in a viewer", async () => {
    await githubHarness.createUser({ email: "member@example.test", role: "viewer" });

    const { location } = await roundTrip("github", githubHarness);

    expect(location).toContain("access_token=");
  });

  it("does not create an account for a GitHub identity nobody has", async () => {
    github.set({
      providerAccountId: "stranger",
      email: "stranger@example.test",
      emailVerified: true,
      name: "Stranger",
    });

    const { location } = await roundTrip("github", githubHarness);

    expect(location).toContain("oauth_error=no_account");
  });
});

describe("provider configuration", () => {
  it("reports an unconfigured provider as unavailable rather than broken", async () => {
    const bare = await createHarness({ scopes: ["signals:read"] });

    try {
      const response = await request(bare.app.getHttpServer())
        .get(`${BASE}/auth/oauth/github`)
        .expect(503);

      expect(response.body.error.code).toBe("dependency_unavailable");
      expect(response.body.error.detail).toContain("not configured");
    } finally {
      await bare.close();
    }
  });

  it("404s a provider that does not exist at all", async () => {
    // Distinct from 503: "we do not support that" and "this deployment has not
    // configured it" are different problems for whoever reads the error.
    await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/oauth/myspace`)
      .expect(404);
  });

  it("needs no session, since these routes exist to produce one", async () => {
    await request(harness.app.getHttpServer()).get(`${BASE}/auth/oauth/google`).expect(302);
  });
});
