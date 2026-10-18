import { Injectable } from "@nestjs/common";

import type { FederatedProvider } from "../../../ports";

/**
 * OAuth providers.
 *
 * The one field that carries real weight here is `emailVerified`. It decides
 * whether an external identity may be attached to an existing password account,
 * and getting it wrong is an account-takeover primitive: anyone who can create a
 * provider account claiming `victim@company.com` would inherit that person's
 * InsideMap access.
 *
 * So each adapter states plainly where its answer comes from, and none of them
 * defaults it to true.
 */

export interface OAuthProfile {
  /** The provider's own stable identifier. This is the identity, not the email. */
  providerAccountId: string;
  email: string;
  /**
   * Whether the *provider* asserts the address is verified.
   *
   * Never inferred, never assumed. False is a normal answer and results in a
   * refusal to link, not in a silent link.
   */
  emailVerified: boolean;
  name: string;
}

export interface AuthorizeInput {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}

export interface ExchangeInput {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  codeVerifier: string;
}

export interface OAuthProvider {
  readonly name: FederatedProvider;
  /** Human label, for the error a caller sees when the provider is unconfigured. */
  readonly label: string;
  authorizeUrl(input: AuthorizeInput): string;
  exchange(input: ExchangeInput): Promise<OAuthProfile>;
}

/**
 * Google, over OpenID Connect.
 *
 * `email_verified` comes from the signed id_token, which is the strongest
 * assertion available from any of these providers: Google has verified the
 * address and is vouching for it in a token it signed.
 */
export class GoogleProvider implements OAuthProvider {
  readonly name = "google" as const;
  readonly label = "Google";

  authorizeUrl(input: AuthorizeInput): string {
    const params = new URLSearchParams({
      client_id: input.clientId,
      redirect_uri: input.redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
      // Without this Google returns no refresh token and silently reuses a
      // previous consent, which makes a re-link produce a stale profile.
      prompt: "select_account",
    });

    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async exchange(input: ExchangeInput): Promise<OAuthProfile> {
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: input.code,
        client_id: input.clientId,
        client_secret: input.clientSecret,
        redirect_uri: input.redirectUri,
        grant_type: "authorization_code",
        code_verifier: input.codeVerifier,
      }),
    });

    if (!response.ok) throw new Error(`Google token exchange failed: ${response.status}`);

    const body = (await response.json()) as { id_token?: string };
    if (!body.id_token) throw new Error("Google returned no id_token");

    const claims = decodeIdTokenClaims(body.id_token);

    if (typeof claims["sub"] !== "string" || typeof claims["email"] !== "string") {
      throw new Error("Google id_token is missing sub or email");
    }

    return {
      providerAccountId: claims["sub"],
      email: claims["email"].toLowerCase(),
      // Strictly `=== true`: the claim arrives as a boolean or the string
      // "true" depending on the client, and a loose check would treat the
      // string "false" as truthy.
      emailVerified: claims["email_verified"] === true || claims["email_verified"] === "true",
      name: typeof claims["name"] === "string" ? claims["name"] : claims["email"],
    };
  }
}

/**
 * GitHub.
 *
 * Weaker than Google in the way that matters. The profile endpoint returns an
 * email that may be unverified, or none at all when the person has hidden it, so
 * the verified address has to be fetched separately from `/user/emails` and the
 * `verified` flag read off the entry itself. An adapter that used the profile
 * email directly would be handing out links on an unverified address.
 */
export class GitHubProvider implements OAuthProvider {
  readonly name = "github" as const;
  readonly label = "GitHub";

  authorizeUrl(input: AuthorizeInput): string {
    const params = new URLSearchParams({
      client_id: input.clientId,
      redirect_uri: input.redirectUri,
      scope: "read:user user:email",
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: "S256",
      // GitHub's login/signup screen is the door; InsideMap still refuses
      // identities that do not already have a seat.
      allow_signup: "true",
    });

    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  async exchange(input: ExchangeInput): Promise<OAuthProfile> {
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        code: input.code,
        client_id: input.clientId,
        client_secret: input.clientSecret,
        redirect_uri: input.redirectUri,
        code_verifier: input.codeVerifier,
      }),
    });

    if (!tokenResponse.ok) throw new Error(`GitHub token exchange failed: ${tokenResponse.status}`);

    const token = (await tokenResponse.json()) as { access_token?: string };
    if (!token.access_token) throw new Error("GitHub returned no access token");

    const headers = {
      Authorization: `Bearer ${token.access_token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "InsideMap",
    };

    const [profileResponse, emailsResponse] = await Promise.all([
      fetch("https://api.github.com/user", { headers }),
      fetch("https://api.github.com/user/emails", { headers }),
    ]);

    if (!profileResponse.ok) throw new Error(`GitHub profile fetch failed: ${profileResponse.status}`);

    const profile = (await profileResponse.json()) as { id?: number; login?: string; name?: string };
    if (typeof profile.id !== "number") throw new Error("GitHub profile is missing an id");

    // The emails call can fail on its own — a token without `user:email`, for
    // instance. That is not fatal, but it does mean nothing is verified.
    const emails = emailsResponse.ok
      ? ((await emailsResponse.json()) as Array<{ email: string; primary: boolean; verified: boolean }>)
      : [];

    const primaryVerified = emails.find((entry) => entry.primary && entry.verified);
    const anyVerified = emails.find((entry) => entry.verified);
    const chosen = primaryVerified ?? anyVerified ?? emails[0];

    return {
      providerAccountId: String(profile.id),
      email: (chosen?.email ?? "").toLowerCase(),
      emailVerified: chosen?.verified === true,
      name: profile.name ?? profile.login ?? "GitHub user",
    };
  }
}

/**
 * The providers this deployment can use.
 *
 * A provider is registered unconditionally; whether it is *enabled* depends on
 * its credentials being configured, which the service checks. Separating the two
 * keeps "we do not support that provider" (404) distinct from "this deployment
 * has not configured it" (503), which are different problems for whoever is
 * reading the error.
 */
@Injectable()
export class OAuthProviderRegistry {
  private readonly providers = new Map<FederatedProvider, OAuthProvider>();

  constructor(providers: readonly OAuthProvider[] = [new GoogleProvider(), new GitHubProvider()]) {
    for (const provider of providers) this.providers.set(provider.name, provider);
  }

  /** Replaces a provider. Used by tests to stand in for a real one. */
  register(provider: OAuthProvider): void {
    this.providers.set(provider.name, provider);
  }

  get(name: string): OAuthProvider | null {
    return this.providers.get(name as FederatedProvider) ?? null;
  }

  names(): FederatedProvider[] {
    return [...this.providers.keys()];
  }
}

/**
 * Reads the claims out of an id_token **without verifying its signature**.
 *
 * Safe here and nowhere else: the token was just received over TLS directly from
 * Google's token endpoint in response to a request carrying our client secret,
 * so it did not pass through the browser and there is no attacker position
 * between the two. A token arriving by any other route must be verified against
 * Google's JWKS before its claims are believed.
 */
function decodeIdTokenClaims(idToken: string): Record<string, unknown> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("id_token is not a JWT");

  const payload = Buffer.from(
    parts[1]!.replace(/-/g, "+").replace(/_/g, "/"),
    "base64",
  ).toString("utf8");

  return JSON.parse(payload) as Record<string, unknown>;
}
